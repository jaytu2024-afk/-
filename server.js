import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { checkScoringReady, scoreWords, suggestHint } from './llm-scoring.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const dataPath = process.env.DATA_FILE || path.join(root, 'data', 'rooms.json');
const bankPath = path.join(root, 'answerbank.json');
const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '0.0.0.0';
const HINT_MS = 15 * 60_000;
const GUESS_MS = 5 * 60_000;
const RESULT_MS = 7_000;
const MAX_PLAYERS = 8;
const rooms = new Map();
const listeners = new Map();
const timers = new Map();
const mutations = new Map();
let bank;

function loadBank() {
  const parsed = JSON.parse(fs.readFileSync(bankPath, 'utf8'));
  if (!Array.isArray(parsed.words) || parsed.words.length < 3000 ||
      new Set(parsed.words).size !== parsed.words.length ||
      parsed.words.some(word => !validWord(word) || [...word].length < 2 ||
        [...word].length > 3)) {
    throw new Error('answerbank.json 需要至少 3000 个不重复的 2–3 字中文名词');
  }
  return parsed;
}

function randomCode() {
  let code;
  do code = crypto.randomInt(100000, 1000000).toString();
  while (rooms.has(code));
  return code;
}

function shuffle(values) {
  const result = values.slice();
  for (let i = result.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function normalizeWord(value) {
  return String(value || '').normalize('NFKC').trim().replace(/\s+/g, '');
}

function validWord(word) {
  return /^[\p{Script=Han}]{1,8}$/u.test(word);
}

async function similarity(secret, hint) {
  return (await scoreWords(secret, hint)).score;
}

async function closestWord(secret, shown) {
  return suggestHint(secret, shown);
}

function saveRooms() {
  fs.mkdirSync(path.dirname(dataPath), { recursive: true });
  const temporary = dataPath + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify([...rooms.values()]));
  fs.renameSync(temporary, dataPath);
}

function loadRooms() {
  if (!fs.existsSync(dataPath)) return;
  try {
    const saved = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
    for (const room of saved) {
      rooms.set(room.code, room);
      if (room.phase === 'envelope') {
        if (room.players.length < 2) {
          room.phase = 'lobby';
          room.envelopes = [];
          room.order = [];
          for (const player of room.players) player.envelope = null;
          publish(room);
        } else {
          dealEnvelopes(room);
          startTurn(room);
        }
      }
    }
  } catch (error) {
    throw new Error('无法读取已保存的房间：' + error.message);
  }
}

function playerFor(room, token) {
  return room.players.find(player => player.token === token);
}

function view(room, player) {
  const turn = room.turn;
  const showingResult = room.phase === 'result';
  const reveal = showingResult && turn?.result?.ended;
  const hideCurrentSecret = turn && !turn.result?.ended;
  return {
    code: room.code,
    hostId: room.hostId,
    you: player.id,
    phase: room.phase,
    round: room.round,
    turnNumber: room.turnIndex + 1,
    totalTurns: room.players.length,
    deadline: room.deadline,
    players: room.players.map(item => ({
      id: item.id,
      name: item.name,
      score: item.score,
      pieces: item.pieces,
      online: Date.now() - (item.lastSeen || 0) < 25_000
    })),
    yourWords: player.envelope === null ? [] : room.envelopes[player.envelope],
    usedWords: player.usedWords,
    wordPoolSize: bank.words.length,
    turn: turn ? {
      setterId: turn.setterId,
      stage: turn.stage,
      secret: player.id === turn.setterId || reveal ? turn.secret : null,
      secretLength: turn.secret ? [...turn.secret].length : null,
      hints: turn.hints,
      stageHintCount: turn.stageHintCount,
      guessHistory: player.id === turn.setterId ? (turn.guessHistory || []) : [],
      guesses: showingResult ? turn.guesses : (turn.guesses[player.id] ?
        { [player.id]: turn.guesses[player.id] } : {}),
      result: showingResult ? { ...turn.result,
        secret: reveal ? turn.result.secret : null } : null,
      readyCount: Object.keys(turn.guesses).length,
      guesserCount: room.players.length - 1
    } : null,
    history: room.history.slice(-8).map(item =>
      hideCurrentSecret && item.round === room.round &&
      item.setterId === turn.setterId ? { ...item, secret: null } : item)
  };
}

function sendState(room) {
  const connections = listeners.get(room.code) || new Set();
  for (const connection of connections) {
    try {
      connection.response.write('event: state\ndata: ' +
        JSON.stringify(view(room, connection.player)) + '\n\n');
    } catch {
      connections.delete(connection);
    }
  }
}

function schedule(room) {
  clearTimeout(timers.get(room.code));
  if (!room.deadline) return;
  const wait = Math.max(0, room.deadline - Date.now());
  timers.set(room.code, setTimeout(() => {
    enqueue(room, () => expireIfNeeded(room)).catch(error => {
      console.error('房间计时处理失败', room.code, error.message);
      if (room.phase === 'hint' && room.deadline && Date.now() >= room.deadline) {
        room.deadline = Date.now() + 30_000;
        publish(room);
      }
    });
  }, wait + 10).unref());
}

async function expireIfNeeded(room) {
  if (!room.deadline || Date.now() < room.deadline) return;
  if (room.phase === 'hint') await endHints(room);
  else if (room.phase === 'guess') resolveGuesses(room);
  else if (room.phase === 'result') nextStep(room);
}

async function enqueue(room, operation) {
  const previous = mutations.get(room.code) || Promise.resolve();
  const current = previous.catch(() => {}).then(operation);
  mutations.set(room.code, current);
  try {
    return await current;
  } finally {
    if (mutations.get(room.code) === current) mutations.delete(room.code);
  }
}

function publish(room) {
  saveRooms();
  sendState(room);
  schedule(room);
}

function wordTiers() {
  const first = Math.floor(bank.words.length * 0.5);
  const second = Math.floor(bank.words.length * 0.85);
  return [bank.words.slice(0, first), bank.words.slice(first, second),
    bank.words.slice(second)];
}

function createEnvelopeSet(count) {
  const tiers = wordTiers().map(shuffle);
  return Array.from({ length: count }, () => shuffle([
    tiers[0].pop(), tiers[0].pop(), tiers[1].pop(), tiers[1].pop(), tiers[2].pop()
  ]));
}

function dealEnvelopes(room) {
  const available = shuffle(room.envelopes.map((_, index) => index)
    .filter(index => !room.players.some(player => player.envelope === index)));
  for (const player of room.players) {
    if (player.envelope === null) player.envelope = available.pop();
  }
}

function startTurn(room) {
  if (room.turnIndex >= room.order.length) {
    if (room.round === 2) {
      room.phase = 'finished';
      room.turn = null;
      room.deadline = null;
      publish(room);
      return;
    }
    room.round = 2;
    room.order = shuffle(room.players.map(player => player.id));
    room.turnIndex = 0;
  }
  room.phase = 'select';
  room.turn = {
    setterId: room.order[room.turnIndex],
    secret: null,
    stage: 1,
    hints: [],
    stageHintCount: 0,
    guesses: {},
    guessHistory: [],
    result: null
  };
  room.deadline = null;
  publish(room);
}

async function endHints(room, pendingHint = null) {
  if (room.phase !== 'hint') return;
  const turn = room.turn;
  const shown = new Set(turn.hints.map(item => item.word));
  if (pendingHint) shown.add(pendingHint.word);
  const stageHints = turn.hints.filter(item => item.stage === turn.stage);
  if (pendingHint) stageHints.push(pendingHint);
  let automaticHint = null;
  if (!stageHints.some(item => item.score >= 95)) {
    const { word, score } = await closestWord(turn.secret, shown);
    automaticHint = { word, score, stage: turn.stage, automatic: true };
  }
  if (pendingHint) {
    turn.hints.push(pendingHint);
    turn.stageHintCount++;
  }
  if (automaticHint) turn.hints.push(automaticHint);
  room.phase = 'guess';
  room.deadline = Date.now() + GUESS_MS;
  publish(room);
}

function resolveGuesses(room) {
  if (room.phase !== 'guess') return;
  const turn = room.turn;
  const correct = [];
  for (const [id, submission] of Object.entries(turn.guesses)) {
    if (submission.answers.includes(turn.secret)) correct.push(id);
  }
  const multiplier = room.round;
  if (correct.length) {
    for (const id of correct) {
      room.players.find(player => player.id === id).score += multiplier;
    }
  } else {
    room.players.find(player => player.id === turn.setterId).score +=
      turn.stage * multiplier;
  }
  turn.result = {
    secret: turn.secret,
    correct,
    setterPoints: correct.length ? 0 : turn.stage * multiplier,
    guesserPoints: correct.length ? multiplier : 0,
    ended: correct.length > 0 || turn.stage === 3
  };
  room.history.push({
    round: room.round,
    setterId: turn.setterId,
    secret: turn.secret,
    stage: turn.stage,
    ...turn.result
  });
  room.phase = 'result';
  room.deadline = Date.now() + RESULT_MS;
  publish(room);
}

function nextStep(room) {
  if (room.phase !== 'result') return;
  if (room.turn.result.ended) {
    room.turnIndex++;
    startTurn(room);
    return;
  }
  room.turn.stage++;
  room.turn.stageHintCount = 0;
  room.turn.guesses = {};
  room.turn.result = null;
  room.phase = 'hint';
  room.deadline = Date.now() + HINT_MS;
  publish(room);
}

function requireHost(room, player) {
  if (room.hostId !== player.id) throw new Error('只有房主可以操作');
}

async function act(room, player, body) {
  const turn = room.turn;
  switch (body.action) {
    case 'leave': {
      room.players = room.players.filter(item => item.id !== player.id);
      for (const connection of listeners.get(room.code) || []) {
        if (connection.player.id === player.id) {
          connection.response.end();
          listeners.get(room.code).delete(connection);
        }
      }
      if (!room.players.length) {
        clearTimeout(timers.get(room.code));
        timers.delete(room.code);
        rooms.delete(room.code);
        saveRooms();
        return;
      }
      if (room.hostId === player.id) room.hostId = room.players[0].id;
      if (room.phase === 'lobby' || room.phase === 'finished') {
        publish(room);
        return;
      }
      const oldIndex = room.order.indexOf(player.id);
      room.order = room.order.filter(id => id !== player.id);
      if (oldIndex >= 0 && oldIndex < room.turnIndex) room.turnIndex--;
      if (room.players.length < 2) {
        room.phase = 'finished';
        room.turn = null;
        room.deadline = null;
        publish(room);
        return;
      }
      if (turn?.setterId === player.id) {
        startTurn(room);
        return;
      }
      if (turn) delete turn.guesses[player.id];
      if (room.phase === 'guess' &&
          Object.keys(turn.guesses).length === room.players.length - 1) {
        resolveGuesses(room);
        return;
      }
      publish(room);
      return;
    }
    case 'setPieces': {
      requireHost(room, player);
      if (room.phase !== 'lobby') throw new Error('游戏已经开始');
      const target = room.players.find(item => item.id === body.playerId);
      const count = Number(body.count);
      if (!target || !Number.isInteger(count) || count < 0 || count > 20) {
        throw new Error('皮斯数量需要在 0 到 20 之间');
      }
      target.pieces = count;
      break;
    }
    case 'removePlayer': {
      requireHost(room, player);
      if (room.phase !== 'lobby') {
        throw new Error('游戏已经进入出题阶段');
      }
      const targetIndex = room.players.findIndex(item => item.id === body.playerId);
      if (targetIndex < 0 || room.players[targetIndex].id === room.hostId) {
        throw new Error('无法移除这位玩家');
      }
      room.players.splice(targetIndex, 1);
      for (const connection of listeners.get(room.code) || []) {
        if (connection.player.id === body.playerId) {
          connection.response.end();
          listeners.get(room.code).delete(connection);
        }
      }
      room.order = room.order.filter(id => id !== body.playerId);
      break;
    }
    case 'start': {
      requireHost(room, player);
      if (room.phase !== 'lobby' || room.players.length < 2) {
        throw new Error('至少需要两位玩家');
      }
      await checkScoringReady();
      room.envelopes = createEnvelopeSet(room.players.length);
      for (const member of room.players) member.envelope = null;
      dealEnvelopes(room);
      room.round = 1;
      room.order = shuffle(room.players.map(item => item.id));
      room.turnIndex = 0;
      room.history = [];
      startTurn(room);
      return;
    }
    case 'chooseWord': {
      const word = normalizeWord(body.word);
      if (room.phase !== 'select' || turn.setterId !== player.id ||
          !room.envelopes[player.envelope].includes(word) ||
          player.usedWords.includes(word)) {
        throw new Error('请选择自己信封中尚未使用的词');
      }
      turn.secret = word;
      player.usedWords.push(word);
      room.phase = 'hint';
      room.deadline = Date.now() + HINT_MS;
      break;
    }
    case 'hint': {
      const word = normalizeWord(body.word);
      if (room.phase !== 'hint' || turn.setterId !== player.id) {
        throw new Error('现在不是你的提示回合');
      }
      if (!validWord(word) ||
          word === turn.secret || turn.hints.some(item => item.word === word)) {
        throw new Error('请输入尚未出现的中文词语，不能提交答案本身');
      }
      if ((turn.guessHistory || []).some(item => item.answers.includes(word)) ||
          Object.values(turn.guesses).some(item => item.answers.includes(word))) {
        throw new Error('本轮其他玩家猜过的词不能作为后续提示');
      }
      const score = await similarity(turn.secret, word);
      const hint = { word, score, stage: turn.stage, automatic: false };
      if (score >= 95 || turn.stageHintCount === 9) {
        await endHints(room, hint);
        return;
      }
      turn.hints.push(hint);
      turn.stageHintCount++;
      break;
    }
    case 'finishHints': {
      if (room.phase !== 'hint' || turn.setterId !== player.id) {
        throw new Error('现在不是你的提示回合');
      }
      await endHints(room);
      return;
    }
    case 'guesses': {
      if (room.phase !== 'guess' || turn.setterId === player.id ||
          turn.guesses[player.id]) {
        throw new Error('现在不能提交猜测');
      }
      const answers = Array.isArray(body.answers) ?
        body.answers.map(normalizeWord) : [];
      if (answers.length < 1 || answers.length > 2 ||
          answers.some(answer => !validWord(answer)) ||
          new Set(answers).size !== answers.length ||
          answers.some(answer => turn.hints.some(hint => hint.word === answer))) {
        throw new Error('提交 1 个或 2 个不同的中文词，不能使用已亮出的提示词');
      }
      if (answers.length === 2) {
        if (player.pieces < 1) throw new Error('没有可用的皮斯');
        player.pieces--;
      }
      turn.guesses[player.id] = { answers, spentPiece: answers.length === 2 };
      if (!turn.guessHistory) turn.guessHistory = [];
      turn.guessHistory.push({ stage: turn.stage, playerId: player.id, answers });
      if (Object.keys(turn.guesses).length === room.players.length - 1) {
        resolveGuesses(room);
        return;
      }
      break;
    }
    case 'continue': {
      requireHost(room, player);
      if (room.phase !== 'result') throw new Error('现在没有结算画面');
      nextStep(room);
      return;
    }
    case 'skipTurn': {
      requireHost(room, player);
      if (!['select', 'hint', 'guess'].includes(room.phase)) {
        throw new Error('现在没有可跳过的回合');
      }
      room.history.push({
        round: room.round, setterId: turn.setterId, secret: turn.secret,
        stage: turn.stage, correct: [], setterPoints: 0, guesserPoints: 0,
        ended: true, skipped: true
      });
      room.turnIndex++;
      startTurn(room);
      return;
    }
    default:
      throw new Error('未知操作');
  }
  publish(room);
}

function json(response, status, body) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  response.end(JSON.stringify(body));
}

