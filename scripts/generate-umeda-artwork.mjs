/** Derive shipping assets from the owner-approved Umeda S2-C1 cotton-letterpress terracotta sea otter silhouette & companion sources (plus archived S2-C2 variant pack). */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { crc32 } from 'node:zlib';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sharp = createRequire(path.join(root, 'package.json'))('sharp');
const source = 'apps/desktop/resources/umeda-artwork';
const renderer = 'apps/desktop/src/renderer/assets';
const mobile = 'apps/mobile/assets';
const origin = 'Origin: Owner-approved Umeda S2-C1 sea otter side-profile silhouette (archival cotton linen letterpress ground, debossed kiln terracotta sea otter with negative-space paper eye, Apple continuous squircle n=4.9) and companion profile artwork. Rasterized from repository sources with sharp.';
const christmasOrigin = 'Origin: Umeda S2-C1 Christmas Santa hat variant (archival cotton linen letterpress ground, debossed kiln terracotta sea otter with negative-space paper eye, holly-crimson letterpress Santa hat with embossed snow-ivory scalloped cuff and pom-pom, Apple continuous squircle n=4.9). Rasterized from repository sources with sharp.';
const withOrigin = (image, desc = origin) => image.withMetadata().withExifMerge({ IFD0: { ImageDescription: desc, Software: 'Umeda artwork generator' } });

// Standard lossless PNG text/JPEG comment tags, compatible with provenance scans.
// Keep the generator independent of any locally installed design-skill runtime.
function tagOrigin(bytes, desc = origin) {
  if (!Buffer.isBuffer(bytes)) return bytes;
  const text = Buffer.from(`impeccable:prompt\0${desc}`);
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    const type = Buffer.from('tEXt');
    const chunk = Buffer.alloc(text.length + 12);
    chunk.writeUInt32BE(text.length, 0);
    type.copy(chunk, 4);
    text.copy(chunk, 8);
    chunk.writeUInt32BE(crc32(Buffer.concat([type, text])), chunk.length - 4);
    return Buffer.concat([bytes.subarray(0, 33), chunk, bytes.subarray(33)]);
  }
  if (bytes[0] === 255 && bytes[1] === 216) {
    const header = Buffer.from([255, 254, 0, 0]);
    header.writeUInt16BE(text.length + 2, 2);
    return Buffer.concat([bytes.subarray(0, 2), header, text, bytes.subarray(2)]);
  }
  return bytes;
}

// Companion portraits and Umeda's S2-C1 sea otter share the unified warm archival cotton-linen palette.
const palettes = { light: { disc: '#EFE9DC', page: '#FAF9F5' }, dark: { disc: '#24211D', page: '#1B1917' } };
const umedaDisc = { light: '#EFE9DC', dark: '#24211D' };

