import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'cangci-test-'));
process.env.DATA_FILE = path.join(temporary, 'rooms.json');
process.env.LLM_API_URL = 'https://model.example/v1/chat/completions';
process.env.LLM_MODEL = 'example-model';
process.env.LLM_API_KEY = 'test-key';
const nativeFetch = globalThis.fetch;
const modelCalls = [];
let failModel = false;
let failSuggestion = false;
const calibratedScores = new Map([
  ['作文/写作', 98], ['苹果/平安', 97], ['作文/考试', 96],
  ['苹果/水果', 94], ['母亲/家人', 94], ['篮球/足球', 91]
]);
globalThis.fetch = async (url, options) => {
  if (url !== process.env.LLM_API_URL) return nativeFetch(url, options);
  if (failModel) throw new Error('offline');
  const body = JSON.parse(options.body);
  const input = JSON.parse(body.messages[1].content);
  if (failSuggestion && input.task === 'suggest') throw new Error('offline');
  modelCalls.push({ body, input });
  const key = input.answer + '/' + input.clue;
  const value = input.task === 'suggest' ?
    { word: ['线索词', '提示词', '猜测词', '推理词'].find(word =>
      word !== input.answer && !input.shown.includes(word)),
    score: 92, reason: '与答案直接相关的提示' } :
    { score: input.answer === input.clue ? 100 : calibratedScores.get(key) || 62,
      reason: 'GPT 按判分 SKILL 给出的词语关系依据' };
  return { ok: true, json: async () => ({ choices: [
    { message: { content: JSON.stringify(value) } }
  ] }) };
};
const { createGameServer } = await import('./server.js');
const server = createGameServer();
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = 'http://127.0.0.1:' + server.address().port;

async function post(endpoint, body, expected = 200) {
  const response = await fetch(base + '/api/' + endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const result = await response.json();
  assert.equal(response.status, expected, JSON.stringify(result));
  return result;
}

async function state(session) {
  const response = await fetch(base + '/api/state?code=' + session.code +
    '&token=' + session.token);
  assert.equal(response.status, 200);
  return response.json();
}

async function act(session, action, fields = {}, expected = 200) {
  return post('action', { ...session, action, ...fields }, expected);
}

test('自由中文提示、隐藏信息、双答案消费与两轮结算', async () => {
  const host = await post('create', { name: '甲' });
  const guest = await post('join', { code: host.code, name: '乙' });
  await act(host, 'start');

  let usedExtra = false;
  for (let turn = 0; turn < 4; turn++) {
    const hostView = await state(host);
    const guestView = await state(guest);
    const setterSession = hostView.turn.setterId === hostView.you ? host : guest;
    const guesserSession = setterSession === host ? guest : host;
    const setterView = setterSession === host ? hostView : guestView;
    const word = setterView.yourWords.find(item => !setterView.usedWords.includes(item));
    assert.equal((await state(guesserSession)).turn.secret, null);
    await act(setterSession, 'chooseWord', { word });
    assert.equal((await state(guesserSession)).turn.secret, null);

    await act(setterSession, 'hint', { word: '量子纠缠' });
    let current = await state(setterSession);
    assert(current.turn.hints.length >= 1);
    assert(Number.isFinite(current.turn.hints[0].score));
    if (current.phase === 'hint') {
      await act(setterSession, 'finishHints');
    }

    const answers = !usedExtra ? ['另外一个词', word] : [word];
    if (!usedExtra) usedExtra = true;
    await act(guesserSession, 'guesses', { answers });
    const result = await state(guesserSession);
    assert.equal(result.phase, 'result');
    assert.equal(result.turn.result.secret, word);
    assert.equal(result.turn.result.correct.length, 1);
    if (answers.length === 2) {
      const guesser = result.players.find(item => item.id === result.you);
      assert.equal(guesser.pieces, 0);
    }
    await act(host, 'continue');
  }

  const final = await state(host);
  assert.equal(final.phase, 'finished');
  assert.deepEqual(final.players.map(item => item.score), [3, 3]);
  assert.equal(final.history.length, 4);
  const page = await fetch(base);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /藏词大作战/);
});

