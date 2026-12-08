import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const skillPath = path.join(root, 'skills', 'word-relation-scoring', 'SKILL.md');
const endpoint = 'https://api.openai.com/v1/responses';
const cache = new Map();
const inFlight = new Map();
let skillVersion;
let skillText;

class ScoringServiceError extends Error {
  constructor(message) {
    super(message);
    this.status = 503;
  }
}

function skill() {
  let stat;
  try {
    stat = fs.statSync(skillPath);
  } catch {
    throw new ScoringServiceError('找不到判分 SKILL.md');
  }
  if (stat.mtimeMs !== skillVersion) {
    skillText = fs.readFileSync(skillPath, 'utf8');
    if (!skillText.includes('name: word-relation-scoring') ||
        !skillText.includes('## 判分方法')) {
      throw new ScoringServiceError('判分 SKILL.md 内容无效');
    }
    skillVersion = stat.mtimeMs;
    cache.clear();
  }
  return { text: skillText, version: skillVersion };
}

export function assertConfigured() {
  skill();
  if (!process.env.OPENAI_API_KEY) {
    throw new ScoringServiceError('请先在服务器设置 OPENAI_API_KEY');
  }
}

const scoreSchema = {
  type: 'object',
  properties: { score: { type: 'number' }, reason: { type: 'string' } },
  required: ['score', 'reason'], additionalProperties: false
};
const hintSchema = {
  type: 'object',
  properties: { word: { type: 'string' }, score: { type: 'number' },
    reason: { type: 'string' } },
  required: ['word', 'score', 'reason'], additionalProperties: false
};

function validateJudgment(value, hint = false) {
  if (!value || typeof value !== 'object' ||
      !Number.isFinite(value.score) || value.score < 0 || value.score > 100 ||
      typeof value.reason !== 'string' || !value.reason.trim()) {
    throw new ScoringServiceError('OpenAI API 返回了无效的判分');
  }
  const result = {
    score: Math.round(value.score * 10) / 10,
    reason: value.reason.trim().slice(0, 200)
  };
  if (hint) {
    if (typeof value.word !== 'string' ||
        !/^[\p{Script=Han}]{1,8}$/u.test(value.word)) {
      throw new ScoringServiceError('OpenAI API 返回了无效的补充提示词');
    }
    result.word = value.word;
  }
  return result;
}

async function askGpt(input, schema, name, instructions) {
  assertConfigured();
  const timeout = Number(process.env.OPENAI_TIMEOUT_MS || 60_000);
  const body = {
    model: process.env.OPENAI_MODEL || 'gpt-6.2-sol',
    store: false,
    input: [
      { role: 'developer', content: skill().text + '\n\n' + instructions },
      { role: 'user', content: JSON.stringify(input) }
    ],
    text: { format: { type: 'json_schema', name, schema, strict: true } },
    max_output_tokens: 1000
  };
  let response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json',
        Authorization: 'Bearer ' + process.env.OPENAI_API_KEY },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(Number.isFinite(timeout) && timeout > 0 ? timeout : 60_000)
    });
  } catch {
    throw new ScoringServiceError('OpenAI API 无法连接或请求超时；本局未使用其他方式判分');
  }
  if (!response.ok) {
    throw new ScoringServiceError('OpenAI API 返回 HTTP ' + response.status + '；本局未使用其他方式判分');
  }
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new ScoringServiceError('OpenAI API 响应不是有效 JSON');
  }
  if (payload.status !== 'completed') {
    throw new ScoringServiceError('OpenAI API 未完成判分');
  }
  const content = payload.output?.flatMap(item => item.type === 'message' ?
    item.content || [] : []).find(item => item.type === 'output_text')?.text;
  if (!content) throw new ScoringServiceError('OpenAI API 没有返回判分结果');
  try {
    return JSON.parse(content);
  } catch {
    throw new ScoringServiceError('OpenAI API 判分格式无效');
  }
}

export async function scoreWords(a, b) {
  const version = skill().version;
  const key = version + '\0' + [a, b].sort().join('\0');
  if (cache.has(key)) return cache.get(key);
  if (inFlight.has(key)) return inFlight.get(key);
  const task = askGpt({ task: 'score', answer: a, clue: b }, scoreSchema,
    'word_relation_score',
    '请仅依据上述 SKILL 给这一对中文词判分。无论两词是否相同都由你给出分数。只写一条简明、可核查的理由；不要编造场景。')
    .then(value => validateJudgment(value));
  inFlight.set(key, task);
  try {
    const result = await task;
    if (cache.size >= 20_000) cache.delete(cache.keys().next().value);
    cache.set(key, result);
    return result;
  } finally {
    inFlight.delete(key);
  }
}

export async function suggestHint(secret, shown) {
  const value = await askGpt({ task: 'suggest', answer: secret,
    shown: [...shown] }, hintSchema, 'automatic_hint',
  '请为隐藏词生成一个最有帮助的中文提示词，并仅依据上述 SKILL 给这个提示词与隐藏词判分。提示词不能是答案本身，也不能与已经亮出的词重复；尽量直接且常见。');
  const result = validateJudgment(value, true);
  if (result.word === secret || shown.has(result.word)) {
    throw new ScoringServiceError('OpenAI API 给出的补充提示词与答案或已有提示重复');
  }
  return result;
}
