import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import vm from 'node:vm';

test('提示失败可重试，并且房间内可以退出返回首页', async () => {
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
  assert.match(app.innerHTML, /data-action="leave"[^>]*>退出房间/);
  const clickLeave = () => listeners.get('click')({
    target: { closest: () => ({ dataset: { action: 'leave' } }) }
  });
  const leaving = clickLeave();
  assert.equal(requests.length, 3);
  assert.equal(saved.has('hidden-word-session'), true);
  requests[2].resolve({ ok: false, json: async () => ({ error: '暂时无法退出' }) });
  await leaving;
  assert.equal(saved.has('hidden-word-session'), false);
  assert.match(app.innerHTML, /entry-form/);
  assert.match(app.innerHTML, /服务器未确认离场/);
});

test('开局后等待出题的玩家能看到系统分配给自己的信封词', async () => {
  const app = {
    innerHTML: '',
    querySelectorAll() { return []; },
    querySelector() { return null; },
    addEventListener() {}
  };
  const session = JSON.stringify({ code: '123456', token: 'guest-token' });
  const state = {
    code: '123456', you: 'guest', hostId: 'host', phase: 'select',
    round: 1, turnNumber: 1, totalTurns: 2, deadline: null,
    players: [
      { id: 'host', name: '甲', score: 0, pieces: 1 },
      { id: 'guest', name: '乙', score: 0, pieces: 1 }
    ],
    yourWords: ['苹果', '水果', '香蕉', '橘子', '葡萄'], usedWords: [],
    turn: { setterId: 'host', secret: null }
  };
  const context = {
    document: { querySelector: () => app, activeElement: null },
    localStorage: { getItem: () => session },
    location: { origin: 'http://localhost:3000', search: '' },
    history: { replaceState() {} },
    URLSearchParams, setInterval() {},
    EventSource: class { addEventListener() {} close() {} },
    fetch: async () => ({ ok: true, json: async () => state })
  };
  vm.runInNewContext(fs.readFileSync(new URL('./app.js', import.meta.url), 'utf8'), context);
  await new Promise(resolve => setImmediate(resolve));
  assert.match(app.innerHTML, /我的信封/);
  assert.match(app.innerHTML, /苹果/);
  assert.doesNotMatch(app.innerHTML, /data-action="envelope"/);
});

test('无人猜中的前两阶段结算页提示隐藏词仍保密', async () => {
  const app = {
    innerHTML: '',
    querySelectorAll() { return []; },
    querySelector() { return null; },
    addEventListener() {}
  };
  const session = JSON.stringify({ code: '123456', token: 'guest-token' });
  const state = {
    code: '123456', you: 'guest', hostId: 'host', phase: 'result',
    round: 1, turnNumber: 1, totalTurns: 2, deadline: null,
    players: [
      { id: 'host', name: '甲', score: 1, pieces: 1 },
      { id: 'guest', name: '乙', score: 0, pieces: 1 }
    ],
    yourWords: ['苹果'], usedWords: [],
    turn: {
      setterId: 'host', secret: null, stage: 1,
      guesses: { guest: { answers: ['水果'] } },
      result: { secret: null, correct: [], setterPoints: 1,
        guesserPoints: 0, ended: false }
    }
  };
  const context = {
    document: { querySelector: () => app, activeElement: null },
    localStorage: { getItem: () => session },
    location: { origin: 'http://localhost:3000', search: '' },
    history: { replaceState() {} },
    URLSearchParams, setInterval() {},
    EventSource: class { addEventListener() {} close() {} },
    fetch: async () => ({ ok: true, json: async () => state })
  };
  vm.runInNewContext(fs.readFileSync(new URL('./app.js', import.meta.url), 'utf8'), context);
  await new Promise(resolve => setImmediate(resolve));
  assert.match(app.innerHTML, /隐藏词仍保密/);
  assert.match(app.innerHTML, /即将进入下一阶段/);
});

test('出题人的提示与猜词页面持续显示字数和此前猜词', async () => {
  const app = {
    innerHTML: '',
    querySelectorAll() { return []; },
    querySelector() { return null; },
    addEventListener() {}
  };
  let stateListener;
  const state = {
    code: '123456', you: 'host', hostId: 'host', phase: 'hint',
    round: 1, turnNumber: 1, totalTurns: 2, deadline: null,
    players: [
      { id: 'host', name: '甲', score: 1, pieces: 1 },
      { id: 'guest', name: '乙', score: 0, pieces: 1 }
    ],
    yourWords: ['苹果'], usedWords: ['苹果'],
    turn: {
      setterId: 'host', secret: '苹果', secretLength: 2,
      stage: 2, stageHintCount: 0, hints: [], guesses: {},
      guessHistory: [{ stage: 1, playerId: 'guest', answers: ['水果'] }]
    }
  };
  const context = {
    document: { querySelector: () => app, activeElement: null },
    localStorage: { getItem: () => JSON.stringify({ code: '123456', token: 'host-token' }) },
    location: { origin: 'http://localhost:3000', search: '' },
    history: { replaceState() {} },
    URLSearchParams, setInterval() {},
    EventSource: class {
      addEventListener(name, callback) { if (name === 'state') stateListener = callback; }
      close() {}
    },
    fetch: async () => ({ ok: true, json: async () => state })
  };
  vm.runInNewContext(fs.readFileSync(new URL('./app.js', import.meta.url), 'utf8'), context);
  await new Promise(resolve => setImmediate(resolve));
  assert.match(app.innerHTML, /隐藏词长度：2 字/);
  assert.match(app.innerHTML, /本轮猜过的词/);
  assert.match(app.innerHTML, /水果/);
  state.phase = 'guess';
  state.turn.readyCount = 0;
  state.turn.guesserCount = 1;
  stateListener({ data: JSON.stringify(state) });
  assert.match(app.innerHTML, /隐藏词长度：2 字/);
  assert.match(app.innerHTML, /本轮猜过的词/);
  assert.match(app.innerHTML, /水果/);
});