test('开局自动发给八人信封，答案互不重复', async () => {
  const sessions = [await post('create', { name: '房主' })];
  for (let i = 1; i < 8; i++) {
    sessions.push(await post('join', { code: sessions[0].code, name: '玩家' + i }));
  }
  await act(sessions[0], 'start');
  const words = [];
  for (const session of sessions) {
    const view = await state(session);
    assert.equal(view.phase, 'select');
    assert.equal(view.yourWords.length, 5);
    words.push(...view.yourWords);
  }
  assert.equal(words.length, 40);
  assert.equal(new Set(words).size, 40);
});

test('旧版停在选信封阶段的房间在重启后自动分发信封', async () => {
  const savedPath = path.join(temporary, 'legacy-rooms.json');
  const legacyRoom = {
    code: '111111', hostId: 'old-host', phase: 'envelope', round: 1,
    turnIndex: 0, order: ['old-host', 'old-guest'], turn: null,
    history: [], deadline: null,
    envelopes: [
      ['苹果', '水果', '香蕉', '橘子', '葡萄'],
      ['母亲', '家人', '亲属', '朋友', '邻居']
    ],
    players: [
      { id: 'old-host', token: 'host-token', name: '旧房主', score: 0,
        pieces: 1, envelope: null, usedWords: [] },
      { id: 'old-guest', token: 'guest-token', name: '旧玩家', score: 0,
        pieces: 1, envelope: null, usedWords: [] }
    ]
  };
  const singlePlayerRoom = {
    ...legacyRoom, code: '222222', hostId: 'old-host',
    players: [legacyRoom.players[0]], order: ['old-host']
  };
  fs.writeFileSync(savedPath, JSON.stringify([legacyRoom, singlePlayerRoom]));
  const originalDataPath = process.env.DATA_FILE;
  process.env.DATA_FILE = savedPath;
  try {
    const { createGameServer: createLegacyServer } = await import('./server.js?legacy-room');
    const legacyServer = createLegacyServer();
    await new Promise(resolve => legacyServer.listen(0, '127.0.0.1', resolve));
    try {
      const legacyBase = 'http://127.0.0.1:' + legacyServer.address().port;
      for (const token of ['host-token', 'guest-token']) {
        const response = await fetch(legacyBase + '/api/state?code=111111&token=' + token);
        assert.equal(response.status, 200);
        const view = await response.json();
        assert.equal(view.phase, 'select');
        assert.equal(view.yourWords.length, 5);
      }
      const singleResponse = await fetch(legacyBase +
        '/api/state?code=222222&token=host-token');
      assert.equal(singleResponse.status, 200);
      const singleView = await singleResponse.json();
      assert.equal(singleView.phase, 'lobby');
      assert.equal(singleView.yourWords.length, 0);
    } finally {
      await new Promise(resolve => legacyServer.close(resolve));
    }
  } finally {
    process.env.DATA_FILE = originalDataPath;
  }
});

