import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = resolve(HERE, '../public');
const DIST_DIR = resolve(HERE, '../dist');
const DOCS_DIR = resolve(HERE, '../docs');
const DATA_FILE = resolve(PUBLIC_DIR, 'data/solana-radar.json');

if (!existsSync(DATA_FILE)) {
  console.error('Missing public/data/solana-radar.json. Run `npm run fetch` first.');
  process.exit(1);
}

const data = JSON.parse(readFileSync(DATA_FILE, 'utf8'));
if (!Array.isArray(data.rows) || data.rows.length === 0) {
  console.error('Invalid solana-radar.json: rows array is empty.');
  process.exit(1);
}

for (const outDir of [DIST_DIR, DOCS_DIR]) {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  cpSync(PUBLIC_DIR, outDir, { recursive: true });
}

console.log(
  `Built dist/ and docs/ successfully (${data.rows.length} Solana pre-token protocols, ${data.trending_pools?.length ?? 0} trending pools, snapshot ${data.as_of}).`,
);
