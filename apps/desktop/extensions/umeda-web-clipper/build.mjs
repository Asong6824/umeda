import { build } from 'esbuild';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
await build({
  absWorkingDir: fileURLToPath(new URL('.', import.meta.url)),
  entryPoints: ['reader.mjs'],
  outfile: 'generated/reader.js',
  bundle: true,
  minify: true,
  legalComments: 'linked',
  format: 'iife',
  platform: 'browser',
  target: 'chrome116',
});
// Defuddle publishes an already-bundled browser entry. Include the MIT notice
// even when it is not present as an esbuild-preserved comment in that entry.
const defuddleLicense = await readFile(join(dirname(require.resolve('defuddle')), '../LICENSE'), 'utf8');
await writeFile(new URL('generated/defuddle-LICENSE.txt', import.meta.url), defuddleLicense);