test('连续三阶段无人猜中时，出题人累计获得六分', async () => {
  const host = await post('create', { name: '丙' });
  const guest = await post('join', { code: host.code, name: '丁' });
  await act(host, 'start');
  const first = await state(host);
  const setter = first.turn.setterId === first.you ? host : guest;
  const guesser = setter === host ? guest : host;
  const setterView = await state(setter);
  const word = setterView.yourWords[0];
  await act(setter, 'chooseWord', { word });

  for (let stage = 1; stage <= 3; stage++) {
    await act(setter, 'finishHints');
    const guessView = await state(guesser);
    assert.equal(guessView.phase, 'guess');
    assert.equal(guessView.turn.stage, stage);
    assert.equal(guessView.turn.secret, null);
    await act(guesser, 'guesses', { answers: ['绝对不会猜中'] });
    const result = await state(setter);
    const guesserResult = await state(guesser);
    assert.equal(result.phase, 'result');
    assert.equal(result.turn.result.setterPoints, stage);
    assert.equal(result.turn.result.ended, stage === 3);
    assert.equal(guesserResult.turn.secret, stage === 3 ? word : null);
    assert.equal(guesserResult.turn.result.secret, stage === 3 ? word : null);
    for (const item of guesserResult.history) {
      assert.equal(item.secret, stage === 3 ? word : null);
    }
    assert.equal(result.players.find(player => player.id === result.you).score,
      stage * (stage + 1) / 2);
    await act(host, 'continue');
    if (stage < 3) {
      const nextStage = await state(guesser);
      assert.equal(nextStage.phase, 'hint');
      assert.equal(nextStage.turn.secret, null);
      assert(nextStage.history.every(item => item.secret === null));
    }
  }
  const afterThree = await state(host);
  assert.equal(afterThree.phase, 'select');
  assert.equal(afterThree.history.length, 3);
});

test('所有玩家看见字数，出题人持续看到猜词且不能用作后续提示', async () => {
  const sessions = [await post('create', { name: '字数房主' })];
  sessions.push(await post('join', { code: sessions[0].code, name: '猜词甲' }));
  sessions.push(await post('join', { code: sessions[0].code, name: '猜词乙' }));
  await act(sessions[0], 'start');
  const views = await Promise.all(sessions.map(state));
  const setterIndex = views.findIndex(view => view.turn.setterId === view.you);
  const setter = sessions[setterIndex];
  const guessers = sessions.filter((_, index) => index !== setterIndex);
  const secret = (await state(setter)).yourWords[0];
  await act(setter, 'chooseWord', { word: secret });
  for (const guesser of guessers) {
    const view = await state(guesser);
    assert.equal(view.turn.secret, null);
    assert.equal(view.turn.secretLength, [...secret].length);
  }
  await act(setter, 'finishHints');
  await act(guessers[0], 'guesses', { answers: ['猜测词'] });
  const setterView = await state(setter);
  assert.deepEqual(setterView.turn.guessHistory.map(item => item.answers), [['猜测词']]);
  assert.deepEqual((await state(guessers[1])).turn.guessHistory, []);
  await act(guessers[1], 'guesses', { answers: ['另一个词'] });
  await act(sessions[0], 'continue');
  const nextStage = await state(setter);
  assert.equal(nextStage.phase, 'hint');
  assert.deepEqual(nextStage.turn.guessHistory.map(item => item.answers),
    [['猜测词'], ['另一个词']]);
  const rejected = await act(setter, 'hint', { word: '猜测词' }, 400);
  assert.match(rejected.error, /猜过/);
  await act(setter, 'hint', { word: '新的线索' });
});

test('单人试词展示候选答案，并为自由词条计算与游戏相同的分数', async () => {
  const page = await fetch(base + '/lab');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /单人试词/);
  const wordsResponse = await fetch(base + '/api/lab/words');
  const words = await wordsResponse.json();
  assert.equal(wordsResponse.status, 200);
  assert(words.total >= 3000 && words.total <= 4000);
  assert.equal(words.words.length, 60);
  assert.equal(new Set(words.words).size, 60);
  assert(words.words.every(word => [...word].length >= 2 && [...word].length <= 3));
  const pool = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)),
    'answerbank.json'), 'utf8'));
  for (const familiar of ['家人', '面条', '公司', '情侣', '礼节', '匕首', '蔷薇']) {
    assert(pool.words.includes(familiar), `${familiar} 应进入常见词答案池`);
  }
  for (const nicheName of ['石首市', '随州市', '石首', '百度',
    '无法', '又称', '心想', '有点', '酰胺', '泥灰岩', '单果']) {
    assert(!pool.words.includes(nicheName), `${nicheName} 不适合随机信封`);
  }
  const matched = await post('lab/score', { answer: '量子纠缠', clue: '粒子物理' });
  assert(Number.isFinite(matched.score));
  assert(matched.score >= 0 && matched.score <= 100);
  assert.match(matched.reason, /SKILL/);
  const again = await post('lab/score', { answer: '量子纠缠', clue: '粒子物理' });
  assert.equal(matched.score, again.score);
  assert.equal((await post('lab/score', { answer: '苹果', clue: '苹果' })).score, 100);
  await post('lab/score', { answer: 'abc', clue: '苹果' }, 400);
});

