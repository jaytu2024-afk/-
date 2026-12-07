import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ort from 'onnxruntime-web';

const root = path.dirname(fileURLToPath(import.meta.url));
const modelRoot = path.join(root, 'models', 'bge-small-zh-v1.5');
const cache = new Map();
let sessionPromise;
let vocabulary;

function words() {
  if (!vocabulary) {
    const tokens = fs.readFileSync(path.join(modelRoot, 'vocab.txt'), 'utf8')
      .replace(/^\uFEFF/, '').split(/\r?\n/);
    vocabulary = new Map(tokens.map((token, index) => [token, index]));
  }
  return vocabulary;
}

async function session() {
  if (!sessionPromise) {
    ort.env.wasm.numThreads = 1;
    sessionPromise = ort.InferenceSession.create(
      fs.readFileSync(path.join(modelRoot, 'onnx', 'model_quantized.onnx')),
      { executionProviders: ['wasm'] }
    );
  }
  return sessionPromise;
}

function tokenize(word) {
  const vocab = words();
  return [
    vocab.get('[CLS]'),
    ...[...word].map(character => vocab.get(character) ?? vocab.get('[UNK]')),
    vocab.get('[SEP]')
  ];
}

async function embedding(word) {
  if (!cache.has(word)) {
    cache.set(word, (async () => {
      const model = await session();
      const ids = tokenize(word);
      const dims = [1, ids.length];
      const inputs = {
        input_ids: new ort.Tensor('int64', BigInt64Array.from(ids.map(BigInt)), dims),
        attention_mask: new ort.Tensor('int64', BigInt64Array.from(ids.map(() => 1n)), dims),
        token_type_ids: new ort.Tensor('int64', BigInt64Array.from(ids.map(() => 0n)), dims)
      };
      const feeds = Object.fromEntries(model.inputNames.map(name => [name, inputs[name]]));
      const output = await model.run(feeds);
      const tensor = output[model.outputNames[0]];
      const width = tensor.dims.at(-1);
      const vector = Float32Array.from(tensor.data.slice(0, width));
      let length = 0;
      for (const value of vector) length += value * value;
      length = Math.sqrt(length);
      for (let i = 0; i < vector.length; i++) vector[i] /= length;
      return vector;
    })());
  }
  return cache.get(word);
}

export async function warmup() {
  await embedding('词语');
}

export async function cosineSimilarity(a, b) {
  if (a === b) return 1;
  const [left, right] = await Promise.all([embedding(a), embedding(b)]);
  let dot = 0;
  for (let i = 0; i < left.length; i++) dot += left[i] * right[i];
  return Math.max(-1, Math.min(1, dot));
}

export function displayScore(cosine) {
  if (cosine >= 0.9999) return 100;
  return Math.round(Math.max(0, Math.min(99.9, (cosine - 0.2) / 0.55 * 100)) * 10) / 10;
}
