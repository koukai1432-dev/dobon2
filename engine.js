export const SUITS = ['♠', '♥', '♦', '♣'];

export class RuleError extends Error {}

const nextIndex = (i, direction, count) => (i + direction + count) % count;
const isRed = suit => suit === '♥' || suit === '♦';

function shuffle(items) {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function makeDeck(includeJokers = true) {
  const deck = [];
  for (const suit of SUITS) {
    for (let rank = 1; rank <= 13; rank++) {
      deck.push({ id: `${suit}-${rank}`, suit, rank, joker: false, label: `${suit}${rank}` });
    }
  }
  if (includeJokers) {
    deck.push({ id: 'JOKER-1', suit: null, rank: null, joker: true, label: 'JOKER 1' });
    deck.push({ id: 'JOKER-2', suit: null, rank: null, joker: true, label: 'JOKER 2' });
  }
  return shuffle(deck);
}

function integerDivision(a, b) {
  if (!b || a % b !== 0) return null;
  return a / b;
}

export function canDobonWithHand(hand, targetRank) {
  if (!Number.isInteger(targetRank)) return false;
  const values = hand.filter(c => !c.joker).map(c => c.rank);
  if (values.length === 1) return values[0] === targetRank;
  if (values.length === 2) {
    const [a, b] = values;
    const results = [a + b, Math.abs(a - b), a * b, integerDivision(a, b), integerDivision(b, a)];
    // The original rules include integer arithmetic and geometric means.
    if ((a + b) % 2 === 0) results.push((a + b) / 2);
    const productRoot = Math.sqrt(a * b);
    if (Number.isInteger(productRoot)) results.push(productRoot);
    return results.includes(targetRank);
  }
  if (values.length >= 3) {
    const total = values.reduce((sum, n) => sum + n, 0);
    return total <= 13 && total === targetRank;
  }
  return false;
}

function sampleSuit(hand) {
  const counts = new Map(SUITS.map(s => [s, 0]));
  for (const card of hand) if (!card.joker) counts.set(card.suit, (counts.get(card.suit) || 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
}
function sampleSuitAfterPlay(hand, cards) {
  const playedIds = new Set(cards.map(card => card.id));
  return sampleSuit(hand.filter(card => !playedIds.has(card.id)));
}

export class DobonGame {
  constructor(config = {}) {
    this.config = {
      players: Math.max(2, Math.min(5, Number(config.players) || 2)),
      handSize: Math.max(1, Math.min(10, Number(config.handSize) || 5)),
      includeJokers: config.includeJokers !== false,
      threeEnabled: config.threeEnabled !== false,
      threeSkipAfterDraw: false,
      reactionMs: Math.max(300, Math.min(3000, Number(config.reactionMs) || 1000)),
      aiDelayMs: Math.max(100, Math.min(2500, Number(config.aiDelayMs) || 800)),
      multiTapMs: Math.max(150, Math.min(800, Number(config.multiTapMs) || 450)),
    };
    this.players = Array.from({ length: this.config.players }, (_, i) => ({
      id: i, name: i === 0 ? 'あなた' : `CPU ${i}`, human: i === 0, hand: [],
    }));
    this.direction = 1;
    this.activePlayer = null;
    this.lastActor = null;
    this.topCard = null;
    this.currentSuit = null;
    this.drawPile = [];
    this.discardPile = [];
    this.lastPlay = null;
    this.pendingEffect = null;
    this.pendingTarget = null;
    this.pendingSuitPlayer = null;
    this.phase = 'notStarted';
    this.result = null;
    this.events = [];
    this.openingCandidates = [];
    this.dobonCandidates = [];
    this.turnNumber = 0;
  }

  start() {
    const needed = this.config.players * this.config.handSize + 1;
    const deck = makeDeck(this.config.includeJokers);
    if (needed > deck.length) throw new RuleError('手札枚数が多すぎます。人数か初期手札を減らしてください。');
    this.drawPile = deck;
    for (const player of this.players) {
      for (let n = 0; n < this.config.handSize; n++) player.hand.push(this.drawPile.pop());
      this.sortHand(player.hand);
    }
    this.log('game_started', { players: this.players.length, handSize: this.config.handSize });
    this.revealOpeningCard();
    return this;
  }

  sortHand(hand) {
    hand.sort((a, b) => {
      if (a.joker) return 1;
      if (b.joker) return -1;
      return a.rank - b.rank || SUITS.indexOf(a.suit) - SUITS.indexOf(b.suit);
    });
  }

  log(type, data = {}) { this.events.push({ type, at: Date.now(), ...data }); }
  get playerCount() { return this.players.length; }
  next(player) { return nextIndex(player, this.direction, this.playerCount); }
  get currentPlayerName() { return Number.isInteger(this.activePlayer) ? this.players[this.activePlayer].name : '—'; }

  revealOpeningCard() {
    while (this.drawPile.length) {
      const card = this.drawPile.pop();
      this.discardPile.push(card);
      this.topCard = card;
      this.currentSuit = card.suit;
      const openingSpecial = card.joker || [1, 2, 8, 9].includes(card.rank) ||
        (card.rank === 3 && this.config.threeEnabled);
      if (openingSpecial) {
        this.log('opening_skipped', { card: card.label });
        continue;
      }
      const candidates = this.players.filter(p => p.hand.some(c => !c.joker && c.rank === card.rank)).map(p => p.id);
      if (!candidates.length) {
        this.log('opening_skipped', { card: card.label });
        continue;
      }
      this.openingCandidates = candidates;
      this.phase = 'opening';
      this.log('opening_card', { card: card.label, candidates });
      return;
    }
    this.finishNoScore('開始カードを決める前に山札がなくなりました');
  }

  canDobon(player) {
    if (!this.lastPlay || !Number.isInteger(this.lastPlay.rank) || player === this.lastActor) return false;
    return canDobonWithHand(this.players[player].hand, this.lastPlay.rank);
  }

  getDobonCandidates() {
    if (!this.lastPlay || !Number.isInteger(this.lastPlay.rank)) return [];
    return this.players.filter(p => p.id !== this.lastActor && canDobonWithHand(p.hand, this.lastPlay.rank)).map(p => p.id);
  }

  isPenaltyStack(player, cards) {
    if (!this.pendingEffect) return false;
    const rank = this.pendingEffect.kind === 'draw2' ? 2 : this.pendingEffect.kind === 'draw3' ? 3 : null;
    if (!rank || cards.some(c => c.joker || c.rank !== rank)) return false;
    return this.pendingEffect.kind !== 'draw3' || this.config.threeEnabled;
  }

  canPlayGroup(player, cardIds) {
    if (this.phase === 'finished' || !Array.isArray(cardIds) || !cardIds.length) return false;
    const hand = this.players[player]?.hand;
    if (!hand) return false;
    const unique = [...new Set(cardIds)];
    if (unique.length !== cardIds.length) return false;
    const cards = unique.map(id => hand.find(c => c.id === id));
    if (cards.some(c => !c)) return false;
    if (cards.length >= hand.length) return false; // ordinary play cannot empty the hand
    if (cards.length === 1 && cards[0].joker) {
      return ['playing', 'afterDraw'].includes(this.phase) && this.activePlayer === player;
    }
    if (cards.some(c => c.joker)) return false;
    const ranks = new Set(cards.map(c => c.rank));
    if (ranks.size !== 1) return false;
    const rank = cards[0].rank;

    if (this.phase === 'opening') {
      return this.openingCandidates.includes(player) && rank === this.topCard?.rank;
    }

    const isActiveTurn = ['playing', 'afterDraw'].includes(this.phase) && this.activePlayer === player;
    if (isActiveTurn) {
      if (this.phase === 'playing' && this.pendingEffect && ['draw2', 'draw3', 'joker'].includes(this.pendingEffect.kind)) {
        return false;
      }
      if (rank === 8) return true;
      return rank === this.topCard?.rank || cards.some(c => c.suit === this.currentSuit);
    }

    // Fast same-number interrupts. Self-stacking is the new exception, but
    // only during the short reaction window immediately after that player's
    // own play. Once the window closes, the previous actor cannot act again.
    if (!['reaction', 'playing', 'afterDraw', 'penalty'].includes(this.phase)) return false;
    if (player === this.lastActor && this.phase !== 'reaction') return false;
    if (this.lastPlay?.cards?.[0]?.joker) return false;
    if (this.phase === 'penalty' && !this.isPenaltyStack(player, cards)) return false;
    if (this.pendingEffect?.kind === 'draw2' && !this.isPenaltyStack(player, cards)) return false;
    if (this.pendingEffect?.kind === 'draw3' && !this.isPenaltyStack(player, cards)) return false;
    return rank === this.topCard?.rank;
  }

  canPlaySingle(player, cardId) { return this.canPlayGroup(player, [cardId]); }

  // A card may be a valid starting tap even when it is not legal alone,
  // provided another card of the same rank makes the complete group legal.
  canStartGroup(player, cardId) {
    if (this.canPlaySingle(player, cardId)) return true;
    const hand = this.players[player]?.hand || [];
    const first = hand.find(c => c.id === cardId);
    if (!first || first.joker) return false;
    return hand.some(other => other.id !== cardId && !other.joker &&
      other.rank === first.rank && this.canPlayGroup(player, [cardId, other.id]));
  }

  playableIds(player) {
    const hand = this.players[player].hand;
    return hand.filter(c => this.canStartGroup(player, c.id)).map(c => c.id);
  }

  canAddToGroup(player, selectedIds, nextId) {
    const first = this.players[player].hand.find(c => c.id === selectedIds[0]);
    const next = this.players[player].hand.find(c => c.id === nextId);
    if (!first || !next || first.joker || next.joker || first.rank !== next.rank) return false;
    return this.canPlayGroup(player, [...selectedIds, nextId]);
  }

  play(player, cardIds, chosenSuit = null) {
    if (this.phase === 'finished') throw new RuleError('この試合は終了しています。');
    if (!this.players[player]) throw new RuleError('プレイヤーが見つかりません。');
    if (!this.canPlayGroup(player, cardIds)) throw new RuleError('そのカードは今は出せません。');
    let cards = cardIds.map(id => this.players[player].hand.find(c => c.id === id));

    if (cards.length > 1 && this.currentSuit) {
      const matching = cards.filter(c => c.suit === this.currentSuit);
      const other = cards.filter(c => c.suit !== this.currentSuit);
      if (matching.length && other.length) cards = [...matching, ...other];
    }
    const isOpening = this.phase === 'opening';
    const previousActor = this.lastActor;
    const isTurnAction = !isOpening && ['playing', 'afterDraw'].includes(this.phase) && player === this.activePlayer;
    const isInterrupt = !isOpening && !isTurnAction;
    for (const card of cards) {
      const index = this.players[player].hand.findIndex(c => c.id === card.id);
      this.players[player].hand.splice(index, 1);
      this.discardPile.push(card);
    }
    this.sortHand(this.players[player].hand);
    const top = cards[cards.length - 1];
    const prevEffect = this.pendingEffect;
    this.topCard = top;
    this.lastActor = player;
    this.lastPlay = { player, cards: [...cards], rank: top.rank, isOpening };
    this.activePlayer = this.next(player);
    this.pendingTarget = null;
    this.pendingSuitPlayer = null;
    this.turnNumber++;

    if (top.joker) {
      this.currentSuit = chosenSuit;
      this.pendingEffect = { kind: 'joker', count: 1 };
      if (!SUITS.includes(chosenSuit)) {
        this.pendingSuitPlayer = player;
      }
    } else if (top.rank === 8) {
      this.currentSuit = SUITS.includes(chosenSuit) ? chosenSuit : null;
      this.pendingEffect = { kind: 'suit', count: cards.length };
      if (!this.currentSuit) this.pendingSuitPlayer = player;
    } else {
      this.currentSuit = top.suit;
      if (top.rank === 1) this.pendingEffect = { kind: 'skip', count: cards.length };
      else if (top.rank === 2) this.pendingEffect = { kind: 'draw2', count: (prevEffect?.kind === 'draw2' ? prevEffect.count : 0) + cards.length };
      else if (top.rank === 3 && this.config.threeEnabled) this.pendingEffect = { kind: 'draw3', count: (prevEffect?.kind === 'draw3' ? prevEffect.count : 0) + cards.length };
      else if (top.rank === 9) this.pendingEffect = { kind: 'reverse', count: cards.length };
      else this.pendingEffect = { kind: 'normal', count: 0 };
    }

    this.phase = 'reaction';
    this.dobonCandidates = this.getDobonCandidates();
    this.log('play', {
      player, cards: cards.map(c => c.label), top: top.label,
      interrupt: isInterrupt, selfStack: player === previousActor,
      effect: this.pendingEffect.kind,
    });
    if (top.joker) {
      // A human chooses the suit explicitly; a CPU can choose it at the same
      // time as the play, after which the draw-four penalty starts directly.
      if (!SUITS.includes(chosenSuit)) this.pendingSuitPlayer = player;
      else { this.pendingTarget = this.next(player); this.phase = 'penalty'; }
    }
    return true;
  }

  chooseSuit(player, suit) {
    if (player !== this.pendingSuitPlayer || !SUITS.includes(suit)) throw new RuleError('マークを選択できる状態ではありません。');
    this.currentSuit = suit;
    this.pendingSuitPlayer = null;
    this.log('suit', { player, suit });
    if (this.pendingEffect?.kind === 'joker') {
      this.pendingTarget = this.next(player);
      this.phase = 'penalty';
      this.log('joker_target', { player: this.pendingTarget });
    } else {
      this.closeReactionWindow();
    }
  }

  declareDobon(player) {
    if (!['opening', 'reaction', 'playing', 'afterDraw', 'penalty'].includes(this.phase)) throw new RuleError('今はドボンできません。');
    if (!this.canDobon(player)) throw new RuleError('その手札ではドボンできません。');
    const target = this.lastActor;
    const claimantCards = [...this.players[player].hand];
    this.players[player].hand.length = 0;
    this.discardPile.push(...claimantCards);
    const targetHand = [...this.players[target].hand];
    const returned = canDobonWithHand(targetHand, this.lastPlay.rank);
    if (returned) {
      this.players[target].hand.length = 0;
      this.discardPile.push(...targetHand);
      this.result = {
        reason: 'dobon_return', winner: target,
        scoreChanges: { [target]: 2, [player]: -2 },
        returned: true, claimant: player, target,
      };
      this.log('dobon_return', { player: target, against: player, cards: targetHand.map(c => c.label) });
    } else {
      this.result = {
        reason: 'dobon', winner: player,
        scoreChanges: { [player]: 1, [target]: -1 },
        returned: false, claimant: player, target,
      };
      this.log('dobon', { player, target, rank: this.lastPlay.rank, cards: claimantCards.map(c => c.label) });
    }
    this.phase = 'finished';
    this.activePlayer = null;
    return this.result;
  }

  closeReactionWindow() {
    if (this.phase !== 'reaction') return;
    if (this.pendingSuitPlayer !== null) return;
    if (this.result) return;
    this.dobonCandidates = [];
    const actor = this.lastActor;
    const effect = this.pendingEffect || { kind: 'normal', count: 0 };
    if (effect.kind === 'skip') {
      this.pendingEffect = null;
      let current = actor;
      for (let i = 0; i < effect.count + 1; i++) current = this.next(current);
      this.activePlayer = current;
      this.phase = 'playing';
    } else if (effect.kind === 'draw2' || effect.kind === 'draw3' || effect.kind === 'joker') {
      this.pendingTarget = this.next(actor);
      this.phase = 'penalty';
    } else if (effect.kind === 'reverse') {
      this.pendingEffect = null;
      if (effect.count % 2 === 1) this.direction *= -1;
      this.activePlayer = this.playerCount === 2 ? actor : this.next(actor);
      this.phase = 'playing';
    } else {
      this.pendingEffect = null;
      this.activePlayer = this.next(actor);
      this.phase = 'playing';
    }
    this.log('effect_resolved', { kind: effect.kind, activePlayer: this.activePlayer, pendingTarget: this.pendingTarget });
  }

  drawOne(player) {
    if (this.phase !== 'playing' || player !== this.activePlayer) throw new RuleError('今はこのプレイヤーの通常ドローではありません。');
    if (!this.drawPile.length) {
      this.finishNoScore('山札がなくなりました');
      return;
    }
    const card = this.drawPile.pop();
    this.players[player].hand.push(card);
    this.sortHand(this.players[player].hand);
    this.phase = 'afterDraw';
    this.log('draw', { player, count: 1, cards: [card.label] });
    return card;
  }

  finishTurn(player) {
    if (this.phase !== 'afterDraw' || player !== this.activePlayer) throw new RuleError('手番を終了できる状態ではありません。');
    this.activePlayer = this.next(player);
    this.phase = 'playing';
    this.log('turn_end', { player });
  }

  takePenalty(player) {
    if (this.phase !== 'penalty' || player !== this.pendingTarget) throw new RuleError('このプレイヤーはドロー対象ではありません。');
    const effect = this.pendingEffect;
    const amount = effect.kind === 'draw2' ? 2 ** effect.count : effect.kind === 'draw3' ? 3 * effect.count : 4;
    const drawn = [];
    while (drawn.length < amount && this.drawPile.length) drawn.push(this.drawPile.pop());
    this.players[player].hand.push(...drawn);
    this.sortHand(this.players[player].hand);
    this.log('penalty_draw', { player, amount: drawn.length, required: amount, kind: effect.kind });
    if (drawn.length < amount) {
      this.finishNoScore(`${this.players[player].name}のドロー中に山札がなくなりました`);
      return;
    }
    this.pendingEffect = null;
    this.pendingTarget = null;
    if (effect.kind === 'joker' && this.players[player].hand.some(c => c.joker)) {
      this.pendingTarget = player;
      this.phase = 'jokerOffer';
      return;
    }
    if (effect.kind === 'draw3') this.activePlayer = this.config.threeSkipAfterDraw ? this.next(player) : player;
    else this.activePlayer = this.next(player);
    this.phase = 'playing';
  }

  playDrawnJoker(player, cardId, suit = null) {
    if (this.phase !== 'jokerOffer' || player !== this.pendingTarget) throw new RuleError('Jokerを選べる状態ではありません。');
    const card = this.players[player].hand.find(c => c.id === cardId && c.joker);
    if (!card) throw new RuleError('手札にJokerがありません。');
    this.players[player].hand.splice(this.players[player].hand.indexOf(card), 1);
    this.discardPile.push(card);
    this.topCard = card;
    this.lastActor = player;
    this.lastPlay = { player, cards: [card], rank: null, isOpening: false };
    this.currentSuit = SUITS.includes(suit) ? suit : null;
    this.pendingEffect = { kind: 'joker', count: 1 };
    this.pendingTarget = null;
    this.pendingSuitPlayer = SUITS.includes(suit) ? null : player;
    this.phase = SUITS.includes(suit) ? 'penalty' : 'reaction';
    if (SUITS.includes(suit)) this.pendingTarget = this.next(player);
    this.log('play_joker_after_draw', { player, suit: this.currentSuit });
  }

  declineJoker(player) {
    if (this.phase !== 'jokerOffer' || player !== this.pendingTarget) throw new RuleError('今はJokerを見送れません。');
    this.activePlayer = this.next(player);
    this.pendingTarget = null;
    this.phase = 'playing';
    this.log('joker_declined', { player });
  }

  finishNoScore(reason) {
    this.result = { reason: 'deck_exhausted', winner: null, scoreChanges: {}, returned: false, detail: reason };
    this.phase = 'finished';
    this.activePlayer = null;
    this.log('deck_exhausted', { reason });
  }

  getHumanActions() {
    const player = 0;
    const hand = this.players[0].hand;
    const canDraw = this.phase === 'playing' && this.activePlayer === 0;
    const canFinish = this.phase === 'afterDraw' && this.activePlayer === 0;
    const canPenalty = this.phase === 'penalty' && this.pendingTarget === 0;
    const canOffer = this.phase === 'jokerOffer' && this.pendingTarget === 0;
    return {
      playable: hand.filter(c => this.canStartGroup(0, c.id)).map(c => c.id),
      canDraw, canFinish, canPenalty, canOffer,
      canDobon: this.canDobon(0),
      chooseSuit: this.pendingSuitPlayer === 0,
      phase: this.phase,
    };
  }

  // Simple rule-aware CPU. Reaction decisions are scheduled by the UI so that
  // reaction speed can be tuned independently from the card rules.
  chooseAIAction(player) {
    const p = this.players[player];
    if (!p || p.human || this.phase === 'finished') return null;
    if (this.canDobon(player)) return { type: 'dobon' };
    if (this.pendingSuitPlayer === player) {
      // When choosing a suit after an 8, the player may still self-stack
      // another 8 during the reaction window. A Joker locks all other moves.
      const selfStack = this.pendingEffect?.kind === 'suit' ? this.interruptGroupFor(player) : null;
      if (selfStack) return { type: 'play', ids: selfStack.map(c => c.id), suit: sampleSuitAfterPlay(p.hand, selfStack) };
      return { type: 'suit', suit: sampleSuit(p.hand) };
    }

    if (this.phase === 'opening') {
      if (!this.openingCandidates.includes(player)) return null;
      const group = p.hand.filter(c => !c.joker && c.rank === this.topCard.rank);
      if (!group.length) return null;
      const chosen = group.length >= p.hand.length ? group.slice(0, -1) : group;
      return chosen.length ? { type: 'play', ids: chosen.map(c => c.id), suit: null } : null;
    }

    if (this.phase === 'penalty' && player === this.pendingTarget) {
      const stack = this.interruptGroupFor(player);
      if (stack) return { type: 'play', ids: stack.map(c => c.id), suit: null };
      return { type: 'penalty' };
    }
    if (this.phase === 'jokerOffer' && player === this.pendingTarget) {
      const joker = p.hand.find(c => c.joker);
      return joker ? { type: 'drawnJoker', id: joker.id, suit: sampleSuit(p.hand) } : { type: 'declineJoker' };
    }

    const canTakeTurn = ['playing', 'afterDraw'].includes(this.phase) && this.activePlayer === player;
    if (canTakeTurn) {
      const group = this.normalTurnGroup(player);
      if (group) return { type: 'play', ids: group.map(c => c.id), suit: group[0].rank === 8 ? sampleSuitAfterPlay(p.hand, group) : null };
      if (this.phase === 'playing') return { type: 'draw' };
      return { type: 'finish' };
    }

    if (['reaction', 'playing', 'afterDraw', 'penalty'].includes(this.phase)) {
      const group = this.interruptGroupFor(player);
      if (group) return { type: 'play', ids: group.map(c => c.id), suit: group[0].rank === 8 ? sampleSuitAfterPlay(p.hand, group) : null };
    }
    return null;
  }

  normalTurnGroup(player) {
    const p = this.players[player];
    const groups = new Map();
    for (const c of p.hand) {
      const key = c.joker ? 'joker' : String(c.rank);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(c);
    }
    const choices = [];
    for (const group of groups.values()) {
      if (group[0].joker) {
        if (this.canPlayGroup(player, [group[0].id])) choices.push([group[0]]);
        continue;
      }
      const usable = group.length >= p.hand.length ? group.slice(0, -1) : group;
      if (!usable.length) continue;
      if (usable.length > 1 && this.canPlayGroup(player, usable.map(c => c.id))) choices.push(usable);
      if (this.canPlayGroup(player, [usable[0].id])) choices.push([usable[0]]);
    }
    if (!choices.length) return null;
    choices.sort((a, b) => {
      const score = cards => cards.length * 2 + ([1, 2, 3, 8, 9].includes(cards[0].rank) ? 3 : 0) + (cards[0].joker ? 5 : 0);
      return score(b) - score(a);
    });
    return choices[0];
  }

  interruptGroupFor(player) {
    const p = this.players[player];
    if (!this.lastPlay || this.lastPlay.rank === null || this.lastPlay.cards[0]?.joker) return null;
    const rank = this.pendingEffect?.kind === 'draw2' ? 2 : this.pendingEffect?.kind === 'draw3' ? 3 : this.topCard.rank;
    if (this.pendingEffect?.kind === 'joker') return null;
    const group = p.hand.filter(c => !c.joker && c.rank === rank);
    if (!group.length || group.length >= p.hand.length) return null;
    return this.canPlayGroup(player, group.map(c => c.id)) ? group : null;
  }
}
