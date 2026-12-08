import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import vm from 'node:vm';

test('提示词判分失败时保留输入，等待期间显示状态并阻止重复提交', async () => {
  const listeners = new Map();
  const input = {
    dataset: { draft: 'hint' }, type: 'text', value: '', selectionStart: 0,
    focus() {}, setSelectionRange() {}
  };
  const button = { disabled: false };
  const app = {
    html: '',
    set innerHTML(value) {
      this.html = value;
      input.value = '';
      button.disabled = false;
    },
    get innerHTML() { return this.html; },
    querySelectorAll(selector) {
      if (selector === 'input[data-draft]') return this.html.includes('hint-form') ? [input] : [];
      if (selector === 'button') return [button];
      return [];
    },
    querySelector() { return null; },
    addEventListener(name, callback) { listeners.set(name, callback); }
  };
  const gameState = {
    code: '123456', you: 'host', hostId: 'host', phase: 'hint', round: 1,
    turnNumber: 1, totalTurns: 2, deadline: null,
    players: [{ id: 'host', name: '甲', score: 0, pieces: 1 }],
    turn: { setterId: 'host', secret: '苹果', stage: 1, stageHintCount: 0, hints: [] }
  };
  const saved = new Map([['hidden-word-session', JSON.stringify({ code: '123456', token: 'secret' })]]);
  const requests = [];
  const context = {
    document: { querySelector: () => app, activeElement: input },
    localStorage: {
      getItem: key => saved.get(key) || null,
      setItem: (key, value) => saved.set(key, value),
      removeItem: key => saved.delete(key)
    },
    location: { origin: 'http://localhost:3000', search: '' },
    history: { replaceState() {} },
    URLSearchParams, setInterval() {},
    EventSource: class { addEventListener() {} close() {} },
    fetch: async (url, options) => {
      if (url.startsWith('/api/state')) return { ok: true, json: async () => gameState };
      if (url === '/api/action') return new Promise(resolve => requests.push({ options, resolve }));
      throw new Error('Unexpected request ' + url);
    }
  };
  vm.runInNewContext(fs.readFileSync(new URL('./app.js', import.meta.url), 'utf8'), context);
  await new Promise(resolve => setImmediate(resolve));
  assert.match(app.innerHTML, /hint-form/);
  input.value = '水果';
  const form = { id: 'hint-form', elements: { hint: input } };
  const submit = () => listeners.get('submit')({ preventDefault() {}, target: form });
  const first = submit();
  assert.match(app.innerHTML, /判分中/);
  assert.equal(button.disabled, true);
  assert.equal(requests.length, 1);
  await submit();
  assert.equal(requests.length, 1);
  requests[0].resolve({ ok: false, json: async () => ({ error: '模型接口暂时不可用' }) });
  await first;
  assert.match(app.innerHTML, /模型接口暂时不可用/);
  assert.equal(input.value, '水果');
  assert.equal(button.disabled, false);
  const retry = submit();
  requests[1].resolve({ ok: true, json: async () => ({ ok: true }) });
  await retry;
  assert.equal(input.value, '');
});
