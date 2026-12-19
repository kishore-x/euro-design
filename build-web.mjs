// Builds the static frontend into web/ (what Vercel serves). No server code, no source files.
import { cpSync, rmSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
execSync('npx tsc -p tsconfig.json', { stdio: 'inherit' });
rmSync('web', { recursive: true, force: true });
mkdirSync('web');
for (const p of ['index.html', 'css', 'js']) cpSync(p, `web/${p}`, { recursive: true });
// demo password for the sign-in page, injected at build time (kept out of git)
writeFileSync('web/js/config.js', `window.QT_DEMO_PW = ${JSON.stringify(process.env.QT_PASSWORD || '')};\n`);
// cache-bust config.js so a stale copy can never hide the demo password
const v = Date.now();
writeFileSync('web/index.html', readFileSync('web/index.html', 'utf8').replace('js/config.js', `js/config.js?v=${v}`));
console.log('web/ ready');