async function readBody(request) {
  let body = '';
  for await (const part of request) {
    body += part;
    if (body.length > 16_384) throw new Error('请求太大');
  }
  try {
    return JSON.parse(body);
  } catch {
    throw new Error('请求格式无效');
  }
}

function sendFile(response, filename, type) {
  response.writeHead(200, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  fs.createReadStream(path.join(root, filename)).pipe(response);
}

export function createGameServer() {
  bank = loadBank();
  loadRooms();
  for (const room of rooms.values()) schedule(room);
  return http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://local');
      if (request.method === 'GET' && url.pathname === '/') {
        sendFile(response, 'index.html', 'text/html; charset=utf-8');
        return;
      }
      if (request.method === 'GET' && url.pathname === '/lab') {
        sendFile(response, 'lab.html', 'text/html; charset=utf-8');
        return;
      }
      if (request.method === 'GET' && url.pathname === '/lab.js') {
        sendFile(response, 'lab.js', 'text/javascript; charset=utf-8');
        return;
      }
      if (request.method === 'GET' && url.pathname === '/app.js') {
        sendFile(response, 'app.js', 'text/javascript; charset=utf-8');
        return;
      }
      if (request.method === 'GET' && url.pathname === '/style.css') {
        sendFile(response, 'style.css', 'text/css; charset=utf-8');
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/lab/words') {
        json(response, 200, { total: bank.words.length, words: wordTiers()
          .flatMap(tier => shuffle(tier).slice(0, 20)) });
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/lab/score') {
        const body = await readBody(request);
        const answer = normalizeWord(body.answer);
        const clue = normalizeWord(body.clue);
        if (!validWord(answer) || !validWord(clue)) {
          throw new Error('答案和提示词都需要是 1–8 个汉字');
        }
        json(response, 200, { answer, clue, ...await scoreWords(answer, clue) });
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/create') {
        const body = await readBody(request);
        const name = String(body.name || '').trim().slice(0, 20);
        if (!name) throw new Error('请输入昵称');
        const player = {
          id: crypto.randomUUID(), token: crypto.randomBytes(24).toString('hex'),
          name, score: 0, pieces: 1, envelope: null, usedWords: [],
          lastSeen: Date.now()
        };
        const room = {
          code: randomCode(), hostId: player.id, players: [player],
          phase: 'lobby', round: 0, turnIndex: 0, order: [],
          envelopes: [], turn: null, history: [], deadline: null
        };
        rooms.set(room.code, room);
        publish(room);
        json(response, 200, { code: room.code, token: player.token });
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/join') {
        const body = await readBody(request);
        const room = rooms.get(String(body.code || '').trim());
        const name = String(body.name || '').trim().slice(0, 20);
        if (!room) throw new Error('房间不存在');
        if (room.phase !== 'lobby') throw new Error('游戏已经开始');
        if (room.players.length >= MAX_PLAYERS) throw new Error('房间已满');
        if (!name) throw new Error('请输入昵称');
        if (room.players.some(item => item.name === name)) {
          throw new Error('这个昵称已被使用');
        }
        const player = {
          id: crypto.randomUUID(), token: crypto.randomBytes(24).toString('hex'),
          name, score: 0, pieces: 1, envelope: null, usedWords: [],
          lastSeen: Date.now()
        };
        room.players.push(player);
        publish(room);
        json(response, 200, { code: room.code, token: player.token });
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/state') {
        const room = rooms.get(url.searchParams.get('code'));
        const player = room && playerFor(room, url.searchParams.get('token'));
        if (!player) throw new Error('房间身份无效');
        player.lastSeen = Date.now();
        json(response, 200, view(room, player));
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/events') {
        const room = rooms.get(url.searchParams.get('code'));
        const player = room && playerFor(room, url.searchParams.get('token'));
        if (!player) throw new Error('房间身份无效');
        player.lastSeen = Date.now();
        response.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-store',
          Connection: 'keep-alive'
        });
        response.write('event: state\ndata: ' + JSON.stringify(view(room, player)) + '\n\n');
        const connection = { response, player };
        if (!listeners.has(room.code)) listeners.set(room.code, new Set());
        listeners.get(room.code).add(connection);
        sendState(room);
        const ping = setInterval(() => {
          player.lastSeen = Date.now();
          response.write(': ping\n\n');
        }, 15_000);
        request.on('close', () => {
          clearInterval(ping);
          listeners.get(room.code)?.delete(connection);
          sendState(room);
        });
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/action') {
        const body = await readBody(request);
        const room = rooms.get(body.code);
        const player = room && playerFor(room, body.token);
        if (!player) throw new Error('房间身份无效');
        player.lastSeen = Date.now();
        await enqueue(room, async () => {
          if (body.action !== 'leave') await expireIfNeeded(room);
          await act(room, player, body);
        });
        json(response, 200, { ok: true });
        return;
      }
      json(response, 404, { error: '页面不存在' });
    } catch (error) {
      json(response, error.status || 400, { error: error.message });
    }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = createGameServer();
  server.listen(port, host, () => {
    console.log('藏词大作战已启动');
    console.log('本机：http://localhost:' + port);
    for (const item of Object.values(os.networkInterfaces()).flat()) {
      if (item?.family === 'IPv4' && !item.internal) {
        console.log('同网玩家：http://' + item.address + ':' + port);
      }
    }
  });
}
