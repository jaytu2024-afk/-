import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pinyin } from 'pinyin-pro';
import { cosineSimilarity } from './similarity.mjs';
import { remoteConfigured, remoteRelationScore } from './remote-relation.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const lexicon = JSON.parse(fs.readFileSync(path.join(root, 'lexicon.json'), 'utf8'));
const verbs = new Set(lexicon.verbs || []);
const conceptNet = JSON.parse(fs.readFileSync(path.join(root, 'conceptnet-zh.json'), 'utf8')).relations;
const ancestorCache = new Map();
const resultCache = new Map();
const variantCache = new Map();
const categoryVariantCache = new Map();
const conceptWords = new Map();
const hierarchyChildCounts = new Map();
const locationCounts = new Map();
const wordnetChildCounts = new Map();
for (const relation of Object.values(conceptNet)) {
  for (const parent of relation.hierarchy || []) {
    hierarchyChildCounts.set(parent, (hierarchyChildCounts.get(parent) || 0) + 1);
  }
  for (const location of relation.location || []) {
    locationCounts.set(location, (locationCounts.get(location) || 0) + 1);
  }
}
for (const relation of Object.values(lexicon.relations)) {
  for (const parent of relation.hypernym || []) {
    wordnetChildCounts.set(parent, (wordnetChildCounts.get(parent) || 0) + 1);
  }
}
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

function variants(word) {
  if (variantCache.has(word)) return variantCache.get(word);
  const found = new Map([[word, 0]]);
  for (const concept of concepts(word)) {
    for (const alias of conceptWords.get(concept) || []) {
      if ([...alias].length >= 2) found.set(alias, 0);
    }
    for (const parent of edges(concept).hypernym || []) {
      const names = conceptWords.get(parent) || [];
      if (names.length > 20) continue;
      for (const name of names) if (!found.has(name)) found.set(name, 1);
    }
  }
  variantCache.set(word, found);
  return found;
}

function strongBridge(a, b, cosine) {
  if (cosine < 0.52 || (!verbs.has(a) && !verbs.has(b))) return 0;
  const left = variants(a);
  const right = variants(b);
  for (const [source, sourceCost] of left) {
    for (const [target, targetCost] of right) {
      if (sourceCost + targetCost > 1) continue;
      const sourceEdges = conceptNet[source] || {};
      const targetEdges = conceptNet[target] || {};
      if (['purpose', 'causes', 'capable'].some(kind =>
        (sourceEdges[kind] || []).includes(target) ||
        (targetEdges[kind] || []).includes(source))) return 96;
    }
  }
  return 0;
}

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

const placeConcepts = new Set([
  ...concepts('建筑物'), ...concepts('地点'), ...concepts('场所')
]);
function isPhysicalPlace(word) {
  const parents = ancestors(word);
  return [...placeConcepts].some(concept => parents.has(concept));
}

function categoryVariants(word) {
  if (categoryVariantCache.has(word)) return categoryVariantCache.get(word);
  const found = new Map([[word, 0]]);
  for (const [concept, depth] of ancestors(word)) {
    if (depth > 2 || (depth > 0 && (wordnetChildCounts.get(concept) || 0) > 100)) {
      continue;
    }
    const names = conceptWords.get(concept) || [];
    if (names.length > 20) continue;
    for (const name of names) {
      if ([...name].length < 2 || [...name].length > 5) continue;
      if (!found.has(name) || found.get(name) > depth) found.set(name, depth);
    }
  }
  categoryVariantCache.set(word, found);
  return found;
}

async function categoryBridge(a, b, cosine) {
  if (cosine < 0.42) return { hierarchy: 0, synonym: 0 };
  let hierarchy = 0;
  let synonym = 0;
  let membership = false;
  let nearSynonymEvidence = false;
  for (const [left, leftDepth] of categoryVariants(a)) {
    for (const [right, rightDepth] of categoryVariants(b)) {
      const depth = leftDepth + rightDepth;
      if (depth > 2 || left === right) continue;
      const leftEdges = conceptNet[left] || {};
      const rightEdges = conceptNet[right] || {};
      const connected = kind => (leftEdges[kind] || []).includes(right) ||
        (rightEdges[kind] || []).includes(left);
      const parents = (leftEdges.hierarchy || []).filter(parent =>
        (rightEdges.hierarchy || []).includes(parent) &&
        (hierarchyChildCounts.get(parent) || 0) <= 25);
      if (!connected('part') && !connected('hierarchy') && !parents.length) continue;
      const pairCosine = depth === 0 ? cosine : await cosineSimilarity(left, right);
      if (pairCosine < 0.54) continue;
      if (connected('part') || connected('hierarchy')) {
        hierarchy = Math.max(hierarchy, depth === 0 ? 90 : depth === 1 ? 88 : 85);
        if (depth === 0) membership = true;
      }
      for (const parent of parents) {
        if (depth === 0 && cosine < 0.57) continue;
        hierarchy = Math.max(hierarchy, depth === 0 ? 91 : depth === 1 ? 88 : 85);
        const sharedPart = (leftEdges.part || []).some(item =>
          (rightEdges.part || []).includes(item));
        if (depth === 0 && cosine >= 0.55 && sharedPart && !connected('part')) {
          nearSynonymEvidence = true;
        }
      }
    }
  }
  if (nearSynonymEvidence && !membership &&
      (!concepts(a).length || !concepts(b).length)) synonym = 96;
  return { hierarchy, synonym };
}