const body = xml => xml.replace(/^.*?<\/title>/s, '').replace(/<\/svg>\s*$/, '');
const svg = (content, width = 100, height = width) => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${content}</svg>`;
const read = file => readFile(path.join(root, file), 'utf8');

async function output(file, bytes, desc = origin) {
  await mkdir(path.dirname(path.join(root, file)), { recursive: true });
  await writeFile(path.join(root, file), tagOrigin(bytes, desc));
}
async function png(file, xml, width, height = width) {
  const bytes = await withOrigin(sharp(Buffer.from(xml)).resize(width, height, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png()).toBuffer();
  await output(file, bytes);
  return bytes;
}

// Exact Apple continuous superellipse (n = 4.9 matches Apple Big Sur+ 824/1024 icon geometry smoothly).
function squirclePath(cx, cy, halfSize, n = 4.9, steps = 256) {
  const pts = [];
  for (let i = 0; i < steps; i++) {
    const t = (i / steps) * Math.PI * 2;
    const ct = Math.cos(t);
    const st = Math.sin(t);
    const x = cx + Math.sign(ct) * Math.pow(Math.abs(ct), 2 / n) * halfSize;
    const y = cy + Math.sign(st) * Math.pow(Math.abs(st), 2 / n) * halfSize;
    pts.push(`${i === 0 ? 'M' : 'L'}${x.toFixed(2)} ${y.toFixed(2)}`);
  }
  return pts.join(' ') + ' Z';
}

// Active app-icon variant shipped across all platforms (Desktop macOS/Windows/Linux,
// Mobile iOS/Android/Web, Chrome Web Clipper). Switch back to 'default' after the holidays.
const ACTIVE_APP_ICON_VARIANT = 'christmas-hat';

const otterMasters = {
  light: await readFile(path.join(root, `${source}/otter-master-light.png`)),
  dark: await readFile(path.join(root, `${source}/otter-master-dark.png`)),
};

const christmasHatMasters = {
  light: await readFile(path.join(root, `${source}/variants/christmas-hat/master-light.png`)),
  dark: await readFile(path.join(root, `${source}/variants/christmas-hat/master-dark.png`)),
};

const isChristmasAppIcon = ACTIVE_APP_ICON_VARIANT === 'christmas-hat';
const appIconMasters = isChristmasAppIcon ? christmasHatMasters : otterMasters;
const appIconOrigin = isChristmasAppIcon ? christmasOrigin : origin;

const s2c2Masters = {
  light: await readFile(path.join(root, `${source}/variants/s2-c2/master-light.png`)),
  dark: await readFile(path.join(root, `${source}/variants/s2-c2/master-dark.png`)),
};

async function buildSquircleMaster({ masterBuf = otterMasters.light, canvasSize = 1024, contentSize = 824, dark = false }) {
  const margin = Math.round((canvasSize - contentSize) / 2);
  const half = contentSize / 2;
  const cx = canvasSize / 2;
  const sq = squirclePath(cx, cx, half, 4.9, 256);
  const sqInner = squirclePath(cx, cx, half - 1.5, 4.9, 256);

  const face = await sharp(masterBuf).resize(contentSize, contentSize, { fit: 'cover' }).png().toBuffer();

  const placed = await sharp({
    create: { width: canvasSize, height: canvasSize, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  })
    .composite([{ input: face, left: margin, top: margin }])
    .png()
    .toBuffer();

  const maskBuf = await sharp(Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${canvasSize}" height="${canvasSize}" viewBox="0 0 ${canvasSize} ${canvasSize}"><path d="${sq}" fill="#FFFFFF"/></svg>`,
  )).resize(canvasSize, canvasSize).png().toBuffer();

  const clipped = await sharp(placed)
    .composite([{ input: maskBuf, blend: 'dest-in' }])
    .png()
    .toBuffer();

  // Subtle top specular inner rim + hairline edge tailored for warm archival cotton-linen tile.
  const rimSvg = dark
    ? `<svg xmlns="http://www.w3.org/2000/svg" width="${canvasSize}" height="${canvasSize}" viewBox="0 0 ${canvasSize} ${canvasSize}">
      <defs>
        <linearGradient id="rim" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="rgba(255,255,255,0.18)"/>
          <stop offset="28%" stop-color="rgba(255,255,255,0.03)"/>
          <stop offset="100%" stop-color="rgba(0,0,0,0.32)"/>
        </linearGradient>
      </defs>
      <path d="${sqInner}" fill="none" stroke="url(#rim)" stroke-width="3"/>
      <path d="${sq}" fill="none" stroke="rgba(255,255,255,0.11)" stroke-width="2"/>
    </svg>`
    : `<svg xmlns="http://www.w3.org/2000/svg" width="${canvasSize}" height="${canvasSize}" viewBox="0 0 ${canvasSize} ${canvasSize}">
      <defs>
        <linearGradient id="rim" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="rgba(255,255,255,0.38)"/>
          <stop offset="22%" stop-color="rgba(255,255,255,0.03)"/>
          <stop offset="100%" stop-color="rgba(27,26,23,0.12)"/>
        </linearGradient>
      </defs>
      <path d="${sqInner}" fill="none" stroke="url(#rim)" stroke-width="3"/>
      <path d="${sq}" fill="none" stroke="rgba(27,26,23,0.13)" stroke-width="2"/>
    </svg>`;
  const rimBuf = await sharp(Buffer.from(rimSvg)).resize(canvasSize, canvasSize).png().toBuffer();

  return sharp(clipped).composite([{ input: rimBuf, blend: 'over' }]).png().toBuffer();
}

const fullBleedAppIcon1024 = await buildSquircleMaster({ masterBuf: appIconMasters.light, canvasSize: 1024, contentSize: 1024 });

// Vector geometry matching variants/christmas-hat/master-{light,dark}.png (1024x1024 reference box)
// for Android adaptive foreground/monochrome layers and crisp 16/32px Chrome toolbar icons.
const CHRISTMAS_OTTER_PATHS = {
  otterBody: `
    M 638 309
    C 690 315, 735 344, 767 377
    C 790 390, 825 404, 825 428
    C 825 454, 814 480, 796 502
    C 798 515, 777 535, 744 548
    C 716 565, 650 568, 617 596
    C 586 626, 673 754, 700 854
    C 526 854, 360 796, 245 709
    C 289 634, 297 506, 333 442
    C 336 436, 344 434, 353 439
    C 350 434, 338 424, 338 405
    C 338 379, 362 364, 389 370
    C 400 373, 407 379, 412 385
    C 464 343, 554 302, 638 309 Z
    M 661 405
    A 18 18 0 1 0 625 405
    A 18 18 0 1 0 661 405 Z`,
  hatBody: `
    M 588 232
    C 548 182, 488 147, 425 147
    C 362 147, 294 190, 245 247
    C 228 272, 214 358, 206 456
    L 256 462
    C 278 415, 304 378, 338 348
    C 408 286, 502 246, 588 232 Z`,
  hatCuff: `
    M 642 296
    C 647 272, 634 252, 612 246
    C 608 228, 586 221, 566 232
    C 548 220, 514 224, 498 242
    C 472 234, 434 248, 422 272
    C 394 270, 364 290, 356 318
    C 326 322, 304 350, 306 378
    C 280 390, 274 422, 292 440
    C 306 454, 326 452, 337 438
    C 333 428, 332 414, 336 400
    C 344 373, 372 362, 396 369
    C 404 372, 410 377, 414 382
    C 464 340, 548 304, 634 307
    C 639 306, 641 302, 642 296 Z`,
  pomCx: 219,
  pomCy: 496,
  pomR: 46,
};

