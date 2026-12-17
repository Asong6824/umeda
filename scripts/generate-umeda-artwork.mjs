/** Derive shipping assets from the owner-approved Umeda D1 terracotta sea otter mascot & profile vector sources. */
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
const origin = 'Origin: Owner-approved Umeda D1 sea otter mascot (kiln terracotta ground, bold 1.6x close-up ivory sea otter with crisp charcoal monoline, Apple continuous squircle n=4.9) and companion profile artwork. Rasterized from repository sources with sharp.';
const withOrigin = image => image.withMetadata().withExifMerge({ IFD0: { ImageDescription: origin, Software: 'Umeda artwork generator' } });

// Standard lossless PNG text/JPEG comment tags, compatible with provenance scans.
// Keep the generator independent of any locally installed design-skill runtime.
function tagOrigin(bytes) {
  if (!Buffer.isBuffer(bytes)) return bytes;
  const text = Buffer.from(`impeccable:prompt\0${origin}`);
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

// Companion portraits retain their existing disc palette; Umeda's D1 sea otter uses its kiln-terracotta master directly.
const palettes = { light: { disc: '#EFEAF4', page: '#FAF9FB' }, dark: { disc: '#302938', page: '#25212D' } };
const umedaDisc = { light: '#C04D2A', dark: '#A94424' };

const body = xml => xml.replace(/^.*?<\/title>/s, '').replace(/<\/svg>\s*$/, '');
const svg = (content, width = 100, height = width) => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${content}</svg>`;
const read = file => readFile(path.join(root, file), 'utf8');

async function output(file, bytes) {
  await mkdir(path.dirname(path.join(root, file)), { recursive: true });
  await writeFile(path.join(root, file), tagOrigin(bytes));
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

const otterMasters = {
  light: await readFile(path.join(root, `${source}/otter-master-light.png`)),
  dark: await readFile(path.join(root, `${source}/otter-master-dark.png`)),
};

async function buildSquircleMaster({ canvasSize = 1024, contentSize = 824 }) {
  const margin = Math.round((canvasSize - contentSize) / 2);
  const half = contentSize / 2;
  const cx = canvasSize / 2;
  const sq = squirclePath(cx, cx, half, 4.9, 256);
  const sqInner = squirclePath(cx, cx, half - 1.5, 4.9, 256);

  const face = await sharp(otterMasters.light).resize(contentSize, contentSize, { fit: 'cover' }).png().toBuffer();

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

  // Subtle top specular inner rim + hairline edge tailored for rich kiln-terracotta surface.
  const rimBuf = await sharp(Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${canvasSize}" height="${canvasSize}" viewBox="0 0 ${canvasSize} ${canvasSize}">
      <defs>
        <linearGradient id="rim" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="rgba(255,253,248,0.24)"/>
          <stop offset="18%" stop-color="rgba(255,253,248,0)"/>
          <stop offset="100%" stop-color="rgba(0,0,0,0.18)"/>
        </linearGradient>
      </defs>
      <path d="${sqInner}" fill="none" stroke="url(#rim)" stroke-width="3"/>
      <path d="${sq}" fill="none" stroke="rgba(27,26,23,0.14)" stroke-width="2"/>
    </svg>`,
  )).resize(canvasSize, canvasSize).png().toBuffer();

  return sharp(clipped).composite([{ input: rimBuf, blend: 'over' }]).png().toBuffer();
}

const fullBleedAppIcon1024 = await buildSquircleMaster({ canvasSize: 1024, contentSize: 1024 });

// Dedicated small-size S2 sea otter side-profile silhouette (pure faceless contour + crisp eye highlight)
// shared conceptually with the 18pt macOS menu bar icon so 16px/32px Chrome toolbar icons never blur.
const opticalSmallOtterSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">
  <defs>
    <clipPath id="csq"><path d="${squirclePath(32, 32, 32, 4.9, 128)}"/></clipPath>
    <linearGradient id="cbg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#D45C36"/>
      <stop offset="100%" stop-color="#B24321"/>
    </linearGradient>
  </defs>
  <g clip-path="url(#csq)">
    <rect width="64" height="64" fill="url(#cbg)"/>
    <g transform="translate(5.9 5.9) scale(2.9)">
      <path fill="#FFFDF9" fill-rule="evenodd" d="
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
    </g>
  </g>
