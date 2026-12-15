// Bundles src/ into app.js (served by GitHub Pages from the repo root)
// and copies the web app into www/ for the Android build.
import { build } from 'esbuild';
import { cpSync, rmSync, mkdirSync } from 'node:fs';

await build({
  entryPoints: ['src/main.js'],
  bundle: true,
  minify: true,
  format: 'iife',
  target: ['es2020', 'chrome89', 'safari15'],
  outfile: 'app.js',
  logLevel: 'info',
});

rmSync('www', { recursive: true, force: true });
mkdirSync('www');
for (const f of ['index.html', 'style.css', 'app.js', 'manifest.json', 'sw.js', 'icons', 'fonts', 'vendor']) {
  cpSync(f, 'www/' + f, { recursive: true });
}
console.log('Copied web app to www/');
