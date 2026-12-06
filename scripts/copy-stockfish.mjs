import fs from 'node:fs';
import path from 'node:path';

const srcDir = path.resolve(process.cwd(), 'node_modules', 'stockfish', 'bin');
const outDir = path.resolve(process.cwd(), 'public', 'stockfish');

const files = [
  'stockfish-19-lite.js',
  'stockfish-19-lite.wasm',
  'stockfish-19-lite-single.js',
  'stockfish-19-lite-single.wasm',
];

fs.mkdirSync(outDir, { recursive: true });

for (const file of files) {
  const from = path.join(srcDir, file);
  const to = path.join(outDir, file);
  if (!fs.existsSync(from)) {
    throw new Error(`Missing Stockfish binary: ${from}`);
  }
  fs.copyFileSync(from, to);
}

console.log(`Copied ${files.length} Stockfish 19 WASM files to ${outDir}`);
