const app = document.querySelector('#app');
let state = null;
let session = JSON.parse(localStorage.getItem('hidden-word-session') || 'null');
let stream = null;
let errorMessage = '';
let pendingAction = false;
let pendingMessage = '';
const drafts = {};

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, character =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}

function rememberDrafts() {
  for (const input of app.querySelectorAll('input[data-draft]')) {
    drafts[input.dataset.draft] = input.type === 'checkbox' ?
      (input.checked ? 'on' : '') : input.value;
  }
}

async function api(endpoint, body) {
  const response = await fetch('/api/' + endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const value = await response.json();
  if (!response.ok) throw new Error(value.error || '操作失败');
  return value;
}

async function action(actionName, extras = {}) {
  if (pendingAction) return false;
  rememberDrafts();
  pendingAction = true;
  pendingMessage = actionName === 'hint' ? '模型判分中，请稍候…' :
    actionName === 'start' ? '正在检查模型连接，请稍候…' :
      actionName === 'finishHints' ? '模型正在生成补充提示，请稍候…' : '正在提交，请稍候…';
  errorMessage = '';
  render();
  let submitted = false;
  try {
    await api('action', { code: session.code, token: session.token, action: actionName, ...extras });
    submitted = true;
    await refresh();
    return true;
  } catch (error) {
    errorMessage = error.message;
    return submitted;
  } finally {
    pendingAction = false;
    pendingMessage = '';
    render();
  }
}

async function refresh() {
  if (!session) return;
  const response = await fetch('/api/state?code=' + encodeURIComponent(session.code) +
    '&token=' + encodeURIComponent(session.token));
  if (!response.ok) {
    session = null;
    localStorage.removeItem('hidden-word-session');
    render();
    return;
  }
  rememberDrafts();
  state = await response.json();
  render();
}

function connect() {
  if (stream) stream.close();
  if (!session) return;
  stream = new EventSource('/api/events?code=' + encodeURIComponent(session.code) +
    '&token=' + encodeURIComponent(session.token));
  stream.addEventListener('state', event => {
    rememberDrafts();
    state = JSON.parse(event.data);
    render();
  });
}

function saveSession(value) {
  session = value;
  localStorage.setItem('hidden-word-session', JSON.stringify(value));
  history.replaceState({}, '', '/?room=' + value.code);
  connect();
  refresh();
}

function timeLeft() {
  if (!state?.deadline) return '';
  const seconds = Math.max(0, Math.ceil((state.deadline - Date.now()) / 1000));
  return Math.floor(seconds / 60).toString().padStart(2, '0') + ':' +
    (seconds % 60).toString().padStart(2, '0');
}

function shell(title, content) {
  const me = state.players.find(player => player.id === state.you);
  const shareUrl = location.origin + '/?room=' + state.code;
  return `
    <div class="game-layout">
      <header class="topbar">
        <div class="brand"><span class="brand-mark">密</span><div><strong>藏词大作战</strong><small>中文联机推理</small></div></div>
        <div class="room-tools">
          <span class="room-code">房间 <b>${state.code}</b></span>
          <button class="text-button" data-action="copy" data-url="${escapeHtml(shareUrl)}">复制邀请链接</button>
          <button class="text-button" data-action="rules">规则</button>
          <button class="text-button" data-action="leave">退出房间</button>
        </div>
      </header>
      <div class="main-grid">
        <section class="main-panel">
          <div class="phase-heading">
            <div><span class="eyebrow">${state.phase === 'lobby' ? '等待入场' : state.phase === 'envelope' ? '选取信封' : '第 ' + state.round + ' 轮 · 第 ' + state.turnNumber + ' / ' + state.totalTurns + ' 位出题人'}</span><h1>${title}</h1></div>
            ${state.deadline ? `<div class="timer" id="timer">${timeLeft()}</div>` : ''}
          </div>
          ${errorMessage ? `<p class="error" role="alert">${escapeHtml(errorMessage)}</p>` : ''}
          ${pendingAction ? `<p class="waiting" role="status">${escapeHtml(pendingMessage)}</p>` : ''}
          ${content}
        </section>
        <aside class="score-panel">
          <div class="score-head"><h2>记分牌</h2><span>你是 ${escapeHtml(me?.name)}</span></div>
          <ol class="scores">${[...state.players].sort((a, b) => b.score - a.score).map((player, index) =>
            `<li class="${player.id === state.you ? 'own' : ''}"><span class="rank">${index + 1}</span><span class="name">${escapeHtml(player.name)}${player.id === state.hostId ? '<em>房主</em>' : ''}</span><span class="points">${player.score}</span><span class="pieces">◆ ${player.pieces}</span></li>`).join('')}</ol>
          <div class="sidebar-note">每人首局默认有 1 枚皮斯。提交两个答案会消耗 1 枚。分数与皮斯由服务器结算。</div>
        </aside>
      </div>
    </div>`;
}

function renderEntry() {
  const hintedCode = new URLSearchParams(location.search).get('room') || '';
  app.innerHTML = `
    <div class="entry-layout">
      <div class="entry-art" aria-hidden="true"><div class="orbit orbit-one"></div><div class="orbit orbit-two"></div><div class="art-glyph">？</div></div>
      <section class="entry-content">
        <span class="eyebrow">朋友联机 · 中文藏词</span>
        <h1>说得越像，<br><span>越危险。</span></h1>
        <p class="intro">藏好自己的词，读懂别人留下的相似度。每个人都轮流出题与猜词，两轮之后，分数决定排名。</p>
        ${errorMessage ? `<p class="error" role="alert">${escapeHtml(errorMessage)}</p>` : ''}
        <form id="entry-form" class="entry-form">
          <label>你的昵称<input name="name" maxlength="20" required autocomplete="nickname" placeholder="输入昵称" value="${escapeHtml(localStorage.getItem('hidden-word-name') || '')}"></label>
          <label>房间号 <small>创建房间可留空</small><input name="code" inputmode="numeric" maxlength="6" placeholder="六位数字" value="${escapeHtml(hintedCode)}"></label>
          <div class="entry-buttons"><button type="submit" name="mode" value="join" class="primary">加入房间</button><button type="submit" name="mode" value="create" class="secondary">创建房间</button></div>
        </form>
        <a class="solo-link" href="/lab">单人试词：查看候选词与相似度 →</a>
        <button class="rule-link" data-action="rules">查看玩法与计分</button>
        <p class="entry-foot">同一局可容纳 2–8 人。房主启动后，每人挑一个信封。</p>
      </section>
    </div>`;
}

function renderLobby() {
  const isHost = state.you === state.hostId;
  const content = `
    <p class="lead">发出邀请，等朋友进入房间。建议 6 人开局，最多 8 人。</p>
    <div class="invite-card"><span>邀请地址</span><code>${escapeHtml(location.origin + '/?room=' + state.code)}</code><button data-action="copy">复制</button></div>
    <h2 class="section-title">已入场 <span>${state.players.length} / 8</span></h2>
    <div class="lobby-list">${state.players.map(player => `
      <div class="lobby-player"><span>${escapeHtml(player.name)} ${player.id === state.hostId ? '<em>房主</em>' : ''}</span>
      <div class="lobby-controls"><label>皮斯 <input type="number" min="0" max="20" value="${player.pieces}" data-piece-id="${player.id}" ${isHost ? '' : 'disabled'}></label>
      ${isHost && player.id !== state.hostId ? `<button class="remove-button" data-action="remove" data-player-id="${player.id}">移除</button>` : ''}</div></div>`).join('')}</div>
    ${isHost ? '<button class="primary wide" data-action="start" ' +
      (state.players.length < 2 ? 'disabled' : '') + '>开始游戏</button>' :
      '<p class="waiting">等待房主开始</p>'}
    <p class="fine">房主可按大家已有的皮斯数量调整。每人默认 1 枚。</p>`;
  app.innerHTML = shell('召集玩家', content);
}

function renderEnvelope() {
  const me = state.players.find(player => player.id === state.you);
  const picked = me.envelope;
  const content = `
    <p class="lead">每个信封里有五个常见名词。两轮分别选一个作隐藏词，第二轮不能重复使用。</p>
    <div class="envelopes">${Array.from({ length: state.envelopeCount }, (_, index) => {
      const taken = state.envelopesTaken.includes(index);
      return `<button class="envelope ${taken ? 'taken' : ''} ${picked === index ? 'selected' : ''}" data-action="envelope" data-index="${index}" ${taken || picked !== null ? 'disabled' : ''}><span>封</span><b>${index + 1}</b><small>${picked === index ? '你的信封' : taken ? '已选' : '可选择'}</small></button>`;
    }).join('')}</div>
    ${picked !== null ? `<div class="personal-words"><h2>你的五个词</h2><div class="word-chips">${state.yourWords.map(word => `<span>${escapeHtml(word)}</span>`).join('')}</div></div><p class="waiting">等待其他玩家选好信封</p>` : ''}
    ${state.you === state.hostId ? `<div class="envelope-waiting"><h2 class="section-title">玩家状态</h2>${state.players.map(player =>
      `<div><span>${escapeHtml(player.name)} · ${player.envelope !== null ? '已选' : '未选'}</span>${player.id !== state.hostId ? `<button class="remove-button" data-action="remove" data-player-id="${player.id}">移除</button>` : ''}</div>`).join('')}</div>` : ''}`;
  app.innerHTML = shell('选择信封', content);
}

function hintHistory() {
  const hints = state.turn?.hints || [];
  if (!hints.length) return '<p class="empty-hints">提示词将在这里出现</p>';
  return `<div class="hints">${hints.map(hint => `<div class="hint"><span class="hint-stage">阶段 ${hint.stage}</span><strong>${escapeHtml(hint.word)}</strong><b>${hint.score.toFixed(1)}%</b>${hint.automatic ? '<small>系统补词</small>' : ''}</div>`).join('')}</div>`;
}

function renderSelect() {
  const ownTurn = state.turn.setterId === state.you;
  const setter = state.players.find(player => player.id === state.turn.setterId);
  const content = ownTurn ? `
    <p class="lead">从你的信封选一个隐藏词。其他玩家看不到你的选择。</p>
    <div class="word-cards">${state.yourWords.map(word => `<button class="word-card" data-action="word" data-word="${escapeHtml(word)}" ${state.usedWords.includes(word) ? 'disabled' : ''}>${escapeHtml(word)}${state.usedWords.includes(word) ? '<small>已使用</small>' : ''}</button>`).join('')}</div>` :
    `<div class="waiting-card"><div class="pulse"></div><p>${escapeHtml(setter.name)} 正在挑选隐藏词</p></div>`;
  app.innerHTML = shell(ownTurn ? '挑一个词藏起来' : '出题人正在准备',
    content + (state.you === state.hostId ?
      '<button class="danger-link" data-action="skip-turn">出题人掉线？跳过本回合</button>' : ''));
}

function renderHint() {
  const ownTurn = state.turn.setterId === state.you;
  const setter = state.players.find(player => player.id === state.turn.setterId);
  const content = `
    <div class="status-line"><span>出题人 <b>${escapeHtml(setter.name)}</b></span><span>阶段 ${state.turn.stage} / 3</span><span>本阶段已出 ${state.turn.stageHintCount} / 10 词</span></div>
    ${ownTurn ? `<div class="secret-card"><span>你藏的词</span><strong>${escapeHtml(state.turn.secret)}</strong><small>提示词达到 95% 时立即进入猜测</small></div>
      <form id="hint-form" class="submit-row"><label class="sr-only" for="hint-word">输入提示名词</label><input id="hint-word" name="hint" data-draft="hint" maxlength="8" autocomplete="off" placeholder="输入任意中文提示词" required><button class="primary">提交提示</button></form>
      <button class="secondary" data-action="finish-hints">提前结束并公开最接近的词</button>
      <p class="fine">每阶段最多 10 个词、15 分钟。相似度由配置的大模型按判分 SKILL 计算，提示词可自由输入。</p>` :
      `<div class="waiting-card small"><div class="pulse"></div><p>等 ${escapeHtml(setter.name)} 提交提示。先记录每个词和它的分数。</p></div>`}
    <h2 class="section-title">已公开的线索</h2>${hintHistory()}
    ${state.you === state.hostId ? '<button class="danger-link" data-action="skip-turn">出题人掉线？跳过本回合</button>' : ''}`;
  app.innerHTML = shell(ownTurn ? '给出相关词' : '观察线索', content);
}

function renderGuess() {
  const ownTurn = state.turn.setterId === state.you;
  const setter = state.players.find(player => player.id === state.turn.setterId);
  const me = state.players.find(player => player.id === state.you);
  const myGuess = state.turn.guesses[state.you];
  const content = `
    <div class="status-line"><span>出题人 <b>${escapeHtml(setter.name)}</b></span><span>阶段 ${state.turn.stage} / 3</span><span>已交 ${state.turn.readyCount} / ${state.turn.guesserCount}</span></div>
    <h2 class="section-title">已公开的线索</h2>${hintHistory()}
    ${ownTurn ? `<div class="waiting-card"><p>等待其他玩家同时交卷。你的答案是 <strong>${escapeHtml(state.turn.secret)}</strong>。</p></div>` :
      myGuess ? `<div class="waiting-card"><p>已交卷：<strong>${myGuess.answers.map(escapeHtml).join('、')}</strong></p><p>其他人交卷后一起揭晓。</p></div>` :
      `<form id="guess-form" class="guess-form">
        <label>你的答案<input name="answer1" data-draft="answer1" maxlength="8" required autocomplete="off" placeholder="输入一个中文名词"></label>
        ${me.pieces > 0 ? `<label class="piece-option"><input type="checkbox" name="extra" data-draft="extra"> 消耗 1 枚皮斯，再猜一个词</label><label class="extra-field" id="extra-field" hidden>第二个答案<input name="answer2" data-draft="answer2" maxlength="8" autocomplete="off" placeholder="第二个中文名词"></label>` : ''}
        <button class="primary wide">确认答案</button>
      </form>`}
    <p class="fine">同一阶段只交一次。猜对得 ${state.round} 分；全员猜错，出题人得 ${state.turn.stage * state.round} 分。</p>
    ${state.you === state.hostId ? '<button class="danger-link" data-action="skip-turn">出题人掉线？跳过本回合</button>' : ''}`;
  app.innerHTML = shell(ownTurn ? '等候答案' : '猜出隐藏词', content);
  const extra = app.querySelector('input[name="extra"]');
  if (extra) app.querySelector('#extra-field').hidden = !extra.checked;
}

function renderResult() {
  const result = state.turn.result;
  const names = result.correct.map(id => state.players.find(player => player.id === id)?.name).join('、');
  const content = `
    <div class="reveal-card"><span>隐藏词</span><strong>${escapeHtml(result.secret)}</strong></div>
    <div class="result-message">${result.correct.length ?
      `<h2>${escapeHtml(names)} 猜中了</h2><p>每位猜中的玩家获得 ${result.guesserPoints} 分，这个出题回合结束。</p>` :
      `<h2>无人猜中</h2><p>出题人获得 ${result.setterPoints} 分。${result.ended ? '这个出题回合结束。' : '即将进入下一阶段。'}</p>`}</div>
    <h2 class="section-title">所有人的答案</h2>
    <div class="answer-list">${state.players.filter(player => player.id !== state.turn.setterId).map(player => {
      const entry = state.turn.guesses[player.id];
      return `<div><span>${escapeHtml(player.name)}</span><strong>${entry ? entry.answers.map(escapeHtml).join('、') : '未提交'}</strong></div>`;
    }).join('')}</div>
    ${state.you === state.hostId ? '<button class="secondary wide" data-action="continue">继续</button>' :
      '<p class="waiting">即将继续</p>'}`;
  app.innerHTML = shell('本阶段揭晓', content);
}

function renderFinished() {
  const ranking = [...state.players].sort((a, b) => b.score - a.score);
  const content = `
    <div class="finish-banner"><span>两轮结束</span><h2>${escapeHtml(ranking[0].name)} 获得最高分</h2><p>${ranking[0].score} 分</p></div>
    <div class="final-ranking">${ranking.map((player, index) =>
      `<div><span>${index + 1}</span><strong>${escapeHtml(player.name)}</strong><b>${player.score} 分</b></div>`).join('')}</div>
    <p class="fine">同分并列。刷新页面后可继续查看结果，房主重新建房可再玩一局。</p>
    <button class="secondary wide" data-action="leave">返回首页</button>`;
  app.innerHTML = shell('最终排名', content);
}

function render() {
  const focusedDraft = document.activeElement?.dataset?.draft;
  const caret = focusedDraft && document.activeElement.type !== 'checkbox' ?
    document.activeElement.selectionStart : null;
  if (!state || !session) return renderEntry();
  const pages = {
    lobby: renderLobby, envelope: renderEnvelope, select: renderSelect,
    hint: renderHint, guess: renderGuess, result: renderResult, finished: renderFinished
  };
  (pages[state.phase] || renderEntry)();
  for (const input of app.querySelectorAll('input[data-draft]')) {
    if (drafts[input.dataset.draft] !== undefined) {
      if (input.type === 'checkbox') input.checked = drafts[input.dataset.draft] === 'on';
      else input.value = drafts[input.dataset.draft];
    }
  }
  const extra = app.querySelector('input[name="extra"]');
  if (extra) app.querySelector('#extra-field').hidden = !extra.checked;
  if (focusedDraft) {
    const input = [...app.querySelectorAll('input[data-draft]')]
      .find(item => item.dataset.draft === focusedDraft);
    if (input) {
      input.focus();
      if (caret !== null) input.setSelectionRange(caret, caret);
    }
  }
  if (pendingAction) {
    for (const button of app.querySelectorAll('button')) button.disabled = true;
  }
}

function showRules() {
  const overlay = document.createElement('div');
  overlay.className = 'modal-backdrop';
  overlay.innerHTML = `<section class="rules-modal" role="dialog" aria-modal="true" aria-label="玩法规则">
    <button class="close-button" aria-label="关闭">×</button>
    <span class="eyebrow">玩法与计分</span><h2>藏词大作战</h2>
    <p>每人挑一个信封，得到五个中文名词。全场打两轮，每轮每个人都当一次出题人。从信封选一个隐藏词，第二轮不能重复。</p>
    <p>出题人每阶段有 15 分钟，最多提交 10 个相关名词。每个提示都显示与隐藏词的关联度。达到 95% 立即停笔；如果时间或次数用完，系统自动补出最接近的词。</p>
    <p>其他人有 5 分钟同时提交答案。每人一次猜测机会，也可花 1 枚皮斯同时交两个不同答案。猜中者各得 1 分，出题回合立即结束。</p>
    <p>全员猜错时，出题人按阶段依次得 1、2、3 分，然后继续给提示，最多三阶段。第二轮全部得分翻倍，两轮总分决定名次。</p>
    <p class="fine">信封从四千多个常见名词中随机生成。配置的大模型按判分 SKILL 综合词语关系给分；提示词和猜测词仍可自由输入。同一模型配置下的词对使用缓存分数。</p>
  </section>`;
  overlay.addEventListener('click', event => {
    if (event.target === overlay || event.target.closest('.close-button')) overlay.remove();
  });
  document.body.append(overlay);
}

app.addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.target;
  if (form.id === 'entry-form') {
    const mode = event.submitter?.value || 'join';
    const name = form.elements.name.value.trim();
    const code = form.elements.code.value.trim();
    localStorage.setItem('hidden-word-name', name);
    try {
      errorMessage = '';
      saveSession(await api(mode, { name, code }));
    } catch (error) {
      errorMessage = error.message;
      render();
    }
  }
  if (form.id === 'hint-form') {
    const word = form.elements.hint.value.trim();
    if (await action('hint', { word })) {
      drafts.hint = '';
      render();
    }
  }
  if (form.id === 'guess-form') {
    const answers = [form.elements.answer1.value.trim()];
    if (form.elements.extra?.checked) answers.push(form.elements.answer2.value.trim());
    await action('guesses', { answers });
  }
});

