import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.LLM_API_URL = 'https://model.example/v1/chat/completions';
process.env.LLM_MODEL = 'example-model';
process.env.LLM_API_KEY = 'test-key';
const { scoreWords, suggestHint } = await import('./llm-scoring.mjs');
const originalFetch = globalThis.fetch;

function response(value, fenced = false) {
  const content = JSON.stringify(value);
  return { ok: true, json: async () => ({ choices: [{ message: {
    content: fenced ? '```json\n' + content + '\n```' : content
  } }] }) };
}

test('compatible model receives the SKILL and alone assigns scores', async () => {
  const requests = [];
  globalThis.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    requests.push({ url, options, body });
    const input = JSON.parse(body.messages[1].content);
    if (input.task === 'suggest') return response({ word: '写作', score: 98, reason: '行为与成果直接相关' });
    return response({ score: input.answer === input.clue ? 100 : 94,
      reason: '直接的上下位关系' }, true);
  };
  try {
    const first = await scoreWords('苹果', '水果');
    assert.deepEqual(first, { score: 94, reason: '直接的上下位关系' });
    assert.deepEqual(await scoreWords('水果', '苹果'), first);
    assert.equal(requests.length, 1, '同一词对缓存一次模型结果');
    assert.equal((await scoreWords('苹果', '苹果')).score, 100);
    assert.equal(requests.length, 2, '相同词也须交给模型判分');
    assert.equal(requests[0].url, process.env.LLM_API_URL);
    assert.equal(requests[0].options.headers.Authorization, 'Bearer test-key');
    assert.equal(requests[0].body.model, 'example-model');
    assert.equal(requests[0].body.stream, false);
    assert.match(requests[0].body.messages[0].content, /作文／写作/);
    assert.match(requests[0].body.messages[0].content, /最强且有明确依据/);
    assert.deepEqual(await suggestHint('作文', new Set(['考试'])),
      { word: '写作', score: 98, reason: '行为与成果直接相关' });
    assert.equal(requests.length, 3);
    process.env.LLM_MODEL = 'another-model';
    await scoreWords('苹果', '水果');
    assert.equal(requests.length, 4, '换模型后不能使用旧模型的缓存分数');
  } finally {
    process.env.LLM_MODEL = 'example-model';
    globalThis.fetch = originalFetch;
  }
});

test('provider failure does not produce a fallback score', async () => {
  globalThis.fetch = async () => { throw new Error('offline'); };
  try {
    await assert.rejects(scoreWords('独特词', '另一词'), /模型接口/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('missing configuration and unsafe keyed HTTP fail clearly', async () => {
  process.env.LLM_MODEL = '';
  try {
    await assert.rejects(scoreWords('没有模型', '无法判分'), /LLM_MODEL/);
  } finally {
    process.env.LLM_MODEL = 'example-model';
  }
  process.env.LLM_API_URL = 'http://remote.example/v1/chat/completions';
  try {
    await assert.rejects(scoreWords('密钥', '明文传输'), /HTTPS/);
  } finally {
    process.env.LLM_API_URL = 'https://model.example/v1/chat/completions';
  }
});
