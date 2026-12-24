import { DobonGame, RuleError, SUITS } from './engine.js';

const $ = id => document.getElementById(id);
const DEFAULTS = { players: 4, handSize: 5, multiTapMs: 450, reactionMs: 1000, aiDelayMs: 800, includeJokers: true, threeEnabled: true };
const SETTINGS_KEY = 'dobon_quick_web_settings_v1';
let config = { ...DEFAULTS };
let game = null;
let timers = [];
let stateToken = 0;
let selectedCards = [];
let tapTimer = null;
let toastTimer = null;

function clamp(v, min, max) { return Math.max(min, Math.min(max, Number(v))); }
function saveSettings() {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(config)); } catch { /* Storage may be disabled. */ }
}
function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
    config = {
      players: clamp(saved.players ?? DEFAULTS.players, 2, 5),
      handSize: clamp(saved.handSize ?? DEFAULTS.handSize, 1, 10),
      multiTapMs: clamp(saved.multiTapMs ?? DEFAULTS.multiTapMs, 150, 800),
      reactionMs: clamp(saved.reactionMs ?? DEFAULTS.reactionMs, 300, 3000),
      aiDelayMs: clamp(saved.aiDelayMs ?? DEFAULTS.aiDelayMs, 100, 2500),
      includeJokers: saved.includeJokers !== false,
      threeEnabled: saved.threeEnabled !== false,
    };
  } catch { config = { ...DEFAULTS }; }
  $('playersCount').value = String(config.players);
  $('handSize').value = String(config.handSize);
  $('multiTapSpeed').value = String(config.multiTapMs);
  $('reactionSpeed').value = String(config.reactionMs);
  $('aiSpeed').value = String(config.aiDelayMs);
  $('includeJokers').checked = config.includeJokers;
  $('threeEnabled').checked = config.threeEnabled;
  updateRangeOutputs();
}
function updateRangeOutputs() {
  $('multiTapValue').textContent = `${$('multiTapSpeed').value} ms`;
  $('reactionValue').textContent = `${(Number($('reactionSpeed').value) / 1000).toFixed(1)} 秒`;
  $('aiValue').textContent = `${(Number($('aiSpeed').value) / 1000).toFixed(1)} 秒`;
}
function readSettings() {
  config = {
    players: clamp($('playersCount').value, 2, 5),
    handSize: clamp($('handSize').value, 1, 10),
    multiTapMs: clamp($('multiTapSpeed').value, 150, 800),
    reactionMs: clamp($('reactionSpeed').value, 300, 3000),
    aiDelayMs: clamp($('aiSpeed').value, 100, 2500),
    includeJokers: $('includeJokers').checked,
    threeEnabled: $('threeEnabled').checked,
  };
  saveSettings();
}