function lexicalSignals(a, b, cosine) {
  const left = new Set(concepts(a));
  const right = new Set(concepts(b));
  const shared = [...left].some(concept => right.has(concept));
  let synonym = shared ? 97 : 0;
  let opposite = 0;
  let scene = 0;
  for (const concept of left) {
    const relation = edges(concept);
    if ((relation.similar || []).some(id => right.has(id))) synonym = Math.max(synonym, 90);
    if ((relation.antonym || []).some(id => right.has(id))) opposite = 96;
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
      const childCount = wordnetChildCounts.get(concept) || 0;
      const distance = leftDepth + rightDepth;
      const siblingScore = distance === 2 ?
        childCount <= 100 ? 92 : childCount <= 250 ? 85 : 65 :
        distance === 3 ? childCount <= 25 ? 82 : childCount <= 100 ? 75 : 60 :
        childCount <= 25 ? 72 : 58;
      hierarchy = Math.max(hierarchy, siblingScore);
    }
  }
  const directA = conceptNet[a] || {};
  const directB = conceptNet[b] || {};
  const connected = kind => (directA[kind] || []).includes(b) ||
    (directB[kind] || []).includes(a);
  if (connected('synonym')) synonym = Math.max(synonym, 96);
  if (connected('opposite')) opposite = Math.max(opposite, 96);
  if (connected('hierarchy')) hierarchy = Math.max(hierarchy, 90);
  if (connected('location')) scene = Math.max(scene, 89);
  if (connected('part')) scene = Math.max(scene, 88);
  if (connected('related')) scene = Math.max(scene, 75);
  if (cosine >= 0.5 && (directA.location || []).some(location =>
    [...location].length >= 2 && (locationCounts.get(location) || 0) <= 200 &&
    isPhysicalPlace(location) && (directB.location || []).includes(location))) {
    scene = Math.max(scene, 85);
  }
  const strongKinds = ['purpose', 'causes', 'capable'];
  if (strongKinds.some(connected)) {
    scene = Math.max(scene, verbs.has(a) || verbs.has(b) ? 97 : 82);
  }
  if (connected('desires') || connected('subevent') ||
      connected('prerequisite')) scene = Math.max(scene, 90);
  const commonParents = (directA.hierarchy || []).filter(parent =>
    (directB.hierarchy || []).includes(parent));
  for (const parent of commonParents) {
    const sameHead = a.endsWith(parent) && b.endsWith(parent) &&
      [...a].length > [...parent].length && [...b].length > [...parent].length;
    const childCount = hierarchyChildCounts.get(parent) || 0;
    const categoryScore = sameHead ? 93 :
      cosine >= 0.57 ? childCount <= 25 ? 91 : childCount <= 150 ? 85 : 78 :
      cosine >= 0.5 ? childCount <= 25 ? 78 : 75 : 65;
    hierarchy = Math.max(hierarchy, categoryScore);
  }
  return { synonym, opposite, hierarchy, scene };
}

function soundSignal(a, b) {
  if (a === b || [...a].length !== [...b].length) return 0;
  const left = pinyin(a, { toneType: 'none', type: 'array' });
  const right = pinyin(b, { toneType: 'none', type: 'array' });
  if (left.every((value, index) => value === right[index])) {
    const tonesA = pinyin(a, { toneType: 'num', type: 'array' });
    const tonesB = pinyin(b, { toneType: 'num', type: 'array' });
    return tonesA.every((value, index) => value === tonesB[index]) ? 96 : 90;
  }
  const matching = left.filter((value, index) => value === right[index]).length;
  return matching >= 2 ? Math.min(64, 26 + matching * 10) : 0;
}

export async function scoreWords(a, b, { useRemote = true } = {}) {
  if (a === b) return { score: 100, signals: { identical: 100 } };
  const tryRemote = useRemote && remoteConfigured();
  const key = [a, b].sort().join('\0') + (tryRemote ? '\0remote' : '\0local');
  if (resultCache.has(key)) return resultCache.get(key);
  const cosine = await cosineSimilarity(a, b);
  const semantic = clamp(cosine < 0.49 ?
    (cosine - 0.35) / 0.14 * 49 : 50 + (cosine - 0.49) / 0.31 * 45);
  const lexical = lexicalSignals(a, b, cosine);
  const category = await categoryBridge(a, b, cosine);
  lexical.hierarchy = Math.max(lexical.hierarchy, category.hierarchy);
  lexical.synonym = Math.max(lexical.synonym, category.synonym);
  lexical.scene = Math.max(lexical.scene, strongBridge(a, b, cosine));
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
  const ceiling = ranked[0] >= 95 ? 99.9 : ranked[0] >= 85 ? 94.9 :
    ranked[0] >= 50 ? 84.9 : 49.9;
  const supportWeight = ranked[0] >= 95 ? 0.02 : ranked[0] >= 85 ? 0.03 : 0.05;
  let score = round(Math.min(ceiling, ranked[0] + ranked[1] * supportWeight));
  const remote = tryRemote && score < 95 ? await remoteRelationScore(a, b) : null;
  if (remote && remote.score > score) {
    score = remote.score;
    signals.remote = remote.score;
  }
  const result = { score, signals };
  if (!tryRemote || remote || score >= 95) {
    if (resultCache.size >= 20000) resultCache.delete(resultCache.keys().next().value);
    resultCache.set(key, result);
  }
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