test('游戏和试词页只使用配置的大模型判分，并采用六组 SKILL 校准锚点', async () => {
  for (const [pair, expected] of calibratedScores) {
    const [answer, clue] = pair.split('/');
    assert.equal((await post('lab/score', { answer, clue })).score, expected);
  }
  assert(modelCalls.some(item => item.input.task === 'suggest'),
    '阶段结束的系统补词也应交给模型');
  assert(modelCalls.every(item => item.body.messages[0].content.includes('作文／写作')));
});

test('大模型接口不可用时明确报错，不退回旧算法', async () => {
  failModel = true;
  try {
    const failed = await post('lab/score', { answer: '独特词', clue: '另一词' }, 503);
    assert.match(failed.error, /模型接口/);
  } finally {
    failModel = false;
  }
});

test('模型未配置或不可用时不能开局，恢复后可以重试', async () => {
  const host = await post('create', { name: '模型检查房主' });
  await post('join', { code: host.code, name: '模型检查玩家' });
  const apiUrl = process.env.LLM_API_URL;
  process.env.LLM_API_URL = '';
  try {
    assert.match((await act(host, 'start', {}, 503)).error, /配置/);
    assert.equal((await state(host)).phase, 'lobby');
  } finally {
    process.env.LLM_API_URL = apiUrl;
  }
  failModel = true;
  try {
    assert.match((await act(host, 'start', {}, 503)).error, /模型接口/);
    assert.equal((await state(host)).phase, 'lobby');
  } finally {
    failModel = false;
  }
  await act(host, 'start');
  assert.equal((await state(host)).phase, 'select');
});

test('开局后模型暂时失联时提示词不计入回合，恢复后可重新提交', async () => {
  const host = await post('create', { name: '重试房主' });
  const guest = await post('join', { code: host.code, name: '重试玩家' });
  await act(host, 'start');
  const current = await state(host);
  const setter = current.turn.setterId === current.you ? host : guest;
  await act(setter, 'chooseWord', { word: (await state(setter)).yourWords[0] });
  failModel = true;
  try {
    assert.match((await act(setter, 'hint', { word: '故障词' }, 503)).error, /模型接口/);
    assert.equal((await state(setter)).turn.hints.length, 0);
  } finally {
    failModel = false;
  }
  await act(setter, 'hint', { word: '故障词' });
  assert.equal((await state(setter)).turn.hints[0].word, '故障词');
});

test('第十个提示的自动补词失败时可直接重试提交', async () => {
  const host = await post('create', { name: '补词房主' });
  const guest = await post('join', { code: host.code, name: '补词玩家' });
  await act(host, 'start');
  const current = await state(host);
  const setter = current.turn.setterId === current.you ? host : guest;
  const word = (await state(setter)).yourWords[0];
  await act(setter, 'chooseWord', { word });
  for (let i = 1; i < 10; i++) {
    await act(setter, 'hint', { word: `提示${'一二三四五六七八九'[i - 1]}` });
  }
  failSuggestion = true;
  try {
    assert.match((await act(setter, 'hint', { word: '提示十' }, 503)).error, /模型接口/);
    assert.equal((await state(setter)).turn.stageHintCount, 9);
  } finally {
    failSuggestion = false;
  }
  await act(setter, 'hint', { word: '提示十' });
  assert.equal((await state(setter)).phase, 'guess');
});