function makeOpticalSmallChristmasOtterSvg() {
  const { otterBody, hatBody, hatCuff, pomCx, pomCy, pomR } = CHRISTMAS_OTTER_PATHS;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">
  <defs>
    <clipPath id="csq"><path d="${squirclePath(32, 32, 32, 4.9, 128)}"/></clipPath>
    <linearGradient id="cbg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#F6F1E6"/>
      <stop offset="100%" stop-color="#E7DFCE"/>
    </linearGradient>
    <linearGradient id="cfg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#D2552F"/>
      <stop offset="100%" stop-color="#B5411D"/>
    </linearGradient>
    <linearGradient id="chat" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#B22528"/>
      <stop offset="100%" stop-color="#901B1F"/>
    </linearGradient>
  </defs>
  <g clip-path="url(#csq)">
    <rect width="64" height="64" fill="url(#cbg)"/>
    <g transform="translate(-2.2 -1.2) scale(0.067)">
      <path d="${hatBody}" fill="url(#chat)"/>
      <path d="${otterBody}" fill="url(#cfg)" fill-rule="evenodd"/>
      <path d="${hatCuff}" fill="#FAF7F1" stroke="#C9BFA9" stroke-width="10" stroke-linejoin="round"/>
      <circle cx="${pomCx}" cy="${pomCy}" r="${pomR + 4}" fill="#FAF7F1" stroke="#C9BFA9" stroke-width="10"/>
    </g>
    <path d="${squirclePath(32, 32, 31.1, 4.9, 128)}" fill="none" stroke="rgba(27,26,23,0.18)" stroke-width="1.8"/>
  </g>
</svg>`;
}

function makeAndroidAdaptiveChristmasOtterSvg({ fill }) {
  const { otterBody, hatBody, hatCuff, pomCx, pomCy, pomR } = CHRISTMAS_OTTER_PATHS;
  if (fill === '#FFFFFF') {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <defs>
    <mask id="a-xmas-mono">
      <rect width="1024" height="1024" fill="black"/>
      <path d="${hatBody}" fill="white"/>
      <path d="${otterBody}" fill="white" fill-rule="evenodd"/>
      <path d="${hatCuff}" fill="none" stroke="black" stroke-width="26" stroke-linejoin="round"/>
      <circle cx="${pomCx}" cy="${pomCy}" r="${pomR + 13}" fill="black"/>
      <path d="${hatCuff}" fill="white"/>
      <circle cx="${pomCx}" cy="${pomCy}" r="${pomR}" fill="white"/>
    </mask>
  </defs>
  <g transform="translate(61 56) scale(0.385)">
    <rect width="1024" height="1024" fill="#FFFFFF" mask="url(#a-xmas-mono)"/>
  </g>
</svg>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="a-xmas-otter" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#D4572F"/>
      <stop offset="100%" stop-color="#B9431F"/>
    </linearGradient>
    <linearGradient id="a-xmas-hat" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#B22528"/>
      <stop offset="100%" stop-color="#921C20"/>
    </linearGradient>
    <linearGradient id="a-xmas-fur" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#FAF7F1"/>
      <stop offset="100%" stop-color="#EAE4D8"/>
    </linearGradient>
  </defs>
  <g transform="translate(61 56) scale(0.385)">
    <path d="${hatBody}" fill="url(#a-xmas-hat)"/>
    <path d="${otterBody}" fill="url(#a-xmas-otter)" fill-rule="evenodd"/>
    <path d="${hatCuff}" fill="url(#a-xmas-fur)" stroke="#CFC6B5" stroke-width="5" stroke-linejoin="round"/>
    <circle cx="${pomCx}" cy="${pomCy}" r="${pomR}" fill="url(#a-xmas-fur)" stroke="#CFC6B5" stroke-width="5"/>
  </g>
</svg>`;
}

