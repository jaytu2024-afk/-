import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { cosineSimilarity, displayScore, warmup } from './similarity.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const dataPath = process.env.DATA_FILE || path.join(root, 'data', 'rooms.json');
const bankPath = path.join(root, 'wordbank.json');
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
  if (!Array.isArray(parsed.groups) || parsed.groups.length < 8) {
    throw new Error('wordbank.json 至少需要 8 个词组');
  }
  const allWords = new Set();
  for (const group of parsed.groups) {
    if (typeof group.name !== 'string' || !Array.isArray(group.words) ||
        group.words.length < 5 || !Array.isArray(group.hints)) {
      throw new Error('wordbank.json 的词组格式无效');
    }
    if (group.associations) {
      if (Object.keys(group.associations).length !== group.words.length ||
          group.words.some(word => !Array.isArray(group.associations[word]) ||
            group.associations[word].length < 3)) {
        throw new Error('词库的答案关联词不完整：' + group.name);
      }
    }
    for (const word of group.words) {
      if (allWords.has(word)) throw new Error('词库里有重复的答案：' + word);
      allWords.add(word);
    }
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
  return displayScore(await cosineSimilarity(secret, hint));
}

async function closestWord(secret, shown) {
  const own = bank.groups.find(group => group.words.includes(secret));
  const candidates = [...new Set([
    own.name, ...own.hints, ...(own.associations?.[secret] || []),
    ...own.words.filter(word => word !== secret)
  ])].filter(word => !shown.has(word));
  const scored = [];
  for (const word of candidates) {
    scored.push({ word, score: await similarity(secret, word) });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored[0] || { word: own.name, score: await similarity(secret, own.name) };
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
    for (const room of saved) rooms.set(room.code, room);
  } catch (error) {
    throw new Error('无法读取已保存的房间：' + error.message);
  }
}

function playerFor(room, token) {
  return room.players.find(player => player.token === token);
}

function view(room, player) {
  const turn = room.turn;
  const reveal = room.phase === 'result' || room.phase === 'finished';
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
      envelope: item.envelope !== null,
      online: Date.now() - (item.lastSeen || 0) < 25_000
    })),
    envelopeCount: room.envelopes?.length || 0,
    envelopesTaken: room.players.map(item => item.envelope).filter(item => item !== null),
    yourWords: player.envelope === null ? [] : room.envelopes[player.envelope],
    usedWords: player.usedWords,
    wordPoolSize: bank.groups.reduce((sum, group) => sum + group.words.length, 0),
    turn: turn ? {
      setterId: turn.setterId,
      stage: turn.stage,
      secret: player.id === turn.setterId || reveal ? turn.secret : null,
      hints: turn.hints,
      stageHintCount: turn.stageHintCount,
      guesses: reveal ? turn.guesses : (turn.guesses[player.id] ?
        { [player.id]: turn.guesses[player.id] } : {}),
      result: reveal ? turn.result : null,
      readyCount: Object.keys(turn.guesses).length,
      guesserCount: room.players.length - 1
    } : null,
    history: room.history.slice(-8)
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
    enqueue(room, () => expireIfNeeded(room)).catch(error =>
      console.error('房间计时处理失败', room.code, error));
  }, wait + 10));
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

function createEnvelopeSet(count) {
  const groups = shuffle(bank.groups);
  const available = new Map(groups.map(group => [group.name, shuffle(group.words)]));
  const envelopes = Array.from({ length: count }, () => []);
  for (let i = 0; i < count; i++) {
    for (let j = 0; j < 5; j++) {
      const group = groups[(i + j) % groups.length];
      const next = available.get(group.name).pop();
      if (!next) throw new Error('词库不足以生成互不重复的信封');
      envelopes[i].push(next);
    }
  }
  return envelopes.map(words => shuffle(words));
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
    result: null
  };
  room.deadline = null;
  publish(room);
}

async function endHints(room) {
  if (room.phase !== 'hint') return;
  const turn = room.turn;
  const shown = new Set(turn.hints.map(item => item.word));
  const stageHints = turn.hints.filter(item => item.stage === turn.stage);
  if (!stageHints.some(item => item.score >= 95)) {
    const { word, score } = await closestWord(turn.secret, shown);
    turn.hints.push({
      word, score,
      stage: turn.stage, automatic: true
    });
  }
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
      if (!['lobby', 'envelope'].includes(room.phase)) {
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
      if (room.phase === 'envelope' &&
          room.players.length >= 2 &&
          room.players.every(item => item.envelope !== null)) {
        startTurn(room);
        return;
      }
      break;
    }
    case 'start': {
      requireHost(room, player);
      if (room.phase !== 'lobby' || room.players.length < 2) {
        throw new Error('至少需要两位玩家');
      }
      room.envelopes = createEnvelopeSet(room.players.length);
      room.phase = 'envelope';
      room.round = 1;
      room.order = shuffle(room.players.map(item => item.id));
      room.turnIndex = 0;
      room.history = [];
      break;
    }
    case 'chooseEnvelope': {
      const index = Number(body.index);
      if (room.phase !== 'envelope' || player.envelope !== null ||
          !Number.isInteger(index) || index < 0 || index >= room.envelopes.length ||
          room.players.some(item => item.envelope === index)) {
        throw new Error('这个信封已被选择');
      }
      player.envelope = index;
      if (room.players.every(item => item.envelope !== null)) {
        startTurn(room);
        return;
      }
      break;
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
      const score = await similarity(turn.secret, word);
      turn.hints.push({ word, score, stage: turn.stage, automatic: false });
      turn.stageHintCount++;
      if (score >= 95 || turn.stageHintCount === 10) {
        await endHints(room);
        return;
      }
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
        json(response, 200, { groups: bank.groups.map(group => ({
          name: group.name, words: group.words
        })) });
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/lab/score') {
        const body = await readBody(request);
        const answer = normalizeWord(body.answer);
        const clue = normalizeWord(body.clue);
        if (!validWord(answer) || !validWord(clue)) {
          throw new Error('答案和提示词都需要是 1–8 个汉字');
        }
        json(response, 200, { answer, clue, score: await similarity(answer, clue) });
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
          await expireIfNeeded(room);
          await act(room, player, body);
        });
        json(response, 200, { ok: true });
        return;
      }
      json(response, 404, { error: '页面不存在' });
    } catch (error) {
      json(response, 400, { error: error.message });
    }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await warmup();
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