test('大厅退出会释放席位，房主退出后自动转交房主', async () => {
  const host = await post('create', { name: '退出房主' });
  const guest = await post('join', { code: host.code, name: '接任玩家' });
  const third = await post('join', { code: host.code, name: '其他玩家' });
  await act(host, 'leave');
  const guestView = await state(guest);
  assert.equal(guestView.players.length, 2);
  assert.equal(guestView.hostId, guestView.you);
  await act(guest, 'start');
  assert.equal((await state(third)).phase, 'select');
  const formerHost = await fetch(base + '/api/state?code=' + host.code + '&token=' + host.token);
  assert.equal(formerHost.status, 400);
});

test('出题人退出后跳到下一位，猜词者退出后可立即结算', async () => {
  const sessions = [await post('create', { name: '离场甲' })];
  sessions.push(await post('join', { code: sessions[0].code, name: '离场乙' }));
  sessions.push(await post('join', { code: sessions[0].code, name: '离场丙' }));
  await act(sessions[0], 'start');
  const views = await Promise.all(sessions.map(state));
  const setterIndex = views.findIndex(view => view.turn.setterId === view.you);
  await act(sessions[setterIndex], 'leave');
  const remaining = sessions.filter((_, index) => index !== setterIndex);
  let current = await state(remaining[0]);
  assert.equal(current.players.length, 2);
  assert.equal(current.phase, 'select');
  const nextSetter = (await Promise.all(remaining.map(state)))
    .findIndex(view => view.turn.setterId === view.you);
  const setter = remaining[nextSetter];
  const guesser = remaining[1 - nextSetter];
  await act(setter, 'chooseWord', { word: (await state(setter)).yourWords[0] });
  await act(setter, 'finishHints');
  await act(guesser, 'leave');
  current = await state(setter);
  assert.equal(current.phase, 'finished');
  assert.equal(current.players.length, 1);
});

test('猜词者离场后剩余答案交齐会立即结算', async () => {
  const sessions = [await post('create', { name: '猜词甲' })];
  sessions.push(await post('join', { code: sessions[0].code, name: '猜词乙' }));
  sessions.push(await post('join', { code: sessions[0].code, name: '猜词丙' }));
  await act(sessions[0], 'start');
  const views = await Promise.all(sessions.map(state));
  const setterIndex = views.findIndex(view => view.turn.setterId === view.you);
  const setter = sessions[setterIndex];
  const guessers = sessions.filter((_, index) => index !== setterIndex);
  await act(setter, 'chooseWord', { word: (await state(setter)).yourWords[0] });
  await act(setter, 'finishHints');
  await act(guessers[0], 'guesses', { answers: ['错误答案'] });
  await act(guessers[1], 'leave');
  const current = await state(setter);
  assert.equal(current.phase, 'result');
  assert.equal(current.players.length, 2);
  assert.equal(current.turn.readyCount, 1);
});

test('模型补词故障且提示计时结束时仍可退出房间', async () => {
  const host = await post('create', { name: '超时房主' });
  const guest = await post('join', { code: host.code, name: '超时玩家' });
  await act(host, 'start');
  const current = await state(host);
  const setter = current.turn.setterId === current.you ? host : guest;
  const leaving = setter === host ? guest : host;
  await act(setter, 'chooseWord', { word: (await state(setter)).yourWords[0] });
  const now = Date.now;
  failSuggestion = true;
  Date.now = () => now() + 16 * 60_000;
  try {
    await act(leaving, 'leave');
  } finally {
    Date.now = now;
    failSuggestion = false;
  }
  assert.equal((await state(setter)).phase, 'finished');
});

after(async () => {
  await new Promise(resolve => server.close(resolve));
  globalThis.fetch = nativeFetch;
  fs.rmSync(temporary, { recursive: true, force: true });
});
