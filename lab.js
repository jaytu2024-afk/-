const form = document.querySelector('#lab-form');
const answerInput = document.querySelector('#lab-answer');
const clueInput = document.querySelector('#lab-clue');
const latest = document.querySelector('#lab-latest');
const historyList = document.querySelector('#lab-history');
const errorBox = document.querySelector('#lab-error');
const groups = document.querySelector('#lab-words');
const total = document.querySelector('#lab-total');
const results = [];

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}

function showResult(result) {
  results.unshift(result);
  const labels = { semantic: '语义', scene: '场景', sound: '读音', opposite: '反义', hierarchy: '上下位', synonym: '同义', compound: '词形', identical: '同词', remote: '远端模型' };
  const signals = Object.entries(result.signals).filter(([, value]) => value > 0)
    .sort((a, b) => b[1] - a[1]);
  latest.innerHTML = `<div class="lab-result"><div class="lab-score"><span>${escapeHtml(result.answer)} ↔ ${escapeHtml(result.clue)}</span><strong>${result.score.toFixed(1)}%</strong></div><div class="lab-signals">${signals.map(([key, value]) => `<span>${labels[key]} ${value.toFixed(1)}</span>`).join('')}</div></div>`;
  historyList.innerHTML = results.map(item =>
    `<li><span>${escapeHtml(item.answer)} · ${escapeHtml(item.clue)}</span><b>${item.score.toFixed(1)}%</b></li>`).join('');
}

async function loadWords() {
  try {
    const response = await fetch('/api/lab/words');
    if (!response.ok) throw new Error('词汇载入失败');
    const data = await response.json();
    total.textContent = data.total.toLocaleString('zh-CN');
    groups.innerHTML = `<div class="lab-sample">${data.words.map(word =>
      `<button type="button" data-word="${escapeHtml(word)}">${escapeHtml(word)}</button>`).join('')}</div>`;
  } catch (error) {
    groups.textContent = error.message;
  }
}

groups.addEventListener('click', event => {
  const button = event.target.closest('[data-word]');
  if (!button) return;
  answerInput.value = button.dataset.word;
  groups.querySelectorAll('[data-word]').forEach(item =>
    item.classList.toggle('selected', item === button));
  clueInput.focus();
});

answerInput.addEventListener('input', () => {
  groups.querySelectorAll('.selected').forEach(item => item.classList.remove('selected'));
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  errorBox.hidden = true;
  const button = form.querySelector('button');
  button.disabled = true;
  button.textContent = '计算中…';
  try {
    const response = await fetch('/api/lab/score', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ answer: answerInput.value, clue: clueInput.value })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || '计算失败');
    showResult(data);
    clueInput.select();
  } catch (error) {
    errorBox.textContent = error.message;
    errorBox.hidden = false;
  } finally {
    button.disabled = false;
    button.textContent = '计算相似度';
  }
});

loadWords();
document.querySelector('#lab-refresh').addEventListener('click', loadWords);