// Dedicated small-size S2-C1/S2-C2 sea otter side-profile silhouette (cotton-paper squircle + kiln terracotta
// otter silhouette) shared with the 18pt macOS menu bar so 16px/32px Chrome toolbar icons stay razor-sharp.
function makeOpticalSmallOtterSvg({ eyeFill = null } = {}) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">
  <defs>
    <clipPath id="csq"><path d="${squirclePath(32, 32, 32, 4.9, 128)}"/></clipPath>
    <linearGradient id="cbg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#F6F1E6"/>
      <stop offset="100%" stop-color="#E7DFCE"/>
    </linearGradient>
    <linearGradient id="cfg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#D2552F"/>
      <stop offset="100%" stop-color="#B5411D"/>
    </linearGradient>
  </defs>
  <g clip-path="url(#csq)">
    <rect width="64" height="64" fill="url(#cbg)"/>
    <g transform="translate(5.9 5.9) scale(2.9)">
      <path fill="url(#cfg)" fill-rule="evenodd" d="
        M 9.25 2.02
        C 11.45 2.02, 12.95 2.68, 13.85 3.78
        C 14.55 4.24, 16.28 4.58, 16.28 5.62
        C 16.28 6.86, 15.65 7.82, 14.58 8.24
        C 13.62 8.88, 12.05 8.95, 11.12 9.65
        C 10.35 10.55, 12.60 13.85, 13.06 15.96
        C 8.55 15.96, 4.45 14.55, 1.74 12.40
        C 2.85 10.65, 2.98 6.22, 4.18 4.92
        C 3.30 4.16, 4.22 2.78, 5.72 3.42
        C 6.68 2.40, 7.85 2.02, 9.25 2.02 Z
        M 12.45 4.74
        A 0.70 0.70 0 1 0 11.05 4.74
        A 0.70 0.70 0 1 0 12.45 4.74 Z"/>
      ${eyeFill ? `<circle cx="11.75" cy="4.74" r="0.70" fill="${eyeFill}"/>` : ''}
    </g>
    <path d="${squirclePath(32, 32, 31.1, 4.9, 128)}" fill="none" stroke="rgba(27,26,23,0.18)" stroke-width="1.8"/>
  </g>
</svg>`;
}

const opticalSmallOtterSvg = makeOpticalSmallOtterSvg();

const MOBILE_APP_ICON_BG = { light: '#EFE9DC', dark: '#1B1917' };

function makeAndroidAdaptiveOtterSvg({ fill }) {
  // Android adaptive icons display an inner 66% safe zone inside the 108dp canvas.
  // Center the S2-C1 sea otter silhouette at ~56% width so circular/squircle masks never clip it.
  const stroke = fill === '#FFFFFF'
    ? 'fill="#FFFFFF"'
    : 'fill="url(#a-otter)"';
  const defs = fill === '#FFFFFF'
    ? ''
    : `<defs><linearGradient id="a-otter" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#D2552F"/><stop offset="100%" stop-color="#B6421E"/></linearGradient></defs>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  ${defs}
  <g transform="translate(116 122) scale(15.6)">
    <path ${stroke} fill-rule="evenodd" d="
      M 9.25 2.02
      C 11.45 2.02, 12.95 2.68, 13.85 3.78
      C 14.55 4.24, 16.28 4.58, 16.28 5.62
      C 16.28 6.86, 15.65 7.82, 14.58 8.24
      C 13.62 8.88, 12.05 8.95, 11.12 9.65
      C 10.35 10.55, 12.60 13.85, 13.06 15.96
      C 8.55 15.96, 4.45 14.55, 1.74 12.40
      C 2.85 10.65, 2.98 6.22, 4.18 4.92
      C 3.30 4.16, 4.22 2.78, 5.72 3.42
      C 6.68 2.40, 7.85 2.02, 9.25 2.02 Z
      M 12.37 4.74
      A 0.62 0.62 0 1 0 11.13 4.74
      A 0.62 0.62 0 1 0 12.37 4.74 Z"/>
  </g>