</svg>`;

async function generateClipperIcons() {
  // Chrome owns the toolbar theme; 16/32px use the S2 side-profile sea otter silhouette so small toolbar
  // icons stay crisp and never blur facial features, while 48/128px keep the full D1 sea otter master.
  await Promise.all([16, 32, 48, 128].map(async size => {
    const src = size <= 32 ? Buffer.from(opticalSmallOtterSvg) : fullBleedAppIcon1024;
    const bytes = await withOrigin(sharp(src).resize(size, size).png()).toBuffer();
    await output(`apps/desktop/extensions/umeda-web-clipper/icons/${size}.png`, bytes);
  }));
}
if (process.argv.includes('--web-clipper')) {
  await generateClipperIcons();
  process.exit(0);
}

const circleMask256 = await sharp(Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256"><circle cx="128" cy="128" r="128" fill="#FFFFFF"/></svg>',
)).png().toBuffer();

const portraits = {};
const packagePortraits = {};
for (const mode of ['light', 'dark']) {
  const mark = body(await read(`${source}/${mode}/mark.svg`));
  const wordmark = body(await read(`${source}/${mode}/wordmark.svg`));

  // Full-bleed circular D1 avatar (256x256 PNG with transparent corners)
  const markAvatarPng = await withOrigin(
    sharp(otterMasters[mode])
      .resize(256, 256, { fit: 'cover' })
      .ensureAlpha()
      .composite([{ input: circleMask256, blend: 'dest-in' }])
      .png(),
  ).toBuffer();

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

  const avatars = await Promise.all(Array.from({ length: 8 }, (_, i) => read(`${source}/${mode}/avatar-${i + 1}.svg`)));
  portraits[mode] = [otterMasters[mode], ...avatars];
  const supplementalNames = ['hedgehog', 'deer'];
  const supplemental = await Promise.all(supplementalNames.map(name => read(`${source}/${mode}/supplemental-${name}.svg`)));
  packagePortraits[mode] = [...avatars, ...supplemental];
  for (let i = 0; i < supplemental.length; i++) {
    await png(`${source}/${mode}/supplemental-${supplementalNames[i]}.png`, supplemental[i], 256);
  }
  const gallery = svg(avatars.map((xml, i) => `<g transform="translate(${(i % 4) * 100} ${Math.floor(i / 4) * 100})">${body(xml)}</g>`).join(''), 400, 200);
  await png(`${renderer}/umeda/portrait-gallery-${mode}.png`, gallery, 1024, 512);
  if (mode === 'light') await png('apps/desktop/resources/teammate-portrait-gallery.png', gallery, 1024, 512);
  for (let i = 0; i < 8; i++) {
    await png(`${renderer}/umeda/avatar-${i + 1}-${mode}.png`, avatars[i], 256);
    await png(`${mobile}/umeda/avatar-${i + 1}-${mode}.png`, avatars[i], 256);
    await png(`${source}/${mode}/avatar-${i + 1}.png`, avatars[i], 256);
  }
  // Only the cat needs an optical version at small display sizes.
  const buddyDisc = `<circle cx="50" cy="50" r="50" fill="${palettes[mode].disc}"/>`;
  const smallCat = svg(buddyDisc + body(await read(`${source}/${mode}/companion-5-small.svg`)));
  await png(`${renderer}/umeda/avatar-5-small-${mode}.png`, smallCat, 128);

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
  // ICC/EXIF or extended VP8X chunks. Provenance lives in this generator and the source SVG.
  const bytes = await sharp(Buffer.from(packagePortraits.light[index - 1])).resize(256, 256).flatten({ background: palettes.light.disc }).webp({ quality: 94, smartSubsample: true }).toBuffer();
  await output(`${base}/assets/avatar.webp`, bytes);
  const manifest = JSON.parse(await read(`${base}/manifest.json`));
  manifest.integrity.files['assets/avatar.webp'] = createHash('sha256').update(bytes).digest('hex');
  await output(`${base}/manifest.json`, JSON.stringify(manifest));
}

// Desktop OS icons. The updater and Mobile OS identity remain separate work.
const shareBytes = await withOrigin(sharp(otterMasters.light).resize(1024, 1024).jpeg({ quality: 94 })).toBuffer();
await output(`${renderer}/cindy-share-character.jpg`, shareBytes);
await output(`${mobile}/umeda/share-mark.jpg`, shareBytes);

const iconPngBytes = await withOrigin(sharp(fullBleedAppIcon1024).resize(1024, 1024).png()).toBuffer();
await output('apps/desktop/resources/icon.png', iconPngBytes);
await generateClipperIcons();

// macOS displays Dock PNGs as-is. Match the existing Big Sur+ grid: 824px
// continuous squircle content and 100px transparent margin on a 1024px canvas.
// Derive the dev Dock and bundle icon together so neither retains old artwork.
const macIcon1024 = await buildSquircleMaster({ canvasSize: 1024, contentSize: 824 });
const macDock512 = await withOrigin(sharp(macIcon1024).resize(512, 512).png()).toBuffer();
await output('apps/desktop/resources/icon-dock.png', macDock512);

const icoSizes = [16, 24, 32, 48, 64, 128, 256];
const icoImages = await Promise.all(icoSizes.map(size =>
  withOrigin(sharp(fullBleedAppIcon1024).resize(size, size).png()).toBuffer().then(tagOrigin)));
const icoHeader = Buffer.alloc(6 + icoSizes.length * 16); icoHeader.writeUInt16LE(1, 2); icoHeader.writeUInt16LE(icoSizes.length, 4);
let offset = icoHeader.length;
icoImages.forEach((bytes, i) => { const at = 6 + i * 16; icoHeader[at] = icoHeader[at + 1] = icoSizes[i] === 256 ? 0 : icoSizes[i]; icoHeader.writeUInt16LE(1, at + 4); icoHeader.writeUInt16LE(32, at + 6); icoHeader.writeUInt32LE(bytes.length, at + 8); icoHeader.writeUInt32LE(offset, at + 12); offset += bytes.length; });
await output('apps/desktop/resources/icon.ico', Buffer.concat([icoHeader, ...icoImages]));

const icnsParts = await Promise.all([['ic07', 128], ['ic08', 256], ['ic09', 512], ['ic10', 1024], ['ic11', 32], ['ic12', 64], ['ic13', 256], ['ic14', 512]].map(async ([type, size]) => {
  const rawBytes = size === 512 ? macDock512 : await withOrigin(sharp(macIcon1024).resize(size, size).png()).toBuffer();
  const bytes = tagOrigin(rawBytes);
  const header = Buffer.alloc(8);
  header.write(type);
  header.writeUInt32BE(bytes.length + 8, 4);
  return Buffer.concat([header, bytes]);
}));
const icnsHeader = Buffer.alloc(8); icnsHeader.write('icns'); icnsHeader.writeUInt32BE(8 + icnsParts.reduce((sum, bytes) => sum + bytes.length, 0), 4);
await output('apps/desktop/resources/icon.icns', Buffer.concat([icnsHeader, ...icnsParts]));
console.log('Generated Umeda D1 terracotta sea otter Light/Dark brand assets, nine portrait choices, ten bundled avatars and Desktop OS icons.');
