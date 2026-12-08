import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.OPENAI_API_KEY = 'test-key';
const { scoreWords, suggestHint } = await import('./gpt-scoring.mjs');
const originalFetch = globalThis.fetch;

function response(value) {
  return { ok: true, json: async () => ({
    status: 'completed',
    output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(value) }] }]
  }) };
}

test('GPT receives the scoring SKILL and alone assigns scores', async () => {
  const requests = [];
  globalThis.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    requests.push({ url, options, body });
    const input = JSON.parse(body.input[1].content);
    if (input.task === 'suggest') return response({ word: '写作', score: 98, reason: '行为与成果直接相关' });
    return response({ score: input.answer === input.clue ? 100 : 94,
      reason: '直接的上下位关系' });
  };
  try {
    const first = await scoreWords('苹果', '水果');
    assert.deepEqual(first, { score: 94, reason: '直接的上下位关系' });
    assert.deepEqual(await scoreWords('水果', '苹果'), first);
    assert.equal(requests.length, 1, '同一词对由 GPT 判一次后缓存');
    assert.equal((await scoreWords('苹果', '苹果')).score, 100);
    assert.equal(requests.length, 2, '相同词也须交给 GPT 判分');
    assert.equal(requests[0].url, 'https://api.openai.com/v1/responses');
    assert.equal(requests[0].options.headers.Authorization, 'Bearer test-key');
    assert.equal(requests[0].body.store, false);
    assert.equal(requests[0].body.text.format.type, 'json_schema');
    assert.match(requests[0].body.input[0].content, /作文／写作/);
    assert.match(requests[0].body.input[0].content, /最强且有明确依据/);
    assert.deepEqual(await suggestHint('作文', new Set(['考试'])),
      { word: '写作', score: 98, reason: '行为与成果直接相关' });
    assert.equal(requests.length, 3);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('GPT failure does not produce a fallback score', async () => {
  globalThis.fetch = async () => { throw new Error('offline'); };
  try {
    await assert.rejects(scoreWords('独特词', '另一词'), /OpenAI API/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('missing API key cannot silently produce a score', async () => {
  delete process.env.OPENAI_API_KEY;
  try {
    await assert.rejects(scoreWords('没有密钥', '无法判分'), /OPENAI_API_KEY/);
  } finally {
    process.env.OPENAI_API_KEY = 'test-key';
  }
});