function clearTimers() {
  for (const id of timers) clearTimeout(id);
  timers = [];
  if (tapTimer !== null) clearTimeout(tapTimer);
  tapTimer = null;
}
function later(ms, callback) { timers.push(setTimeout(callback, Math.max(0, ms))); }
function randomAiDelay() {
  const max = config.aiDelayMs;
  const min = Math.max(80, Math.round(max * 0.55));
  return Math.round(min + Math.random() * (max - min));
}
function animateReactionMeter(duration, token) {
  const meter = $('reactionMeter');
  const fill = $('reactionFill');
  meter.classList.remove('hidden');
  fill.style.transition = 'none';
  fill.style.transform = 'scaleX(1)';
  requestAnimationFrame(() => {
    if (token !== stateToken || meter.classList.contains('hidden')) return;
    fill.style.transition = `transform ${duration}ms linear`;
    fill.style.transform = 'scaleX(0)';
  });
}
function penaltyAmount() {
  if (!game?.pendingEffect) return 0;
  if (game.pendingEffect.kind === 'draw2') return 2 ** game.pendingEffect.count;
  if (game.pendingEffect.kind === 'draw3') return 3 * game.pendingEffect.count;
  if (game.pendingEffect.kind === 'joker') return 4;
  return 0;
}
function showToast(message) {
  const el = $('toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 1700);
}
function setMessage(message) { $('handInstruction').textContent = message; }
function startNewGame() {
  clearTimers();
  readSettings();
  try {
    game = new DobonGame(config).start();
  } catch (error) {
    showToast(error.message || 'ゲームを開始できませんでした。');
    return;
  }
  selectedCards = [];
  $('setupScreen').classList.add('hidden');
  $('resultScreen').classList.add('hidden');
  $('gameScreen').classList.remove('hidden');
  $('settingsButton').classList.remove('hidden');
  advance();
}
function goToSetup() {
  clearTimers();
  game = null;
  selectedCards = [];
  $('gameScreen').classList.add('hidden');
  $('resultScreen').classList.add('hidden');
  $('setupScreen').classList.remove('hidden');
  $('settingsButton').classList.add('hidden');
}
function advance() {
  if (!game) return;
  clearTimers();
  const token = ++stateToken;
  selectedCards = [];
  render();
  if (game.phase === 'finished') { renderResult(); return; }
  scheduleAI(token);
  if (game.phase === 'opening') {
    const openingWindow = Math.max(config.reactionMs, config.aiDelayMs + 250);
    animateReactionMeter(openingWindow, token);
    later(openingWindow, () => {
      if (token !== stateToken || game?.phase !== 'opening') return;
      game.revealOpeningCard();
      advance();
    });
  } else if (game.phase === 'reaction' && game.pendingSuitPlayer === null) {
    animateReactionMeter(config.reactionMs, token);
    later(config.reactionMs, () => {
      if (token !== stateToken || game?.phase !== 'reaction' || game.pendingSuitPlayer !== null) return;
      game.closeReactionWindow();
      advance();
    });
  }
}

function scheduleAI(token) {
  if (!game || game.phase === 'finished') return;
  const offers = [];
  for (let player = 1; player < game.playerCount; player++) {
    const action = game.chooseAIAction(player);
    if (!action) continue;
    let delay = randomAiDelay();
    const phase = game.phase;
    const ownerChoosingSuit = phase === 'reaction' && game.pendingSuitPlayer === player;
    if (phase === 'opening') {
      delay = Math.min(delay, Math.max(80, Math.max(config.reactionMs, config.aiDelayMs + 250) - 100));
    } else if (phase === 'reaction') {
      if (!ownerChoosingSuit && delay >= config.reactionMs) continue;
    } else if (['playing', 'afterDraw'].includes(phase)) {
      if (player !== game.activePlayer && delay >= config.reactionMs) continue;
    } else if (phase === 'penalty') {
      if (player !== game.pendingTarget && delay >= config.reactionMs) continue;
    }
    offers.push({ player, action, delay });
  }
  if (!offers.length) return;
  offers.sort((a, b) => a.delay - b.delay);
  const next = offers[0];
  later(next.delay, () => {
    if (token !== stateToken || !game || game.phase === 'finished') return;
    try {
      runAIAction(next.player, next.action);
      advance();
    } catch (error) {
      // A faster action may have changed the legal move. Re-plan from current state.
      console.debug('CPU action skipped:', error);
      advance();
    }
  });
}

function runAIAction(player, action) {
  switch (action.type) {
    case 'play': game.play(player, action.ids, action.suit); break;
    case 'suit': game.chooseSuit(player, action.suit); break;
    case 'dobon': game.declareDobon(player); break;
    case 'draw': game.drawOne(player); break;
    case 'finish': game.finishTurn(player); break;
    case 'penalty': game.takePenalty(player); break;
    case 'drawnJoker': game.playDrawnJoker(player, action.id, action.suit); break;
    case 'declineJoker': game.declineJoker(player); break;
    default: throw new RuleError('CPUの行動を処理できません。');
  }
}

function playHuman(ids) {
  if (!game || !ids.length) return;
  if (!game.canPlayGroup(0, ids)) { selectedCards = []; render(); showToast('そのカードは今は出せません。'); return; }
  try {
    game.play(0, ids);
    selectedCards = [];
    advance();
  } catch (error) {
    selectedCards = [];
    render();
    showToast(error.message || 'カードを出せませんでした。');
  }
}
function tapHumanCard(id) {
  if (!game || game.phase === 'finished') return;
  const hand = game.players[0].hand;
  const card = hand.find(c => c.id === id);
  if (!card) return;
  if (selectedCards.includes(id)) {
    selectedCards = [];
    if (tapTimer !== null) clearTimeout(tapTimer);
    tapTimer = null;
    render();
    return;
  }
  if (selectedCards.length) {
    if (!game.canAddToGroup(0, selectedCards, id)) {
      showToast('重ね出しは同じ数字のカードだけです。');
      return;
    }
    selectedCards.push(id);
    if (tapTimer !== null) clearTimeout(tapTimer);
    tapTimer = setTimeout(() => {
      tapTimer = null;
      const chosen = [...selectedCards];
      selectedCards = [];
      playHuman(chosen);
    }, config.multiTapMs);
    render();
    setMessage(`${selectedCards.length}枚を重ね出しします…`);
    return;
  }
  if (!game.canStartGroup(0, id)) return;
  selectedCards = [id];
  const hasMulti = hand.some(other => other.id !== id && game.canAddToGroup(0, [id], other.id));
  if (!hasMulti) {
    playHuman([id]);
    return;
  }
  render();
  setMessage(`同じ数字を追加できます（${config.multiTapMs}ms）`);
  tapTimer = setTimeout(() => {
    tapTimer = null;
    const chosen = [...selectedCards];
    selectedCards = [];
    playHuman(chosen);
  }, config.multiTapMs);
}

function cardMarkup(card, playable, selected) {
  const red = card.suit === '♥' || card.suit === '♦';
  const classes = ['playing-card', red ? 'red' : '', card.joker ? 'joker' : '', playable ? 'playable' : '', selected ? 'selected' : ''].filter(Boolean).join(' ');
  const rank = card.joker ? 'J' : card.rank;
  const suit = card.joker ? '★' : card.suit;
  return `<button type="button" class="${classes}" data-card-id="${card.id}" ${playable ? '' : 'disabled'} aria-label="${card.label}"><span class="rank">${rank}</span><span class="suit">${suit}</span></button>`;
}
function renderOpponents() {
  const active = game.activePlayer;
  $('opponents').innerHTML = game.players.slice(1).map(p => {
    const isActive = p.id === active;
    const count = p.hand.length;
    const backs = Array.from({ length: Math.min(count, 10) }, () => '<i class="mini-back"></i>').join('');
    return `<div class="opponent ${isActive ? 'active' : ''}"><div class="opponent-name"><span>${p.name}</span><small>${isActive ? '手番' : `${count}枚`}</small></div><div class="opponent-cards">${backs}</div></div>`;
  }).join('');
}
function render() {
  if (!game) return;
  const player = game.players[0];
  const actions = game.getHumanActions();
  const top = game.topCard;
  $('reactionMeter').classList.add('hidden');
  $('drawCount').textContent = String(game.drawPile.length);
  $('handCount').textContent = `${player.hand.length}枚`;
  $('roundLabel').textContent = `MATCH 1　/　${game.playerCount}人対戦`;
  $('directionLabel').textContent = game.direction === 1 ? '時計回り ↻' : '反時計回り ↺';
  $('currentSuit').textContent = game.currentSuit || '—';
  $('topCard').className = `top-card ${top?.joker ? 'joker' : (top && ['♥', '♦'].includes(top.suit) ? 'red' : '')}`;
  $('topCard').innerHTML = top ? `<span class="big-rank">${top.joker ? 'J' : top.rank}</span><span class="big-suit">${top.joker ? '★' : top.suit}</span>` : '<span>?</span>';
  renderOpponents();

  const phaseLabel = {
    opening: '最初のカードを出す競争！', reaction: '割り込み・ドボン受付中', playing: game.activePlayer === 0 ? 'あなたの手番' : `${game.players[game.activePlayer]?.name || 'CPU'} の手番`,
    afterDraw: game.activePlayer === 0 ? '引いたカードを確認' : 'CPUが行動を選択中',
    penalty: game.pendingTarget === 0 ? `${penaltyAmount()}枚ドロー` : `${penaltyAmount()}枚ドローの処理中`,
    jokerOffer: game.pendingTarget === 0 ? 'Jokerを使えます' : 'CPUがJokerを確認中',
  };
  $('gameStatus').textContent = phaseLabel[game.phase] || '対戦中';
  $('turnLabel').textContent = game.phase === 'opening' ? '同じ数字を先に出そう' : (game.activePlayer === 0 ? 'あなたが操作できます' : `現在：${game.players[game.activePlayer]?.name || '—'}`);

  let hint = '';
  if (game.phase === 'opening') hint = `${top?.label || '場札'} と同じ数字を先に出した人からスタート。`;
  else if (game.phase === 'reaction') hint = game.pendingSuitPlayer !== null ? (game.pendingSuitPlayer === 0 ? 'マークを選択してください。8は選択中も同じ数字で割り込めます。' : `${game.players[game.pendingSuitPlayer]?.name} がマークを選択中。`) : '次のカードが出る前に、同じ数字の割り込みやドボンを狙おう。';
  else if (game.phase === 'playing') hint = game.activePlayer === 0 ? '出せるカードがあっても、1枚引くことができます。' : 'CPUの手番中も、同じ数字のカードで割り込めます。';
  else if (game.phase === 'afterDraw') hint = '引いたカードだけでなく、元から持っていたカードも出せます。';
  else if (game.phase === 'penalty') hint = game.pendingTarget === 0 ? `重ねられるカードがあれば割り込み、なければ${penaltyAmount()}枚引きます。` : `対象者は${penaltyAmount()}枚引くか、同じ数字を重ねます。`;
  else if (game.phase === 'jokerOffer') hint = '引いたJokerを使うと、次の人にドロー4を送れます。';
  $('tableHint').textContent = hint;

  const suitPicker = $('suitPicker');
  suitPicker.classList.toggle('hidden', !actions.chooseSuit);
  const selectableIds = selectedCards.length
    ? player.hand.filter(card => selectedCards.includes(card.id) || game.canAddToGroup(0, selectedCards, card.id)).map(card => card.id)
    : actions.playable;
  $('hand').innerHTML = player.hand.map(card => cardMarkup(card, selectableIds.includes(card.id), selectedCards.includes(card.id))).join('');
  $('actionBar').innerHTML = '';
  const addAction = (label, action, cls = '') => {
    const button = document.createElement('button');
    button.type = 'button'; button.className = `action-button ${cls}`; button.textContent = label;
    button.dataset.action = action; $('actionBar').append(button);
  };
  if (actions.canDobon) addAction('ドボン！！', 'dobon', 'danger');
  if (actions.canDraw) addAction('1枚引く', 'draw', 'primary');
  if (actions.canFinish) addAction('手番を終了', 'finish');
  if (actions.canPenalty) addAction(`${penaltyAmount()}枚引く`, 'penalty', 'primary');
  if (actions.canOffer) {
    const joker = player.hand.find(c => c.joker);
    if (joker) addAction('Jokerを使う', `joker:${joker.id}`, 'primary');
    addAction('使わない', 'decline-joker');
  }
  if (game.phase === 'reaction' && game.pendingSuitPlayer === 0 && game.pendingEffect?.kind === 'joker') {
    $('handInstruction').textContent = 'Jokerのマークを選択してください';
  } else if (selectedCards.length) {
    $('handInstruction').textContent = `${selectedCards.length}枚選択中`;
  } else if (actions.canDobon) {
    $('handInstruction').textContent = 'ドボン可能！ボタンをタップ';
  } else if (actions.playable.length) {
    $('handInstruction').textContent = '出せるカードをタップ';
  } else if (actions.canDraw) {
    $('handInstruction').textContent = '出せるカードがありません。引いてください';
  } else {
    $('handInstruction').textContent = '割り込みできるカードを待機中';
  }

  const entries = game.events.slice(-18).reverse();
  $('logCount').textContent = String(game.events.length);
  $('gameLog').innerHTML = entries.map(event => `<div class="log-entry">${eventText(event)}</div>`).join('');
}
function eventText(e) {
  const name = Number.isInteger(e.player) ? game.players[e.player]?.name || `P${e.player + 1}` : '';
  if (e.type === 'play') return `${name}：${e.cards.join('・')} を出した${e.interrupt ? '（割り込み）' : ''}`;
  if (e.type === 'draw') return `${name}：1枚引いた`;
  if (e.type === 'penalty_draw') return `${name}：${e.amount}枚引いた（${e.kind}）`;
  if (e.type === 'dobon') return `${name}：ドボン！ → ${game.players[e.target]?.name}`;
  if (e.type === 'dobon_return') return `${name}：ドボン返し！`;
  if (e.type === 'opening_card') return `開始カード：${e.card}`;
  if (e.type === 'opening_skipped') return `${e.card} は開始カードから除外`;
  if (e.type === 'suit') return `${name}：マークを ${e.suit} に指定`;
  if (e.type === 'effect_resolved') return `効果処理：${e.kind}`;
  if (e.type === 'deck_exhausted') return `山札切れ：${e.reason}`;
  if (e.type === 'turn_end') return `${name}：手番終了`;
  if (e.type === 'joker_declined') return `${name}：Jokerを使わなかった`;
  return e.type;
}
function renderResult() {
  $('gameScreen').classList.add('hidden');
  $('resultScreen').classList.remove('hidden');
  $('settingsButton').classList.add('hidden');
  const r = game.result;
  let title = '試合終了';
  let text = r.detail || '';
  let icon = 'D';
  let scores = '';
  if (r.reason === 'dobon') {
    title = r.claimant === 0 ? 'ドボン成功！' : 'CPUのドボン！';
    text = `${game.players[r.claimant].name} が ${game.players[r.target].name} にドボンしました。`;
    scores = `得点：${game.players[r.claimant].name} +1 ／ ${game.players[r.target].name} −1`;
    icon = '！';
  } else if (r.reason === 'dobon_return') {
    title = r.winner === 0 ? 'ドボン返し！' : 'ドボン返しされた！';
    text = `${game.players[r.target].name} がドボンを返しました。`;
    scores = `得点：${game.players[r.target].name} +2 ／ ${game.players[r.claimant].name} −2`;
    icon = '↩';
  } else {
    title = '山札切れ';
    text = `${r.detail || '山札がなくなりました。'}。この試合の得点変動はありません。`;
    scores = '得点変動なし';
    icon = '…';
  }
  $('resultIcon').textContent = icon;
  $('resultTitle').textContent = title;
  $('resultText').textContent = text;
  $('scoreText').textContent = scores;
}

$('startButton').addEventListener('click', startNewGame);
$('settingsButton').addEventListener('click', () => {
  if (confirm('現在の試合を終了して設定画面に戻りますか？')) goToSetup();
});
$('rematchButton').addEventListener('click', startNewGame);
$('backButton').addEventListener('click', goToSetup);
$('hand').addEventListener('click', event => {
  const button = event.target.closest('[data-card-id]');
  if (button && !button.disabled) tapHumanCard(button.dataset.cardId);
});
$('actionBar').addEventListener('click', event => {
  const button = event.target.closest('[data-action]');
  if (!button || !game) return;
  const action = button.dataset.action;
  try {
    if (action === 'dobon') game.declareDobon(0);
    else if (action === 'draw') game.drawOne(0);
    else if (action === 'finish') game.finishTurn(0);
    else if (action === 'penalty') game.takePenalty(0);
    else if (action === 'decline-joker') game.declineJoker(0);
    else if (action.startsWith('joker:')) game.playDrawnJoker(0, action.slice(6));
    advance();
  } catch (error) { showToast(error.message || 'その操作はできません。'); }
});
$('suitPicker').addEventListener('click', event => {
  const button = event.target.closest('[data-suit]');
  if (!button || !game) return;
  try { game.chooseSuit(0, button.dataset.suit); advance(); }
  catch (error) { showToast(error.message || 'マークを選べません。'); }
});
for (const id of ['playersCount', 'handSize', 'includeJokers', 'threeEnabled']) $(id).addEventListener('change', () => { readSettings(); });
for (const id of ['multiTapSpeed', 'reactionSpeed', 'aiSpeed']) $(id).addEventListener('input', () => { updateRangeOutputs(); readSettings(); });

loadSettings();
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(error => console.warn('Service Worker:', error)));
}
