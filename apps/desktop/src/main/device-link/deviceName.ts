import { execFile } from 'node:child_process';
import os from 'node:os';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
let resolvedName: string | undefined;
let resolvedModelLabel: string | null | undefined;
let initialization: Promise<void> | undefined;

/** One process-lifetime lookup. Restart Umeda to pick up a changed machine name. */
export function initializeDeviceName(): Promise<void> {
  initialization ??= readDeviceIdentity().then(({ name, modelLabel }) => {
    resolvedName = name;
    resolvedModelLabel = modelLabel;
  });
  return initialization;
}

/** Default name reported to the relay; user-assigned names are handled by the server. */
export function deviceName(): string {
  return resolvedName ?? hostnameFallback();
}

/** Concise hardware model name (e.g. "MacBook Pro") reported in DeviceInfo.modelLabel. */
export function deviceModelLabel(): string | null {
  return resolvedModelLabel ?? null;
}

/** Extract a concise chip label from CPU model strings (e.g. "Apple M3" -> "M3"). */
export function formatChipLabel(cpuModel: string | undefined | null): string | null {
  const trimmed = cpuModel?.trim();
  if (!trimmed) return null;
  const appleMatch = /\bApple\s+(M\d+(?:\s+(?:Pro|Max|Ultra))?)\b/i.exec(trimmed);
  if (appleMatch) return appleMatch[1].replace(/\s+/g, ' ');
  const mSeriesMatch = /^(M\d+(?:\s+(?:Pro|Max|Ultra))?)$/i.exec(trimmed);
  if (mSeriesMatch) return mSeriesMatch[1].replace(/\s+/g, ' ');
  const intelCoreMatch = /\bCore(?:\(TM\))?\s+(i[3579]|Ultra\s+[579])\b/i.exec(trimmed);
  if (intelCoreMatch) return intelCoreMatch[1].replace(/\s+/g, ' ');
  if (/\bXeon\b/i.test(trimmed)) return 'Xeon';
  return null;
}

/** Parse "Model Name: MacBook Pro" from macOS `system_profiler SPHardwareDataType`. */
export function parseMacModelName(hardwareOutput: string): string | null {
  const match = /^\s*Model Name:\s*(.+?)\s*$/m.exec(hardwareOutput);
  return match?.[1]?.trim() || null;
}

/** Parse "Chip: Apple M3" from macOS `system_profiler SPHardwareDataType`. */
export function parseMacChipName(hardwareOutput: string): string | null {
  const match = /^\s*(?:Chip|Processor Name):\s*(.+?)\s*$/m.exec(hardwareOutput);
  return formatChipLabel(match?.[1]);
}

/** Map legacy Mac `hw.model` prefixes to marketing model names when system_profiler is unavailable. */
export function modelNameFromHwModel(hwModel: string): string | null {
  const value = hwModel.trim();
  if (/^MacBookPro\d/i.test(value)) return 'MacBook Pro';
  if (/^MacBookAir\d/i.test(value)) return 'MacBook Air';
  if (/^MacBook\d/i.test(value)) return 'MacBook';
  if (/^Macmini\d/i.test(value)) return 'Mac mini';
  if (/^MacStudio\d/i.test(value)) return 'Mac Studio';
  if (/^MacPro\d/i.test(value)) return 'Mac Pro';
  if (/^iMacPro\d/i.test(value)) return 'iMac Pro';
  if (/^iMac\d/i.test(value)) return 'iMac';
  return null;
}

/** Format the default macOS device name as "<Model> <Chip>" (e.g. "MacBook Pro M3"). */
export function formatMacDeviceName(
  modelName: string | null,
  chipLabel: string | null,
  fallbackName: string,
): string {
  if (modelName && chipLabel) {
    return modelName.toLowerCase().includes(chipLabel.toLowerCase())
      ? modelName
      : `${modelName} ${chipLabel}`;
  }
  if (modelName) return modelName;
  if (chipLabel && fallbackName && !fallbackName.toLowerCase().includes(chipLabel.toLowerCase())) {
    return `${fallbackName} ${chipLabel}`;
  }
  return fallbackName;
}

function readLocalCpuModel(): string | undefined {
  try {
    return os.cpus?.()?.[0]?.model;
  } catch {
    return undefined;
  }
}

async function execQuiet(file: string, args: string[], timeout: number, maxBuffer = 16 * 1024): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(file, args, {
      encoding: 'utf8',
      timeout,
      killSignal: 'SIGKILL',
      maxBuffer,
    });
    const text = stdout.trim();
    return text || null;
  } catch {
    return null;
  }
}

async function readDeviceIdentity(): Promise<{ name: string; modelLabel: string | null }> {
  if (process.platform === 'darwin') {
    let chipLabel = formatChipLabel(readLocalCpuModel());
    let modelName: string | null = null;

    const hardwareOutput = await execQuiet('/usr/sbin/system_profiler', ['SPHardwareDataType'], 2_000, 32 * 1024);
    if (hardwareOutput) {
      modelName = parseMacModelName(hardwareOutput);
      chipLabel ??= parseMacChipName(hardwareOutput);
    }
    if (!modelName) {
      const hwModel = await execQuiet('/usr/sbin/sysctl', ['-n', 'hw.model'], 500);
      if (hwModel) modelName = modelNameFromHwModel(hwModel);
    }
    if (!chipLabel) {
      const brand = await execQuiet('/usr/sbin/sysctl', ['-n', 'machdep.cpu.brand_string'], 500);
      if (brand) chipLabel = formatChipLabel(brand);
    }

    if (modelName) {
      return {
        name: formatMacDeviceName(modelName, chipLabel, hostnameFallback()),
        modelLabel: modelName,
      };
    }

    const computerName = await execQuiet('/usr/sbin/scutil', ['--get', 'ComputerName'], 500);
    return {
      name: formatMacDeviceName(null, chipLabel, computerName ?? hostnameFallback()),
      modelLabel: null,
    };
  }

  return { name: hostnameFallback(), modelLabel: null };
}

function hostnameFallback(): string {
  const name = os
    .hostname()
    .trim()
    .replace(/\.local\.?$/i, '')
    .trim();
  return name || 'Unknown Device';
}