</svg>`;
}

async function generateMobileIcons() {
  // iOS AppIcon requires opaque 1024x1024 full-bleed squares (no alpha, no pre-rounded mask).
  const iosLight = await withOrigin(
    sharp(appIconMasters.light).resize(1024, 1024, { fit: 'cover' }).flatten({ background: MOBILE_APP_ICON_BG.light }).removeAlpha().png(),
    appIconOrigin,
  ).toBuffer();
  const iosDark = await withOrigin(
    sharp(appIconMasters.dark).resize(1024, 1024, { fit: 'cover' }).flatten({ background: MOBILE_APP_ICON_BG.dark }).removeAlpha().png(),
    appIconOrigin,
  ).toBuffer();
  await output(`${mobile}/icon.png`, iosLight, appIconOrigin);
  await output(`${mobile}/icon-dark.png`, iosDark, appIconOrigin);

  // Android adaptive icon layers (512x512 transparent foreground + monochrome silhouette for themed icons).
  const androidSvg = isChristmasAppIcon ? makeAndroidAdaptiveChristmasOtterSvg : makeAndroidAdaptiveOtterSvg;
  for (const [file, fill] of [
    [`${mobile}/android-icon-foreground.png`, 'terracotta'],
    [`${mobile}/android-icon-monochrome.png`, '#FFFFFF'],
  ]) {
    const bytes = await withOrigin(
      sharp(Buffer.from(androidSvg({ fill }))).resize(512, 512, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png(),
      appIconOrigin,
    ).toBuffer();
    await output(file, bytes, appIconOrigin);
  }

  // Mobile web favicon (48x48) and Android in-app update sheet icon (144x144 JPEG).
  await output(`${mobile}/favicon.png`, await withOrigin(sharp(fullBleedAppIcon1024).resize(48, 48).png(), appIconOrigin).toBuffer(), appIconOrigin);
  await output(
    `${mobile}/update/app-icon.jpg`,
    await withOrigin(sharp(appIconMasters.light).resize(144, 144, { fit: 'cover' }).flatten({ background: MOBILE_APP_ICON_BG.light }).jpeg({ quality: 94 }), appIconOrigin).toBuffer(),
    appIconOrigin,
  );
}

async function generateClipperIcons() {
  // Chrome owns the toolbar theme; 16/32px use crisp pure-vector on warm cotton paper with hairline edge,
  // while 48/128px use the full letterpress master.
  const smallSvg = isChristmasAppIcon ? makeOpticalSmallChristmasOtterSvg() : opticalSmallOtterSvg;
  await Promise.all([16, 32, 48, 128].map(async size => {
    const src = size <= 32 ? Buffer.from(smallSvg) : fullBleedAppIcon1024;
    const bytes = await withOrigin(sharp(src).resize(size, size).png(), appIconOrigin).toBuffer();
    await output(`apps/desktop/extensions/umeda-web-clipper/icons/${size}.png`, bytes, appIconOrigin);
  }));
}
async function writeIconContainers({ fullBleed1024, mac1024, dock512, icoPath, icnsPath, desc = origin }) {
  const icoSizes = [16, 24, 32, 48, 64, 128, 256];
  const icoImages = await Promise.all(icoSizes.map(size =>
    withOrigin(sharp(fullBleed1024).resize(size, size).png({ compressionLevel: 9 }), desc).toBuffer().then(b => tagOrigin(b, desc))));
  const icoHeader = Buffer.alloc(6 + icoSizes.length * 16); icoHeader.writeUInt16LE(1, 2); icoHeader.writeUInt16LE(icoSizes.length, 4);
  let offset = icoHeader.length;
  icoImages.forEach((bytes, i) => { const at = 6 + i * 16; icoHeader[at] = icoHeader[at + 1] = icoSizes[i] === 256 ? 0 : icoSizes[i]; icoHeader.writeUInt16LE(1, at + 4); icoHeader.writeUInt16LE(32, at + 6); icoHeader.writeUInt32LE(bytes.length, at + 8); icoHeader.writeUInt32LE(offset, at + 12); offset += bytes.length; });
  await output(icoPath, Buffer.concat([icoHeader, ...icoImages]), desc);

  const icnsParts = await Promise.all([['ic07', 128], ['ic08', 256], ['ic09', 512], ['ic10', 1024], ['ic11', 32], ['ic12', 64], ['ic13', 256], ['ic14', 512]].map(async ([type, size]) => {
    const rawBytes = size === 512 ? dock512 : await withOrigin(sharp(mac1024).resize(size, size).png({ compressionLevel: 9 }), desc).toBuffer();
    const bytes = tagOrigin(rawBytes, desc);
    const header = Buffer.alloc(8);
    header.write(type);
    header.writeUInt32BE(bytes.length + 8, 4);
    return Buffer.concat([header, bytes]);
  }));
  const icnsHeader = Buffer.alloc(8); icnsHeader.write('icns'); icnsHeader.writeUInt32BE(8 + icnsParts.reduce((sum, bytes) => sum + bytes.length, 0), 4);
  await output(icnsPath, Buffer.concat([icnsHeader, ...icnsParts]), desc);
}

const circleMask256 = await sharp(Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256"><circle cx="128" cy="128" r="128" fill="#FFFFFF"/></svg>',
)).png().toBuffer();

async function generateChristmasHatVariant() {
  const dir = `${source}/variants/christmas-hat`;
  const masters = {
    light: await readFile(path.join(root, `${dir}/master-light.png`)),
    dark: await readFile(path.join(root, `${dir}/master-dark.png`)),
  };
  const fullLight1024 = await buildSquircleMaster({ masterBuf: masters.light, canvasSize: 1024, contentSize: 1024 });
  const fullDark1024 = await buildSquircleMaster({ masterBuf: masters.dark, canvasSize: 1024, contentSize: 1024, dark: true });
  const macLight1024 = await buildSquircleMaster({ masterBuf: masters.light, canvasSize: 1024, contentSize: 824 });
  const macDark1024 = await buildSquircleMaster({ masterBuf: masters.dark, canvasSize: 1024, contentSize: 824, dark: true });
  const dockLight512 = await withOrigin(sharp(macLight1024).resize(512, 512).png({ compressionLevel: 9 }), christmasOrigin).toBuffer();
  const dockDark512 = await withOrigin(sharp(macDark1024).resize(512, 512).png({ compressionLevel: 9 }), christmasOrigin).toBuffer();

  await output(`${dir}/icon-1024.png`, await withOrigin(sharp(fullLight1024).resize(1024, 1024).png({ compressionLevel: 9 }), christmasOrigin).toBuffer(), christmasOrigin);
  await output(`${dir}/icon-dark-1024.png`, await withOrigin(sharp(fullDark1024).resize(1024, 1024).png({ compressionLevel: 9 }), christmasOrigin).toBuffer(), christmasOrigin);
  await output(`${dir}/icon-dock-512.png`, dockLight512, christmasOrigin);
  await output(`${dir}/icon-dock-dark-512.png`, dockDark512, christmasOrigin);

  // iOS full-bleed opaque 1024x1024 icons (no alpha channel).
  await output(`${dir}/ios-icon-light-1024.png`, await withOrigin(sharp(masters.light).resize(1024, 1024, { fit: 'cover' }).flatten({ background: MOBILE_APP_ICON_BG.light }).removeAlpha().png({ compressionLevel: 9 }), christmasOrigin).toBuffer(), christmasOrigin);
  await output(`${dir}/ios-icon-dark-1024.png`, await withOrigin(sharp(masters.dark).resize(1024, 1024, { fit: 'cover' }).flatten({ background: MOBILE_APP_ICON_BG.dark }).removeAlpha().png({ compressionLevel: 9 }), christmasOrigin).toBuffer(), christmasOrigin);

  await writeIconContainers({
    fullBleed1024: fullLight1024,
    mac1024: macLight1024,
    dock512: dockLight512,
    icoPath: `${dir}/icon.ico`,
    icnsPath: `${dir}/icon.icns`,
    desc: christmasOrigin,
  });

  for (const mode of ['light', 'dark']) {
    const avatarPng = await withOrigin(
      sharp(masters[mode])
        .resize(256, 256, { fit: 'cover' })
        .ensureAlpha()
        .composite([{ input: circleMask256, blend: 'dest-in' }])
        .png({ compressionLevel: 9 }),
      christmasOrigin,
    ).toBuffer();
    await output(`${dir}/mark-avatar-${mode}.png`, avatarPng, christmasOrigin);
  }

  const xmasSmallSvg = makeOpticalSmallChristmasOtterSvg();
  await Promise.all([16, 32, 48, 128].map(async size => {
    const src = size <= 32 ? Buffer.from(xmasSmallSvg) : fullLight1024;
    const bytes = await withOrigin(sharp(src).resize(size, size).png({ compressionLevel: 9 }), christmasOrigin).toBuffer();
    await output(`${dir}/web-clipper-${size}.png`, bytes, christmasOrigin);
  }));
}

async function generateDesktopAppIcons() {
  const iconPngBytes = await withOrigin(sharp(fullBleedAppIcon1024).resize(1024, 1024).png(), appIconOrigin).toBuffer();
  await output('apps/desktop/resources/icon.png', iconPngBytes, appIconOrigin);

  // macOS displays Dock PNGs as-is. Match the existing Big Sur+ grid: 824px
  // continuous squircle content and 100px transparent margin on a 1024px canvas.
  // Derive the dev Dock and bundle icon together so neither retains old artwork.
  const macIcon1024 = await buildSquircleMaster({ masterBuf: appIconMasters.light, canvasSize: 1024, contentSize: 824 });
  const macDock512 = await withOrigin(sharp(macIcon1024).resize(512, 512).png(), appIconOrigin).toBuffer();
  await output('apps/desktop/resources/icon-dock.png', macDock512, appIconOrigin);

  await writeIconContainers({
    fullBleed1024: fullBleedAppIcon1024,
    mac1024: macIcon1024,
    dock512: macDock512,
    icoPath: 'apps/desktop/resources/icon.ico',
    icnsPath: 'apps/desktop/resources/icon.icns',
    desc: appIconOrigin,
  });
}

if (process.argv.includes('--app-icons')) {
  await generateDesktopAppIcons();
  await generateClipperIcons();
  await generateMobileIcons();
  await generateChristmasHatVariant();
  console.log(`Generated all-platform app icons (active variant: ${ACTIVE_APP_ICON_VARIANT}).`);
  process.exit(0);
}

if (process.argv.includes('--web-clipper')) {
  await generateClipperIcons();
  process.exit(0);
}
if (process.argv.includes('--mobile-icons')) {
  await generateMobileIcons();
  process.exit(0);
}
if (process.argv.includes('--christmas-hat')) {
  await generateChristmasHatVariant();
  console.log('Generated Umeda S2-C1 Christmas Santa hat variant pack.');
  process.exit(0);
}

const circleMask128 = await sharp(Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128"><circle cx="64" cy="64" r="64" fill="#FFFFFF"/></svg>',
)).png().toBuffer();

const toCirclePng = (buf, size = 256) => withOrigin(
  sharp(buf)
    .resize(size, size, { fit: 'cover' })
    .ensureAlpha()
    .composite([{ input: size === 128 ? circleMask128 : circleMask256, blend: 'dest-in' }])
    .png(),
).toBuffer();

const portraits = {};
const packagePortraits = {};
for (const mode of ['light', 'dark']) {
  const mark = body(await read(`${source}/${mode}/mark.svg`));
  const wordmark = body(await read(`${source}/${mode}/wordmark.svg`));

  // Full-bleed circular S2-C1 avatar (256x256 PNG with transparent corners)
  const markAvatarPng = await toCirclePng(otterMasters[mode], 256);

  const lockup = svg(`<g transform="translate(0 6) scale(.88)">${mark}</g><g transform="translate(106 18)">${wordmark}</g>`, 375, 100);
  await output(`${renderer}/umeda-wordmark-${mode}.svg`, lockup);
  await output(`${renderer}/umeda/mark-${mode}.svg`, svg(mark));
  await output(`${renderer}/umeda/wordmark-${mode}.svg`, svg(wordmark, 255, 65));
  await output(`${renderer}/umeda/mark-avatar-${mode}.png`, markAvatarPng);
  await output(`${source}/${mode}/mark-avatar.png`, markAvatarPng);
  await output(`${renderer}/head-image-${mode}.png`, markAvatarPng);
  for (const name of [`logo-${mode}.png`, `cindy-logo-${mode}.png`]) await png(`${renderer}/${name}`, svg(wordmark, 255, 65), 510, 130);
  await png(`${mobile}/umeda/lockup-${mode}.png`, lockup, 750, 200);
  await output(`${mobile}/umeda/mark-avatar-${mode}.png`, markAvatarPng);

  // Unified S2-C1 cotton-letterpress terracotta companion masters (10 distinct animals)
  const avatarMasters = await Promise.all(
    Array.from({ length: 8 }, (_, i) => readFile(path.join(root, `${source}/companions/${mode}/avatar-${i + 1}.png`))),
  );
  portraits[mode] = [otterMasters[mode], ...avatarMasters];
  const supplementalNames = ['hedgehog', 'deer'];
  const supplementalMasters = await Promise.all(
    supplementalNames.map(name => readFile(path.join(root, `${source}/companions/${mode}/supplemental-${name}.png`))),
  );
  packagePortraits[mode] = [...avatarMasters, ...supplementalMasters];

  for (let i = 0; i < supplementalMasters.length; i++) {
    const circlePng = await toCirclePng(supplementalMasters[i], 256);
    await output(`${source}/${mode}/supplemental-${supplementalNames[i]}.png`, circlePng);
  }

  const avatarCircles = await Promise.all(avatarMasters.map(buf => toCirclePng(buf, 256)));
  for (let i = 0; i < 8; i++) {
    await output(`${renderer}/umeda/avatar-${i + 1}-${mode}.png`, avatarCircles[i]);
    await output(`${mobile}/umeda/avatar-${i + 1}-${mode}.png`, avatarCircles[i]);
    await output(`${source}/${mode}/avatar-${i + 1}.png`, avatarCircles[i]);
  }

  // 4x2 circular companion gallery (1024x512, 256x256 per cell)
  const galleryBytes = await withOrigin(
    sharp({ create: { width: 1024, height: 512, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite(avatarCircles.map((input, i) => ({ input, left: (i % 4) * 256, top: Math.floor(i / 4) * 256 })))
      .png(),
  ).toBuffer();
  await output(`${renderer}/umeda/portrait-gallery-${mode}.png`, galleryBytes);
  if (mode === 'light') await output('apps/desktop/resources/teammate-portrait-gallery.png', galleryBytes);

  // Small display cat variant (128x128 circular S2-C1 cat)
  await output(`${renderer}/umeda/avatar-5-small-${mode}.png`, await toCirclePng(avatarMasters[4], 128));

  const hero = svg(`<g transform="translate(20 16) scale(.6)">${mark}</g>`);
  await png(`${renderer}/umeda/login-hero-${mode}.png`, hero, 934);
  await png(`${renderer}/umeda/login-hero-${mode}@2x.png`, hero, 1868);
  // New Metro-only assets; do not touch the hero used by the native launch-screen plugin.
  for (const [name, incumbent] of [['login-hero', 'login-hero@2x'], ['login-hero-pad-portrait', 'login-hero-pad-portrait'], ['login-hero-pad-landscape', 'login-hero-pad-landscape']]) {
    const { width, height } = await sharp(path.join(root, `${mobile}/login/${incumbent}.png`)).metadata();
    await png(`${mobile}/umeda/${name}-${mode}.png`, hero, width, height);
  }
  const loginWordmark = mode === 'light' ? 'wordmark' : 'wordmark-dark';
  await png(`${renderer}/login/${loginWordmark}.png`, svg(wordmark, 255, 65), 423, 145);
  await png(`${renderer}/login/${loginWordmark}@2x.png`, svg(wordmark, 255, 65), 846, 290);
  await png(`${mobile}/umeda/login-wordmark-${mode}.png`, svg(wordmark, 255, 65), 774, 264);
  await png(`${renderer}/splash/${mode === 'light' ? 'wordmark-light' : 'wordmark'}.png`, svg(wordmark, 255, 65), 510, 130);
}

for (const mode of ['light', 'dark']) {
  // Values are always persisted from Light, even when the picker previews Dark.
  const values = await Promise.all(portraits[mode].map((entry, i) => {
    const input = Buffer.isBuffer(entry) ? entry : Buffer.from(entry);
    const bg = i === 0 ? umedaDisc[mode] : palettes[mode].disc;
    return withOrigin(sharp(input).resize(256, 256).flatten({ background: bg }).jpeg({ quality: 88 })).toBuffer().then(bytes => tagOrigin(bytes).toString('base64'));
  }));
  await output(`${mobile}/${mode === 'light' ? 'bot-presets/portrait-gallery' : 'umeda/portrait-gallery-dark'}.json`, JSON.stringify(values) + '\n');
}

// Bundled package identities and all non-avatar files stay unchanged. Integrity
// must follow the new bytes; no installed profile or media store is rewritten.
const packages = { 'engineer-bot': 1, 'nightly-audit-engineer': 2, cooper: 3, 'proto-bot': 4, 'startup-qa-bot': 5, 'seo-aeo-desk': 6, 'video-editor': 7, 'ad-spend-watch': 8, 'apple-search-ads-review': 9, 'sable-game-art': 10 };
for (const [id, index] of Object.entries(packages)) {
  const base = `apps/desktop/resources/bot-packages/${id}/0.5.2`;
  // The package contract requires a simple opaque VP8 SDR image: no alpha,
  // ICC/EXIF or extended VP8X chunks. Provenance lives in this generator and the companion masters.
  const srcBuf = Buffer.isBuffer(packagePortraits.light[index - 1]) ? packagePortraits.light[index - 1] : Buffer.from(packagePortraits.light[index - 1]);
  const bytes = await sharp(srcBuf).resize(256, 256).flatten({ background: palettes.light.disc }).webp({ quality: 94, smartSubsample: true }).toBuffer();
  await output(`${base}/assets/avatar.webp`, bytes);
  const manifest = JSON.parse(await read(`${base}/manifest.json`));
  manifest.integrity.files['assets/avatar.webp'] = createHash('sha256').update(bytes).digest('hex');
  await output(`${base}/manifest.json`, JSON.stringify(manifest));
}

// Desktop & Mobile OS icons.
const shareBytes = await withOrigin(sharp(otterMasters.light).resize(1024, 1024).jpeg({ quality: 94 })).toBuffer();
await output(`${renderer}/cindy-share-character.jpg`, shareBytes);
await output(`${mobile}/umeda/share-mark.jpg`, shareBytes);

await generateDesktopAppIcons();
await generateClipperIcons();
await generateMobileIcons();

// Synchronously build and archive the S2-C2 (charcoal-eye inlay) variant pack for instant reuse/switching.
const s2c2Dir = `${source}/variants/s2-c2`;
const s2c2Full1024 = await buildSquircleMaster({ masterBuf: s2c2Masters.light, canvasSize: 1024, contentSize: 1024 });
const s2c2Mac1024 = await buildSquircleMaster({ masterBuf: s2c2Masters.light, canvasSize: 1024, contentSize: 824 });
const s2c2Dock512 = await withOrigin(sharp(s2c2Mac1024).resize(512, 512).png()).toBuffer();
await output(`${s2c2Dir}/icon-1024.png`, await withOrigin(sharp(s2c2Full1024).resize(1024, 1024).png()).toBuffer());
await output(`${s2c2Dir}/icon-dock-512.png`, s2c2Dock512);
await writeIconContainers({
  fullBleed1024: s2c2Full1024,
  mac1024: s2c2Mac1024,
  dock512: s2c2Dock512,
  icoPath: `${s2c2Dir}/icon.ico`,
  icnsPath: `${s2c2Dir}/icon.icns`,
});
for (const mode of ['light', 'dark']) {
  const avatarPng = await withOrigin(
    sharp(s2c2Masters[mode])
      .resize(256, 256, { fit: 'cover' })
      .ensureAlpha()
      .composite([{ input: circleMask256, blend: 'dest-in' }])
      .png(),
  ).toBuffer();
  await output(`${s2c2Dir}/mark-avatar-${mode}.png`, avatarPng);
}
const s2c2SmallSvg = makeOpticalSmallOtterSvg({ eyeFill: '#1E1C19' });
await Promise.all([16, 32, 48, 128].map(async size => {
  const src = size <= 32 ? Buffer.from(s2c2SmallSvg) : s2c2Full1024;
  const bytes = await withOrigin(sharp(src).resize(size, size).png()).toBuffer();
  await output(`${s2c2Dir}/web-clipper-${size}.png`, bytes);
}));
await generateChristmasHatVariant();
console.log('Generated Umeda S2-C1 cotton-letterpress terracotta sea otter assets, archived S2-C2 & Christmas Santa hat variant packs, nine portrait choices, ten bundled avatars, Desktop OS icons and Mobile OS icons.');
