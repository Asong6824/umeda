import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import os from 'node:os';

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('node:child_process', () => ({ execFile: query }));
vi.mock('node:util', () => ({ promisify: () => query }));
vi.mock('node:os', () => ({ default: { hostname: vi.fn(), cpus: vi.fn() } }));

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin');
  vi.mocked(os.hostname).mockReturnValue('DashdeMacBook-Pro.local');
  vi.mocked(os.cpus).mockReturnValue([{ model: 'Apple M3' } as os.CpuInfo]);
});
afterEach(() => vi.restoreAllMocks());

describe('deviceName', () => {
  it('formats macOS default name as "<Model> <Chip>" and caches modelLabel', async () => {
    let finish!: (result: { stdout: string }) => void;
    query.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const { deviceModelLabel, deviceName, initializeDeviceName } = await import('../deviceName');
    const ready = initializeDeviceName();
    expect(initializeDeviceName()).toBe(ready);
    expect(deviceName()).toBe('DashdeMacBook-Pro');
    finish({
      stdout: [
        'Hardware:',
        '    Hardware Overview:',
        '      Model Name: MacBook Pro',
        '      Model Identifier: Mac15,3',
        '      Chip: Apple M3',
      ].join('\n'),
    });
    await ready;
    await initializeDeviceName();
    expect(deviceName()).toBe('MacBook Pro M3');
    expect(deviceModelLabel()).toBe('MacBook Pro');
    expect(query).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledWith('/usr/sbin/system_profiler', ['SPHardwareDataType'], {
      encoding: 'utf8',
      timeout: 2_000,
      maxBuffer: 32 * 1024,
      killSignal: 'SIGKILL',
    });
  });

  it('falls back to hw.model + chip when system_profiler fails', async () => {
    vi.mocked(os.cpus).mockReturnValue([{ model: 'Apple M1 Pro' } as os.CpuInfo]);
    query
      .mockRejectedValueOnce(new Error('system_profiler unavailable'))
      .mockResolvedValueOnce({ stdout: 'MacBookPro18,3\n' });
    const { deviceModelLabel, deviceName, initializeDeviceName } = await import('../deviceName');
    await initializeDeviceName();
    expect(deviceName()).toBe('MacBook Pro M1 Pro');
    expect(deviceModelLabel()).toBe('MacBook Pro');
  });

  it('falls back to ComputerName + chip when hardware model is unavailable', async () => {
    query
      .mockRejectedValueOnce(new Error('system_profiler unavailable'))
      .mockResolvedValueOnce({ stdout: 'Mac99,1\n' })
      .mockResolvedValueOnce({ stdout: '  Asong的MacBook Pro\n' });
    const { deviceModelLabel, deviceName, initializeDeviceName } = await import('../deviceName');
    await initializeDeviceName();
    expect(deviceName()).toBe('Asong的MacBook Pro M3');
    expect(deviceModelLabel()).toBeNull();
  });

  it.each(['throw', 'reject'])('caches fallback when all macOS lookups fail via %s', async (mode) => {
    vi.mocked(os.cpus).mockReturnValue([]);
    const error = Object.assign(new Error('lookup timed out'), { code: 'ETIMEDOUT' });
    if (mode === 'reject') query.mockRejectedValue(error);
    else
      query.mockImplementation(() => {
        throw error;
      });
    const { deviceName, initializeDeviceName } = await import('../deviceName');
    await initializeDeviceName();
    await initializeDeviceName();
    expect(deviceName()).toBe('DashdeMacBook-Pro');
  });

  it('falls back when ComputerName is blank and chip is unknown', async () => {
    vi.mocked(os.cpus).mockReturnValue([]);
    query.mockResolvedValue({ stdout: ' \n' });
    const { deviceName, initializeDeviceName } = await import('../deviceName');
    await initializeDeviceName();
    expect(deviceName()).toBe('DashdeMacBook-Pro');
  });

  it.each(['win32', 'linux'] as const)('does not run macOS lookups on %s', async (platform) => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue(platform);
    vi.mocked(os.hostname).mockReturnValue('  WORK-PC  ');
    const { deviceName, initializeDeviceName } = await import('../deviceName');
    await initializeDeviceName();
    expect(deviceName()).toBe('WORK-PC');
    expect(query).not.toHaveBeenCalled();
  });

  it.each([
    [' Mac.LOCAL. ', 'Mac'],
    ['Mac.local.example', 'Mac.local.example'],
    ['Mac.example.com', 'Mac.example.com'],
    [' ', 'Unknown Device'],
    ['.local', 'Unknown Device'],
  ])('normalizes fallback hostname %j to %j', async (hostname, expected) => {
    vi.mocked(os.cpus).mockReturnValue([]);
    query.mockResolvedValue({ stdout: '' });
    vi.mocked(os.hostname).mockReturnValue(hostname);
    const { deviceName, initializeDeviceName } = await import('../deviceName');
    await initializeDeviceName();
    expect(deviceName()).toBe(expected);
  });
});
