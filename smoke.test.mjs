import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'cangci-test-'));
process.env.DATA_FILE = path.join(temporary, 'rooms.json');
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
  await act(host, 'chooseEnvelope', { index: 0 });
  await act(guest, 'chooseEnvelope', { index: 1 });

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

test('八人信封的答案互不重复', async () => {
  const sessions = [await post('create', { name: '房主' })];
  for (let i = 1; i < 8; i++) {
    sessions.push(await post('join', { code: sessions[0].code, name: '玩家' + i }));
  }
  await act(sessions[0], 'start');
  for (let i = 0; i < 8; i++) {
    await act(sessions[i], 'chooseEnvelope', { index: i });
  }
  const words = [];
  for (const session of sessions) {
    words.push(...(await state(session)).yourWords);
  }
  assert.equal(words.length, 40);
  assert.equal(new Set(words).size, 40);
});

test('连续三阶段无人猜中时，出题人累计获得六分', async () => {
  const host = await post('create', { name: '丙' });
  const guest = await post('join', { code: host.code, name: '丁' });
  await act(host, 'start');
  await act(host, 'chooseEnvelope', { index: 0 });
  await act(guest, 'chooseEnvelope', { index: 1 });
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
    assert.equal(result.phase, 'result');
    assert.equal(result.turn.result.setterPoints, stage);
    assert.equal(result.turn.result.ended, stage === 3);
    assert.equal(result.players.find(player => player.id === result.you).score,
      stage * (stage + 1) / 2);
    await act(host, 'continue');
  }
  const afterThree = await state(host);
  assert.equal(afterThree.phase, 'select');
  assert.equal(afterThree.history.length, 3);
});

test('单人试词展示候选答案，并为自由词条计算与游戏相同的分数', async () => {
  const page = await fetch(base + '/lab');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /单人试词/);
  const wordsResponse = await fetch(base + '/api/lab/words');
  const words = await wordsResponse.json();
  assert.equal(wordsResponse.status, 200);
  assert(words.total >= 4000 && words.total <= 5000);
  assert.equal(words.words.length, 60);
  assert.equal(new Set(words.words).size, 60);
  assert(words.words.every(word => [...word].length >= 2 && [...word].length <= 3));
  const pool = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)),
    'answerbank.json'), 'utf8'));
  for (const familiar of ['家人', '面条', '公司']) {
    assert(pool.words.includes(familiar), `${familiar} 应进入常见词答案池`);
  }
  for (const nicheName of ['石首市', '随州市']) {
    assert(!pool.words.includes(nicheName), `${nicheName} 不适合随机信封`);
  }
  const matched = await post('lab/score', { answer: '量子纠缠', clue: '粒子物理' });
  assert(Number.isFinite(matched.score));
  assert(matched.score >= 0 && matched.score <= 100);
  const again = await post('lab/score', { answer: '量子纠缠', clue: '粒子物理' });
  assert.equal(matched.score, again.score);
  assert.equal((await post('lab/score', { answer: '苹果', clue: '苹果' })).score, 100);
  const cases = [
    ['苹果', '水果', 'hierarchy', 80],
    ['番茄', '西红柿', 'synonym', 90],
    ['高兴', '悲伤', 'opposite', 80],
    ['医生', '医院', 'scene', 75],
    ['老师', '学校', 'scene', 70],
    ['汽车', '轮胎', 'scene', 75]
  ];
  for (const [answer, clue, signal, minimum] of cases) {
    const result = await post('lab/score', { answer, clue });
    assert(result.score >= minimum, `${answer}/${clue}: ${result.score}`);
    assert(result.signals[signal] > 0, `${answer}/${clue} 缺少 ${signal}`);
  }
  const unrelated = await post('lab/score', { answer: '苹果', clue: '汽车' });
  assert(unrelated.score < 50);
  await post('lab/score', { answer: 'abc', clue: '苹果' }, 400);
});

test('强关联、同类、弱关联和无关词落入对应分档', async () => {
  const cases = [
    ['情侣', '分手', 95, 100],
    ['情侣', '约会', 95, 100],
    ['情侣', '夫妻', 85, 95],
    ['龙须面', '阳春面', 85, 95],
    ['匕首', '凶杀', 95, 100],
    ['污染', '净化', 95, 100],
    ['面包', '面条', 50, 85],
    ['猫', '狗', 85, 95],
    ['苹果', '刀子', 50, 85],
    ['医生', '药物', 85, 95],
    ['咖啡', '早晨', 50, 85],
    ['苹果', '汽车', 0, 50],
    ['匕首', '苹果', 0, 50]
  ];
  for (const [answer, clue, minimum, maximum] of cases) {
    const { score } = await post('lab/score', { answer, clue });
    assert(score >= minimum && score < maximum,
      `${answer}/${clue} 得 ${score}，期望 ${minimum}–${maximum}`);
  }
  const strong = await post('lab/score', { answer: '情侣', clue: '分手' });
  assert(strong.score < 99.9, '不同词的强关联仍应保留分数区分');
});

test('亲缘近义和成员关系高于泛泛的人际关系', async () => {
  const cases = [
    ['亲属', '家人', 95, 100],
    ['亲人', '家人', 95, 100],
    ['父亲', '家人', 85, 95],
    ['侄子', '家人', 85, 95],
    ['亲属', '家庭', 85, 95],
    ['亲属', '朋友', 50, 85],
    ['家人', '朋友', 50, 85],
    ['同学', '家人', 50, 85]
  ];
  for (const [answer, clue, minimum, maximum] of cases) {
    const { score } = await post('lab/score', { answer, clue });
    assert(score >= minimum && score < maximum,
      `${answer}/${clue} 得 ${score}，期望 ${minimum}–${maximum}`);
  }
});

test('可选远端关系服务提高分数，服务故障时退回本地分数', async () => {
  const remote = http.createServer(async (request, response) => {
    assert.equal(request.url, '/api/generate');
    let body = '';
    for await (const chunk of request) body += chunk;
    assert.equal(JSON.parse(body).model, 'test-model');
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ response: JSON.stringify({
      band: 'strong', confidence: 0.8
    }) }));
  });
  await new Promise(resolve => remote.listen(0, '127.0.0.1', resolve));
  process.env.REMOTE_OLLAMA_URL = 'http://127.0.0.1:' + remote.address().port;
  process.env.REMOTE_OLLAMA_MODEL = 'test-model';
  process.env.REMOTE_OLLAMA_TIMEOUT_MS = '1000';
  try {
    const promoted = await post('lab/score', { answer: '咖啡', clue: '清晨' });
    assert(promoted.score >= 95);
    assert(promoted.signals.remote >= 95);
    await new Promise(resolve => remote.close(resolve));
    const fallback = await post('lab/score', { answer: '茶杯', clue: '早晨' });
    assert(Number.isFinite(fallback.score));
    assert.equal(fallback.signals.remote, undefined);
  } finally {
    if (remote.listening) await new Promise(resolve => remote.close(resolve));
    delete process.env.REMOTE_OLLAMA_URL;
    delete process.env.REMOTE_OLLAMA_MODEL;
    delete process.env.REMOTE_OLLAMA_TIMEOUT_MS;
  }
});

after(async () => {
  await new Promise(resolve => server.close(resolve));
  fs.rmSync(temporary, { recursive: true, force: true });
});
