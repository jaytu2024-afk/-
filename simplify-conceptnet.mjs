// Normalize ConceptNet's predominantly traditional Chinese terms for the game.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import OpenCC from 'opencc-js';

const root = path.dirname(fileURLToPath(import.meta.url));
const raw = JSON.parse(fs.readFileSync(path.join(root, '.source-data', 'conceptnet-raw.json'), 'utf8'));
const simplify = OpenCC.Converter({ from: 'tw', to: 'cn' });
const merged = new Map();
for (const [term, kinds] of Object.entries(raw.relations)) {
  const word = simplify(term);
  if (!merged.has(word)) merged.set(word, new Map());
  for (const [kind, neighbors] of Object.entries(kinds)) {
    if (!merged.get(word).has(kind)) merged.get(word).set(kind, new Set());
    const destination = merged.get(word).get(kind);
    for (const neighbor of neighbors) {
      const normalized = simplify(neighbor);
      if (normalized !== word) destination.add(normalized);
    }
  }
}
const relations = {};
for (const [word, kinds] of [...merged].sort((a, b) => a[0].localeCompare(b[0], 'zh-CN'))) {
  relations[word] = {};
  for (const [kind, neighbors] of kinds) relations[word][kind] = [...neighbors].sort();
}
fs.writeFileSync(path.join(root, 'conceptnet-zh.json'), JSON.stringify({
  source: 'ConceptNet 5.7; traditional to simplified with OpenCC', relations
}));
console.log(Object.keys(relations).length, 'normalized words');
