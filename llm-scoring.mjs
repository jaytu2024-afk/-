import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const skillPath = path.join(root, 'skills', 'word-relation-scoring', 'SKILL.md');
const configPath = path.join(root, 'llm.config.local.json');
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

function configuration() {
  let local = {};
  if (fs.existsSync(configPath)) {
    try {
      local = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    } catch {
      throw new ScoringServiceError('llm.config.local.json 不是有效 JSON');
    }
  }
  const apiUrl = process.env.LLM_API_URL ?? local.apiUrl;
  const model = process.env.LLM_MODEL ?? local.model;
  const apiKey = process.env.LLM_API_KEY ?? local.apiKey ?? '';
  const timeoutMs = Number(process.env.LLM_TIMEOUT_MS ?? local.timeoutMs ?? 120_000);
  if (!apiUrl || !model) {
    throw new ScoringServiceError('请配置 LLM_API_URL 和 LLM_MODEL，或填写 llm.config.local.json');
  }
  if (typeof apiUrl !== 'string' || typeof model !== 'string' ||
      typeof apiKey !== 'string' || !model.trim()) {
    throw new ScoringServiceError('大模型接口配置格式无效');
  }
  let url;
  try {
    url = new URL(apiUrl);
  } catch {
    throw new ScoringServiceError('LLM_API_URL 不是有效网址');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new ScoringServiceError('LLM_API_URL 只能是没有内嵌凭据的 HTTP/HTTPS 地址');
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (apiKey && url.protocol !== 'https:' && !loopback) {
    throw new ScoringServiceError('带 API Key 的远端接口必须使用 HTTPS');
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 600_000) {
    throw new ScoringServiceError('LLM_TIMEOUT_MS 必须在 1 到 600000 毫秒之间');
  }
  const signature = crypto.createHash('sha256').update(JSON.stringify([
    url.href, model, apiKey
  ])).digest('hex');
  return { apiUrl: url.href, model, apiKey, timeoutMs, signature };
}

function validateJudgment(value, hint = false) {
  if (!value || typeof value !== 'object' ||
      !Number.isFinite(value.score) || value.score < 0 || value.score > 100 ||
      typeof value.reason !== 'string' || !value.reason.trim()) {
    throw new ScoringServiceError('模型接口返回了无效的判分');
  }
  const result = {
    score: Math.round(value.score * 10) / 10,
    reason: value.reason.trim().slice(0, 200)
  };
  if (hint) {
    if (typeof value.word !== 'string' ||
        !/^[\p{Script=Han}]{1,8}$/u.test(value.word)) {
      throw new ScoringServiceError('模型接口返回了无效的补充提示词');
    }
    result.word = value.word;
  }
  return result;
}

function parseModelText(message) {
  let content = message?.content;
  if (Array.isArray(content)) content = content.map(item => item.text || '').join('');
  if (typeof content !== 'string' || !content.trim()) {
    throw new ScoringServiceError('模型接口没有返回文字内容');
  }
  content = content.trim().replace(/^<think>[\s\S]*?<\/think>\s*/i, '')
    .replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
  try {
    return JSON.parse(content);
  } catch {
    throw new ScoringServiceError('模型没有按要求返回 JSON 判分');
  }
}

async function askModel(input, context, fields) {
  const { config, skillText: instructions } = context;
  const body = {
    model: config.model,
    messages: [
      { role: 'system', content: instructions + '\n\n' + fields.prompt +
        '\n只输出一个 JSON 对象，字段：' + fields.schema + '。不要 Markdown 或额外文字。' },
      { role: 'user', content: JSON.stringify(input) }
    ],
    stream: false,
    max_tokens: 300,
    chat_template_kwargs: { enable_thinking: false }
  };
  const headers = { 'Content-Type': 'application/json' };
  if (config.apiKey) headers.Authorization = 'Bearer ' + config.apiKey;
  let response;
  try {
    response = await fetch(config.apiUrl, {
      method: 'POST', headers, body: JSON.stringify(body),
      signal: AbortSignal.timeout(config.timeoutMs)
    });
  } catch {
    throw new ScoringServiceError('模型接口无法连接或请求超时；未使用其他方式判分');
  }
  if (!response.ok) {
    throw new ScoringServiceError('模型接口返回 HTTP ' + response.status +
      '；未使用其他方式判分');
  }
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new ScoringServiceError('模型接口响应不是有效 JSON');
  }
  return parseModelText(payload.choices?.[0]?.message);
}

function context() {
  const currentSkill = skill();
  const config = configuration();
  return { config, skillText: currentSkill.text,
    version: currentSkill.version + '\0' + config.signature };
}

export async function checkScoringReady() {
  const result = await askModel({ task: 'score', answer: '作文', clue: '写作' },
    context(), {
      schema: 'score（0–100 的数字）、reason（简短中文依据）',
      prompt: '请仅依据上述 SKILL 给这一对中文词判分。理由须具体、可核查。'
    });
  validateJudgment(result);
}

export async function scoreWords(a, b) {
  const settings = context();
  const key = settings.version + '\0' + [a, b].sort().join('\0');
  if (cache.has(key)) return cache.get(key);
  if (inFlight.has(key)) return inFlight.get(key);
  const task = askModel({ task: 'score', answer: a, clue: b }, settings, {
    schema: 'score（0–100 的数字）、reason（简短中文依据）',
    prompt: '请仅依据上述 SKILL 给这一对中文词判分。无论两词是否相同都由你给出分数。理由须具体、可核查，不要编造场景。'
  }).then(value => validateJudgment(value));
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
  const value = await askModel({ task: 'suggest', answer: secret,
    shown: [...shown] }, context(), {
    schema: 'word（1–8 个汉字）、score（0–100 的数字）、reason（简短中文依据）',
    prompt: '请为隐藏词生成一个最有帮助的中文提示词，并仅依据上述 SKILL 给该词与隐藏词判分。提示词不能是答案本身，也不能与已经亮出的词重复；尽量直接且常见。'
  });
  const result = validateJudgment(value, true);
  if (result.word === secret || shown.has(result.word)) {
    throw new ScoringServiceError('模型给出的补充提示词与答案或已有提示重复');
  }
  return result;
}
