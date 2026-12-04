import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, transform } from 'esbuild';

const root = path.dirname(fileURLToPath(import.meta.url));
const result = await build({ entryPoints: [path.join(root, 'src/main.tsx')], bundle: true, outfile: path.join(root, 'dist/workbench.js'), format: 'iife', target: 'es2022', platform: 'browser', minify: true, write: false, metafile: true,
  define: { 'process.env.NODE_ENV': '"production"' }, legalComments: 'inline' });
const js = result.outputFiles.find(file => file.path.endsWith('.js')).text;
const readers = await build({ entryPoints: [path.join(root, 'src/reader/runtime.ts')], bundle: true, format: 'iife', globalName: 'UmedaReaders', target: 'es2022', platform: 'browser', minify: true, write: false, metafile: true, legalComments: 'inline' });
const readerJs = readers.outputFiles[0].text;
const packages = new Map();
for (const input of Object.keys({ ...result.metafile.inputs, ...readers.metafile.inputs })) {
  if (!input.includes('node_modules/')) continue;
  let directory = path.dirname(path.resolve(input));
  while (directory !== path.dirname(directory)) {
    const manifest = await fs.readFile(path.join(directory, 'package.json'), 'utf8').then(JSON.parse).catch(() => null);
    if (manifest?.name) { packages.set(`${manifest.name}@${manifest.version}`, { manifest, directory }); break; }
    directory = path.dirname(directory);
  }
}
let notices = `KOS framework (MIT)\n${await fs.readFile(path.join(root, 'LICENSE.kos-framework'), 'utf8')}\n`;
notices += `\n\nDoto font (SIL Open Font License 1.1), embedded in theme.css\n${await fs.readFile(path.join(root, 'src/ui/fonts/Doto-OFL.txt'), 'utf8')}\n`;
for (const [identity, { manifest, directory }] of [...packages].sort(([a], [b]) => a.localeCompare(b))) {
  notices += `\n\n${identity} — ${manifest.license ?? 'See license below'}\n`;
  for (const name of await fs.readdir(directory)) if (/^(license|copying|notice)(\.|$)/i.test(name) && (await fs.stat(path.join(directory, name))).isFile()) notices += await fs.readFile(path.join(directory, name), 'utf8') + '\n';
}

// Pages outside the Desktop renderer (plugin page, phone WebView) have no app variables.
// They receive the active mobile semantic palette at runtime when hosted by the app,
// while this generated fallback keeps the standalone plugin usable.
const appearanceSource = await fs.readFile(path.join(root, '../maker-shared/src/generated/appearanceSchemes.ts'), 'utf8');
const { GENERATED_APPEARANCE: appearance } = await import(`data:text/javascript,${encodeURIComponent((await transform(appearanceSource, { loader: 'ts', format: 'esm' })).code)}`);
const HOST_ROLES = ['surface', 'surface-elevated', 'surface-hover', 'sidebar', 'text-primary', 'text-secondary-mid', 'text-secondary', 'text-tertiary', 'text-placeholder', 'border-default', 'accent-cta-bg', 'accent-pure-cta-fg', 'accent-emphasis'];
const PLAIN_DEFAULTS = { light: { surface: '#f8f8f6', 'surface-elevated': '#ffffff', 'surface-hover': '#e5e5e5', sidebar: '60 9% 97%', 'text-primary': '#262626', 'text-secondary-mid': '#525252', 'text-secondary': '#737373', 'text-tertiary': '#737373', 'text-placeholder': '#a3a3a3', 'border-default': '#d7d7d4', 'accent-cta-bg': '#262626', 'accent-pure-cta-fg': '#ffffff', 'accent-emphasis': '#262626' },
  dark: { surface: '#141414', 'surface-elevated': '#1f1f1f', 'surface-hover': '#2a2a2a', sidebar: '0 0% 8%', 'text-primary': '#ededed', 'text-secondary-mid': '#c4c4c4', 'text-secondary': '#a3a3a3', 'text-tertiary': '#a3a3a3', 'text-placeholder': '#737373', 'border-default': '#333333', 'accent-cta-bg': '#ededed', 'accent-pure-cta-fg': '#141414', 'accent-emphasis': '#ededed' } };
const schemeColors = appearance.schemes[appearance.active]?.desktop.colors ?? { light: {}, dark: {} };
const hostFallback = mode => HOST_ROLES.map(role => `--kos-${role}: ${schemeColors[mode][role] ?? PLAIN_DEFAULTS[mode][role]};`).join(' ');
const fallbackCss = `:root { ${hostFallback('light')} }\nhtml[data-theme="dark"] { ${hostFallback('dark')} }\n`;
const css = (result.outputFiles.find(file => file.path.endsWith('.css'))?.text ?? '') + '\n' + fallbackCss + await fs.readFile(path.join(root, 'src/ui/theme.css'), 'utf8');
const body = '<div id="root"></div>';
const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><style>${css}</style><!-- Open source notices:\n${notices.replace(/--/g, '—')} --></head><body>${body}<script type="application/json" id="umeda-reader-code">${JSON.stringify(readerJs).replace(/</g, '\\u003c')}</script><script>${js.replace(/<\/script/gi, '<\\/script')}</script></body></html>`;
await fs.mkdir(path.join(root, 'dist'), { recursive: true });
await fs.writeFile(path.join(root, 'dist/workbench.js'), js);
await fs.writeFile(path.join(root, 'dist/reader.js'), readerJs);
await fs.writeFile(path.join(root, 'dist/THIRD_PARTY_NOTICES.txt'), notices);
await fs.writeFile(path.join(root, 'dist/theme.css'), css);
await fs.copyFile(path.join(root, 'src/ui/fonts/kos-dots.woff2'), path.join(root, 'dist/kos-dots.woff2'));
await fs.writeFile(path.join(root, 'dist/index.html'), `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="theme.css"></head><body>${body}<script src="workbench.js"></script></body></html>`);
await build({ entryPoints: [path.join(root, 'src/library/plugin.ts')], outfile: path.join(root, 'dist/plugin-main.js'), bundle: true, format: 'iife', platform: 'browser', target: 'es2022', minify: true, legalComments: 'inline' });
const mobile = path.join(root, 'generated/mobile.ts');
await fs.mkdir(path.dirname(mobile), { recursive: true });
const generated = `// Generated by packages/kos-workbench/build.mjs. Contains no user data or endpoints.\nexport const KOS_WORKBENCH_HTML: string = ${JSON.stringify(html)};\n`;
if (await fs.readFile(mobile, 'utf8').catch(() => '') !== generated) await fs.writeFile(mobile, generated);
console.log(`Built KOS startup (${Math.round(js.length / 1024)} KiB), deferred readers (${Math.round(readerJs.length / 1024)} KiB), plugin assets and mobile embedded view.`);
