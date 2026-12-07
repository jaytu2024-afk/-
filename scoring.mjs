import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pinyin } from 'pinyin-pro';
import { cosineSimilarity } from './similarity.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const lexicon = JSON.parse(fs.readFileSync(path.join(root, 'lexicon.json'), 'utf8'));
const conceptNet = JSON.parse(fs.readFileSync(path.join(root, 'conceptnet-zh.json'), 'utf8')).relations;
const ancestorCache = new Map();
const resultCache = new Map();
const conceptWords = new Map();
for (const [word, concepts] of Object.entries(lexicon.words)) {
  if ([...word].length > 5) continue;
  for (const concept of concepts) {
    if (!conceptWords.has(concept)) conceptWords.set(concept, []);
    conceptWords.get(concept).push(word);
  }
}

const round = value => Math.round(value * 10) / 10;
const clamp = value => Math.max(0, Math.min(99.9, value));
const concepts = word => lexicon.words[word] || [];
const edges = concept => lexicon.relations[concept] || {};

function ancestors(word) {
  if (ancestorCache.has(word)) return ancestorCache.get(word);
  const found = new Map();
  let frontier = concepts(word).map(concept => [concept, 0]);
  while (frontier.length) {
    const next = [];
    for (const [concept, depth] of frontier) {
      if (found.has(concept) && found.get(concept) <= depth) continue;
      found.set(concept, depth);
      if (depth < 7) for (const parent of edges(concept).hypernym || []) {
        next.push([parent, depth + 1]);
      }
    }
    frontier = next;
  }
  ancestorCache.set(word, found);
  return found;
}

function lexicalSignals(a, b) {
  const left = new Set(concepts(a));
  const right = new Set(concepts(b));
  const shared = [...left].some(concept => right.has(concept));
  let synonym = shared ? 97 : 0;
  let opposite = 0;
  let scene = 0;
  for (const concept of left) {
    const relation = edges(concept);
    if ((relation.similar || []).some(id => right.has(id))) synonym = Math.max(synonym, 90);
    if ((relation.antonym || []).some(id => right.has(id))) opposite = 83;
    if ((relation.part || []).some(id => right.has(id))) scene = Math.max(scene, 84);
    if ((relation.scene || []).some(id => right.has(id))) scene = Math.max(scene, 77);
  }
  for (const concept of right) {
    const relation = edges(concept);
    if ((relation.part || []).some(id => left.has(id))) scene = Math.max(scene, 84);
    if ((relation.scene || []).some(id => left.has(id))) scene = Math.max(scene, 77);
  }
  const leftParents = ancestors(a);
  const rightParents = ancestors(b);
  let hierarchy = 0;
  for (const concept of right) {
    const depth = leftParents.get(concept);
    if (depth > 0) hierarchy = Math.max(hierarchy, 96 - depth * 4);
  }
  for (const concept of left) {
    const depth = rightParents.get(concept);
    if (depth > 0) hierarchy = Math.max(hierarchy, 96 - depth * 4);
  }
  for (const [concept, leftDepth] of leftParents) {
    const rightDepth = rightParents.get(concept);
    if (leftDepth > 0 && rightDepth > 0 && leftDepth <= 3 && rightDepth <= 3) {
      hierarchy = Math.max(hierarchy, 74 - (leftDepth + rightDepth - 2) * 5);
    }
  }
  const directA = conceptNet[a] || {};
  const directB = conceptNet[b] || {};
  const connected = kind => (directA[kind] || []).includes(b) ||
    (directB[kind] || []).includes(a);
  if (connected('synonym')) synonym = Math.max(synonym, 96);
  if (connected('opposite')) opposite = Math.max(opposite, 85);
  if (connected('hierarchy')) hierarchy = Math.max(hierarchy, 88);
  if (connected('location')) scene = Math.max(scene, 86);
  if (connected('part')) scene = Math.max(scene, 84);
  if (connected('related')) scene = Math.max(scene, 75);
  return { synonym, opposite, hierarchy, scene };
}

function soundSignal(a, b) {
  if (a === b || [...a].length !== [...b].length) return 0;
  const left = pinyin(a, { toneType: 'none', type: 'array' });
  const right = pinyin(b, { toneType: 'none', type: 'array' });
  if (left.every((value, index) => value === right[index])) {
    const tonesA = pinyin(a, { toneType: 'num', type: 'array' });
    const tonesB = pinyin(b, { toneType: 'num', type: 'array' });
    return tonesA.every((value, index) => value === tonesB[index]) ? 91 : 82;
  }
  const matching = left.filter((value, index) => value === right[index]).length;
  return matching >= 2 ? Math.min(64, 26 + matching * 10) : 0;
}

export async function scoreWords(a, b) {
  if (a === b) return { score: 100, signals: { identical: 100 } };
  const key = [a, b].sort().join('\0');
  if (resultCache.has(key)) return resultCache.get(key);
  const cosine = await cosineSimilarity(a, b);
  const semantic = clamp((cosine - 0.39) / 0.44 * 82);
  const lexical = lexicalSignals(a, b);
  const sound = soundSignal(a, b);
  const compound = a.length >= 2 && b.length >= 2 &&
    (a.includes(b) || b.includes(a)) ? 95 : 0;
  const signals = {
    semantic: round(semantic),
    scene: lexical.scene,
    sound,
    opposite: lexical.opposite,
    hierarchy: lexical.hierarchy,
    synonym: lexical.synonym,
    compound
  };
  const ranked = Object.values(signals).sort((x, y) => y - x);
  const score = round(clamp(ranked[0] + ranked[1] * 0.08));
  const result = { score, signals };
  if (resultCache.size >= 20000) resultCache.delete(resultCache.keys().next().value);
  resultCache.set(key, result);
  return result;
}

export function relatedCandidates(word) {
  const candidates = new Set();
  for (const neighbors of Object.values(conceptNet[word] || {})) {
    for (const candidate of neighbors) {
      if (candidate !== word) candidates.add(candidate);
      if (candidates.size >= 40) break;
    }
  }
  for (const concept of concepts(word)) {
    for (const neighbor of [concept, ...(edges(concept).hypernym || []),
      ...(edges(concept).part || []), ...(edges(concept).scene || [])]) {
      for (const candidate of conceptWords.get(neighbor) || []) {
        if (candidate !== word) candidates.add(candidate);
        if (candidates.size >= 60) return [...candidates];
      }
    }
  }
  return [...candidates];
}
