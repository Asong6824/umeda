/** Derive shipping assets from the approved, original E3/profile vector sources. */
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
const origin = 'Origin: Original Umeda E3 folded mark and right-facing profile artwork; owner-approved clean plum/wisteria palette and two tapered filled cat whiskers. Rasterized from the repository SVG sources with sharp; no outlines.';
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
const palettes = { light: { disc: '#EFEAF4', page: '#FAF9FB' }, dark: { disc: '#302938', page: '#25212D' } };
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

const mark = body(await read(`${source}/light/mark.svg`));
const appIcon = svg(`<rect width="100" height="100" rx="22" fill="${palettes.light.disc}"/><g transform="translate(9 8) scale(.82)">${mark}</g>`);
async function generateClipperIcons() {
  // Chrome owns the toolbar theme; use the self-contained app icon (with its
  // existing light plate) so the E3 mark stays readable on both backgrounds.
  await Promise.all([16, 32, 48, 128].map(size =>
    png(`apps/desktop/extensions/umeda-web-clipper/icons/${size}.png`, appIcon, size)));
}
if (process.argv.includes('--web-clipper')) {
  await generateClipperIcons();
  process.exit(0);
}

const portraits = {};
const packagePortraits = {};
for (const mode of ['light', 'dark']) {
  const mark = body(await read(`${source}/${mode}/mark.svg`));
  const wordmark = body(await read(`${source}/${mode}/wordmark.svg`));
  const disc = `<circle cx="50" cy="50" r="50" fill="${palettes[mode].disc}"/>`;
  const markAvatar = svg(disc + mark);
  const lockup = svg(`<g>${mark}</g><g transform="translate(110 18)">${wordmark}</g>`, 375, 100);
  await output(`${renderer}/umeda-wordmark-${mode}.svg`, lockup);
  await output(`${renderer}/umeda/mark-${mode}.svg`, svg(mark));
  await output(`${renderer}/umeda/wordmark-${mode}.svg`, svg(wordmark, 255, 65));
  await png(`${renderer}/umeda/mark-avatar-${mode}.png`, markAvatar, 256);
  await png(`${source}/${mode}/mark-avatar.png`, markAvatar, 256);
  await png(`${renderer}/head-image-${mode}.png`, markAvatar, 256);
  for (const name of [`logo-${mode}.png`, `cindy-logo-${mode}.png`]) await png(`${renderer}/${name}`, svg(wordmark, 255, 65), 510, 130);
  await png(`${mobile}/umeda/lockup-${mode}.png`, lockup, 750, 200);
  await png(`${mobile}/umeda/mark-avatar-${mode}.png`, markAvatar, 256);

  const avatars = await Promise.all(Array.from({ length: 8 }, (_, i) => read(`${source}/${mode}/avatar-${i + 1}.svg`)));
  portraits[mode] = [markAvatar, ...avatars];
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
  const smallCat = svg(disc + body(await read(`${source}/${mode}/companion-5-small.svg`)));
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
  const values = await Promise.all(portraits[mode].map(xml => withOrigin(sharp(Buffer.from(xml)).resize(256, 256).flatten({ background: palettes[mode].disc }).jpeg({ quality: 88 })).toBuffer().then(bytes => tagOrigin(bytes).toString('base64'))));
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
const shareMark = svg(`<rect width="100" height="100" fill="${palettes.light.disc}"/>${mark}`);
const shareBytes = await withOrigin(sharp(Buffer.from(shareMark)).resize(1024, 1024).jpeg({ quality: 94 })).toBuffer();
await output(`${renderer}/cindy-share-character.jpg`, shareBytes);
await output(`${mobile}/umeda/share-mark.jpg`, shareBytes);
await png('apps/desktop/resources/icon.png', appIcon, 1024);
await generateClipperIcons();
// macOS displays Dock PNGs as-is. Match the existing Big Sur+ grid: 824px
// content, 185.4px corners and 100px transparent margin on a 1024px canvas.
// Derive the dev Dock and bundle icon together so neither retains old artwork.
const macIcon = svg(`<g transform="translate(9.765625 9.765625) scale(.8046875)"><rect width="100" height="100" rx="22.5" fill="${palettes.light.disc}"/><g transform="translate(9 8) scale(.82)">${mark}</g></g>`);
await png('apps/desktop/resources/icon-dock.png', macIcon, 512);
const icoSizes = [16, 24, 32, 48, 64, 128, 256];
const icoImages = await Promise.all(icoSizes.map(size => withOrigin(sharp(Buffer.from(appIcon)).resize(size, size).png()).toBuffer().then(tagOrigin)));
const icoHeader = Buffer.alloc(6 + icoSizes.length * 16); icoHeader.writeUInt16LE(1, 2); icoHeader.writeUInt16LE(icoSizes.length, 4);
let offset = icoHeader.length;
icoImages.forEach((bytes, i) => { const at = 6 + i * 16; icoHeader[at] = icoHeader[at + 1] = icoSizes[i] === 256 ? 0 : icoSizes[i]; icoHeader.writeUInt16LE(1, at + 4); icoHeader.writeUInt16LE(32, at + 6); icoHeader.writeUInt32LE(bytes.length, at + 8); icoHeader.writeUInt32LE(offset, at + 12); offset += bytes.length; });
await output('apps/desktop/resources/icon.ico', Buffer.concat([icoHeader, ...icoImages]));
const icnsParts = await Promise.all([['ic07',128], ['ic08',256], ['ic09',512], ['ic10',1024], ['ic11',32], ['ic12',64], ['ic13',256], ['ic14',512]].map(async ([type,size]) => { const bytes = tagOrigin(await withOrigin(sharp(Buffer.from(macIcon)).resize(size,size).png()).toBuffer()); const header = Buffer.alloc(8); header.write(type); header.writeUInt32BE(bytes.length + 8, 4); return Buffer.concat([header,bytes]); }));
const icnsHeader = Buffer.alloc(8); icnsHeader.write('icns'); icnsHeader.writeUInt32BE(8 + icnsParts.reduce((sum,bytes) => sum + bytes.length,0),4);
await output('apps/desktop/resources/icon.icns', Buffer.concat([icnsHeader, ...icnsParts]));
console.log('Generated Umeda Light/Dark brand assets, nine portrait choices, ten bundled avatars and Desktop OS icons.');