app.addEventListener('click', async event => {
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const name = button.dataset.action;
  if (name === 'rules') return showRules();
  if (name === 'copy') {
    try {
      await navigator.clipboard.writeText(button.dataset.url || location.origin + '/?room=' + state.code);
      button.textContent = '已复制';
    } catch {
      errorMessage = '复制失败，请手动复制上面的邀请地址';
      render();
    }
  }
  if (name === 'start') await action('start');
  if (name === 'envelope') await action('chooseEnvelope', { index: Number(button.dataset.index) });
  if (name === 'word') await action('chooseWord', { word: button.dataset.word });
  if (name === 'continue') await action('continue');
  if (name === 'finish-hints') await action('finishHints');
  if (name === 'skip-turn') {
    if (confirm('跳过当前出题回合？本回合不计分。')) await action('skipTurn');
  }
  if (name === 'remove') {
    if (confirm('移除这位玩家？')) await action('removePlayer', { playerId: button.dataset.playerId });
  }
  if (name === 'leave') {
    if (pendingAction || !session) return;
    pendingAction = true;
    pendingMessage = '正在退出房间，请稍候…';
    errorMessage = '';
    render();
    let leaveError = '';
    try {
      await api('action', { code: session.code, token: session.token, action: 'leave' });
    } catch {
      leaveError = '已返回首页，但服务器未确认离场；如席位仍被占用，请联系房主移除。';
    }
    stream?.close();
    stream = null;
    session = null;
    state = null;
    localStorage.removeItem('hidden-word-session');
    history.replaceState({}, '', '/');
    pendingAction = false;
    pendingMessage = '';
    errorMessage = leaveError;
    render();
  }
});

app.addEventListener('change', async event => {
  if (event.target.matches('[data-piece-id]')) {
    await action('setPieces', {
      playerId: event.target.dataset.pieceId,
      count: Number(event.target.value)
    });
  }
  if (event.target.matches('input[name="extra"]')) {
    drafts.extra = event.target.checked ? 'on' : '';
    app.querySelector('#extra-field').hidden = !event.target.checked;
  }
});

setInterval(() => {
  const timer = document.querySelector('#timer');
  if (timer) timer.textContent = timeLeft();
}, 1000);

render();
if (session) {
  connect();
  refresh();
}
