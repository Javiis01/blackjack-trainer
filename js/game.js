/* Lógica de la ronda: apuestas, acciones, pagos y feedback del asesor. Sin DOM. */
(function (root) {
  'use strict';

  const E = typeof require !== 'undefined' && typeof module !== 'undefined' ? require('./engine.js') : root.Engine;
  const S = typeof require !== 'undefined' && typeof module !== 'undefined' ? require('./strategy.js') : root.Strategy;

  const MIN_BET = 5;
  const MAX_BET = 5000;
  const START_BANK = 1000;
  const EPS = 0.01; // diferencias de EV menores a esto no cuentan como error
  const MAX_HANDS = 4;
  const MAX_SPOTS = 2; // manos iniciales simultáneas
  const BET_UNIT = 10; // unidad de apuesta para la sugerencia del conteo
  const SIDE_STEPS = [0, 5, 10, 25, 50]; // importes que recorre el botón de cada apuesta lateral

  // Apuestas laterales sobre las 2 primeras cartas de la primera mano (pagos habituales de casino, 6 mazos)
  const PAIRS_PAY = { perfect: 25, colored: 12, mixed: 6 }; // Pares Perfectos (Perfect Pairs)
  const ROYAL_PAY = { royal: 25, suited: 2.5 };             // Royal Match: K y Q del mismo palo / mismo palo
  const SIDE_NAMES = { pairs: 'Pares perfectos', royal: 'Royal Match' };

  function pairsKind(a, b) {
    if (a.rank !== b.rank) return null;
    if (a.suit === b.suit) return 'perfect';
    return E.isRed(a) === E.isRed(b) ? 'colored' : 'mixed';
  }
  function royalKind(a, b) {
    if (a.suit !== b.suit) return null;
    const kq = (a.rank === 'K' && b.rank === 'Q') || (a.rank === 'Q' && b.rank === 'K');
    return kq ? 'royal' : 'suited';
  }

  function newStats() {
    return {
      rounds: 0, wins: 0, losses: 0, pushes: 0, blackjacks: 0, net: 0, wagered: 0,
      decisions: 0, correct: 0, evLost: 0, moneyLost: 0, errors: [], peak: START_BANK,
      countChecks: 0, countCorrect: 0
    };
  }

  class Game {
    constructor(saved) {
      this.shoe = new E.Shoe(6, 0.75);
      this.bankroll = START_BANK;
      this.stats = newStats();
      this.lastBet = 0;
      this.spots = 1; // número de manos que se apuestan/juegan a la vez
      this.countAssist = false; // si true, el seguro se evalúa con el true count
      this.stepDealer = false;  // si true, el dealer saca sus cartas de una en una (dealerStep)
      this.side = { pairs: 0, royal: 0 }; // apuestas laterales (persisten entre rondas)
      if (saved) this.load(saved);
      this.resetRound();
    }

    resetRound() {
      this.phase = 'betting';
      this.bet = 0;
      this.hands = [];
      this.active = 0;
      this.dealer = { cards: [], hidden: false };
      this.insuranceBet = 0;
      this.sideResults = []; // resultado de las apuestas laterales de la ronda
      this.sidePayout = 0;
      this.wagered = 0;
      this.feedback = null;
      this.roundSummary = null;
      this.shuffled = false;
      this.seen = []; // cartas que se hicieron visibles en esta ronda (desglose del conteo)
      this.startCount = this.shoe.runningCount;
    }

    serialize() {
      return { bankroll: this.bankroll, stats: this.stats, lastBet: this.lastBet, spots: this.spots, side: this.side };
    }
    load(s) {
      if (typeof s.bankroll === 'number') this.bankroll = s.bankroll;
      if (s.stats) this.stats = Object.assign(newStats(), s.stats);
      if (typeof s.lastBet === 'number') this.lastBet = s.lastBet;
      if (s.spots === 1 || s.spots === 2) this.spots = s.spots;
      if (s.side && SIDE_STEPS.indexOf(s.side.pairs) !== -1 && SIDE_STEPS.indexOf(s.side.royal) !== -1) this.side = { pairs: s.side.pairs, royal: s.side.royal };
      if (this.bankroll < MIN_BET * this.spots) this.spots = 1;
      if (this.bankroll < this.sideTotal + MIN_BET * this.spots) this.side = { pairs: 0, royal: 0 };
    }
    rebuy() { // nueva banca sin borrar estadísticas
      if (this.phase !== 'betting' || this.bankroll >= MIN_BET) return false;
      this.bankroll = START_BANK;
      this.bet = 0;
      this.side = { pairs: 0, royal: 0 };
      return true;
    }
    resetAll() {
      this.bankroll = START_BANK;
      this.side = { pairs: 0, royal: 0 };
      this.stats = newStats();
      this.lastBet = 0;
      this.shoe.shuffle();
      this.resetRound();
    }

    /* ---------- Apuestas ---------- */
    get sideTotal() { return this.side.pairs + this.side.royal; }
    setSide(kind, amount) { // apuesta lateral: importe fijo de SIDE_STEPS, solo antes de repartir
      if (this.phase !== 'betting' || !(kind in this.side) || SIDE_STEPS.indexOf(amount) === -1) return false;
      if (amount - this.side[kind] + this.sideTotal + this.bet * this.spots > this.bankroll) return false;
      this.side[kind] = amount;
      return true;
    }
    cycleSide(kind) { // 0 → 5 → 10 → 25 → 50 → 0 (salta lo que no alcance la banca)
      if (this.phase !== 'betting' || !(kind in this.side)) return false;
      const i = SIDE_STEPS.indexOf(this.side[kind]);
      for (let k = 1; k <= SIDE_STEPS.length; k++) {
        if (this.setSide(kind, SIDE_STEPS[(i + k) % SIDE_STEPS.length])) return true;
      }
      return false;
    }
    setSpots(n) { // 1 o 2 manos simultáneas; la apuesta es por mano
      if (this.phase !== 'betting' || n < 1 || n > MAX_SPOTS || this.bankroll < MIN_BET * n + this.sideTotal) return false;
      this.spots = n;
      if (this.bet * n + this.sideTotal > this.bankroll) this.bet = 0;
      return true;
    }
    addChip(v) {
      if (this.phase !== 'betting') return false;
      if ((this.bet + v) * this.spots + this.sideTotal > this.bankroll || this.bet + v > MAX_BET) return false;
      this.bet += v;
      return true;
    }
    clearBet() { if (this.phase === 'betting') this.bet = 0; }
    setBet(v) {
      if (this.phase !== 'betting' || v < MIN_BET || v > MAX_BET || v * this.spots + this.sideTotal > this.bankroll) return false;
      this.bet = v;
      return true;
    }
    rebet() {
      if (this.phase !== 'betting') return false;
      if (this.lastBet >= MIN_BET && this.lastBet * this.spots + this.sideTotal <= this.bankroll) { this.bet = this.lastBet; return true; }
      return false;
    }

    /* ---------- Helpers ---------- */
    static values(hand) { return hand.cards.map(E.cardValue); }
    static total(cards) {
      const v = cards.map(E.cardValue);
      const hard = v.reduce((s, x) => s + x, 0);
      const ace = v.indexOf(1) !== -1;
      return { total: S.totalOf(hard, ace), soft: S.isSoft(hard, ace), hard, bust: hard > 21 };
    }
    get upValue() { return E.cardValue(this.dealer.cards[0]); }
    get current() { return this.hands[this.active]; }
    get runningCount() { return this.shoe.runningCount; }
    get trueCount() { return this.shoe.trueCount(this.dealer.hidden ? 1 : 0); }

    see(c) { this.shoe.see(c); this.seen.push(c); }
    drawVisible() {
      const c = this.shoe.draw();
      this.see(c);
      return c;
    }

    /* ---------- Conteo ---------- */
    countAdvice() { return S.countAdvice(this.trueCount); }
    suggestedBet() { // apuesta por mano según el true count, ajustada a la banca
      const units = this.countAdvice().units;
      const max = Math.min(MAX_BET, Math.floor(Math.max(0, this.bankroll - this.sideTotal) / this.spots / MIN_BET) * MIN_BET);
      return { units, amount: Math.max(MIN_BET, Math.min(units * BET_UNIT, max)) };
    }
    checkCount(guess) { // modo práctica: el jugador dice el running count
      const ok = guess === this.runningCount;
      this.stats.countChecks++;
      if (ok) this.stats.countCorrect++;
      return ok;
    }

    /* ---------- Reparto ---------- */
    deal() {
      if (this.phase !== 'betting') return false;
      if (this.bet < MIN_BET || this.bet * this.spots + this.sideTotal > this.bankroll) return false;
      const bet = this.bet;
      this.resetRound();
      this.bet = bet;
      if (this.shoe.needsShuffle()) { this.shoe.shuffle(); this.shuffled = true; }
      this.startCount = this.shoe.runningCount;
      this.bankroll -= bet * this.spots + this.sideTotal;
      this.lastBet = bet;
      this.wagered = bet * this.spots + this.sideTotal;
      this.hands = [];
      for (let i = 0; i < this.spots; i++) {
        this.hands.push({ cards: [], bet, doubled: false, fromSplit: false, aces: false, done: false, surrendered: false, result: null, payout: 0 });
      }
      this.hands.forEach((h) => h.cards.push(this.drawVisible()));
      this.dealer.cards.push(this.drawVisible());
      this.hands.forEach((h) => h.cards.push(this.drawVisible()));
      this.dealer.cards.push(this.shoe.draw()); // carta oculta (aún no se cuenta)
      this.dealer.hidden = true;
      this.hands.forEach((h) => { h.natural = Game.total(h.cards).total === 21; });
      this.resolveSideBets();
      if (this.upValue === 1) this.phase = 'insurance';
      else this.resolveInitial();
      return true;
    }

    // Las apuestas laterales se pagan en cuanto se reparten las 2 primeras cartas de la mano 1
    resolveSideBets() {
      const [a, b] = this.hands[0].cards;
      const defs = [
        ['pairs', pairsKind(a, b), PAIRS_PAY, { perfect: 'Par perfecto', colored: 'Par del mismo color', mixed: 'Par de distinto color' }],
        ['royal', royalKind(a, b), ROYAL_PAY, { royal: 'Rey y Reina del mismo palo', suited: 'Mismo palo' }]
      ];
      for (const [kind, hit, pay, names] of defs) {
        const stake = this.side[kind];
        if (!stake) continue;
        const win = hit ? stake * (pay[hit] + 1) : 0; // devuelve la apuesta + premio
        this.bankroll += win;
        this.sidePayout += win;
        this.sideResults.push({ kind, name: SIDE_NAMES[kind], stake, hit, label: hit ? names[hit] : null, odds: hit ? pay[hit] : 0, win, net: win - stake });
      }
    }

    get insuranceCost() { return this.hands.reduce((s, h) => s + h.bet, 0) / 2; }

    insuranceDecision() { // evaluación del seguro para mostrar en el asesor
      return S.insuranceAdvice(this.countAssist ? this.trueCount : 0);
    }

    takeInsurance(take) {
      if (this.phase !== 'insurance') return false;
      const adv = this.insuranceDecision();
      const cost = this.insuranceCost;
      if (take && this.bankroll < cost) return false;
      this.recordDecision(take === adv.take, take ? 'Tomar seguro' : 'Rechazar seguro',
        adv.take ? 'Tomar seguro' : 'Rechazar seguro', take === adv.take ? 0 : Math.abs(adv.ev), adv.text, this.wagered);
      if (take) { this.insuranceBet = cost; this.bankroll -= cost; this.wagered += cost; }
      this.resolveInitial();
      return true;
    }

    resolveInitial() {
      const up = this.upValue;
      // Solo se revisa la carta oculta con As visible; con 10/J/Q/K se revela al final de la jugada
      const dealerBJ = up === 1 && Game.total(this.dealer.cards).total === 21;
      if (dealerBJ) {
        this.revealHole();
        return this.settle();
      }
      this.phase = 'player';
      this.active = 0;
      this.hands.forEach((h) => { if (h.natural) h.done = true; });
      this.advance();
    }

    revealHole() {
      if (this.dealer.hidden) { this.dealer.hidden = false; this.see(this.dealer.cards[1]); }
    }

    /* ---------- Asesor ---------- */
    ctxFor(hand) {
      const v = hand.cards.map(E.cardValue);
      return {
        canHit: !hand.aces,
        canDouble: hand.cards.length === 2 && !hand.aces && this.bankroll >= hand.bet,
        canSplit: hand.cards.length === 2 && v[0] === v[1] && this.hands.length < MAX_HANDS && this.bankroll >= hand.bet && !hand.aces,
        canSurrender: !hand.fromSplit && hand.cards.length === 2
      };
    }
    advice() {
      if (this.phase !== 'player') return null;
      const h = this.current;
      if (h.aces && h.cards.length === 1) return S.aceSplitHand(this.upValue, { canDouble: this.bankroll >= h.bet });
      return S.analyze(Game.values(h), this.upValue, this.ctxFor(h));
    }
    allowed() {
      const A = this.advice();
      return A ? Object.keys(A.actions) : [];
    }

    recordDecision(correct, chosenName, bestName, evLoss, text, bet) {
      const st = this.stats;
      st.decisions++;
      if (correct) st.correct++;
      const loss = correct ? 0 : evLoss;
      st.evLost += loss;
      st.moneyLost += loss * bet;
      this.feedback = { correct, chosen: chosenName, best: bestName, evLoss: loss, text };
      if (!correct) {
        st.errors.unshift({ chosen: chosenName, best: bestName, evLoss: loss, text });
        if (st.errors.length > 30) st.errors.pop();
      }
    }

    act(action) {
      if (this.phase !== 'player') return false;
      const hand = this.current;
      const A = this.advice();
      if (!A.actions[action]) return false;
      const loss = A.actions[A.best].ev - A.actions[action].ev;
      const correct = action === A.best || loss <= EPS;
      const handTxt = (A.aceSplit ? 'As dividido' : (A.isPair ? 'Par de ' : (A.soft ? 'Suave ' : 'Duro ')) + (A.isPair ? A.cards[0] : A.total)) + ' vs ' + (A.up === 1 ? 'As' : A.up);
      const chosenName = A.aceSplit && action === 'stand' ? 'Recibir carta' : S.NAMES[action];
      const bestName = A.aceSplit && A.best === 'stand' ? 'Recibir carta' : S.NAMES[A.best];
      this.recordDecision(correct, chosenName, bestName, loss,
        handTxt + ': elegiste ' + chosenName + ', lo óptimo era ' + bestName + ' (cuesta ' + loss.toFixed(3) + ' por unidad).', hand.bet);

      if (A.aceSplit) { // As dividido: recibe una sola carta, opcionalmente doblando antes
        if (action === 'double') { this.bankroll -= hand.bet; this.wagered += hand.bet; hand.bet *= 2; hand.doubled = true; }
        hand.cards.push(this.drawVisible());
        hand.done = true;
        this.advance();
        return true;
      }

      switch (action) {
        case 'hit': {
          hand.cards.push(this.drawVisible());
          const t = Game.total(hand.cards);
          if (t.bust || t.total === 21) hand.done = true;
          break;
        }
        case 'stand':
          hand.done = true;
          break;
        case 'double': {
          this.bankroll -= hand.bet; this.wagered += hand.bet; hand.bet *= 2; hand.doubled = true;
          hand.cards.push(this.drawVisible());
          hand.done = true;
          break;
        }
        case 'surrender':
          hand.surrendered = true; hand.done = true;
          break;
        case 'split': {
          this.bankroll -= hand.bet; this.wagered += hand.bet;
          const second = { cards: [hand.cards.pop()], bet: hand.bet, doubled: false, fromSplit: true, aces: false, done: false, surrendered: false, result: null, payout: 0 };
          hand.fromSplit = true;
          const aces = E.cardValue(hand.cards[0]) === 1;
          if (aces) { hand.aces = true; second.aces = true; }
          this.hands.splice(this.active + 1, 0, second);
          if (!aces) {
            hand.cards.push(this.drawVisible());
            if (Game.total(hand.cards).total === 21) hand.done = true;
          } // con Ases cada mano espera su única carta (se puede doblar antes de recibirla)
          break;
        }
      }
      this.advance();
      return true;
    }

    advance() {
      while (this.phase === 'player') {
        const h = this.current;
        if (h.cards.length === 1 && h.aces) return; // As dividido: espera la decisión del jugador
        if (h.cards.length === 1) { // mano recién dividida que aún no recibió su 2ª carta
          h.cards.push(this.drawVisible());
          if (Game.total(h.cards).total === 21) h.done = true;
        }
        if (!h.done) return;
        if (this.active < this.hands.length - 1) this.active++;
        else { this.dealerTurn(); return; }
      }
    }

    dealerTurn() {
      this.phase = 'dealer';
      this.revealHole();
      this.dealerLive = this.hands.some(h => !h.surrendered && !h.natural && !Game.total(h.cards).bust);
      if (!this.stepDealer) { while (this.dealerNeedsCard()) this.dealer.cards.push(this.drawVisible()); this.settle(); }
      else if (!this.dealerNeedsCard()) this.settle();
    }
    dealerNeedsCard() {
      if (!this.dealerLive) return false;
      const t = Game.total(this.dealer.cards);
      return !(t.total > 17 || (t.total === 17 && !t.soft)); // H17: pide en soft 17
    }
    // Modo paso a paso: saca UNA carta del dealer; al terminar liquida la ronda
    dealerStep() {
      if (this.phase !== 'dealer') return false;
      if (this.dealerNeedsCard()) this.dealer.cards.push(this.drawVisible());
      if (!this.dealerNeedsCard()) this.settle();
      return true;
    }
    dealerFinish() { // saca todas las cartas restantes de golpe
      if (this.phase !== 'dealer') return false;
      while (this.phase === 'dealer') this.dealerStep();
      return true;
    }

    /* ---------- Pagos ---------- */
    settle() {
      const dt = Game.total(this.dealer.cards);
      const dealerBJ = this.dealer.cards.length === 2 && dt.total === 21;
      let payout = 0, wins = 0, losses = 0, pushes = 0, bjs = 0;
      for (const h of this.hands) {
        const pt = Game.total(h.cards);
        let p = 0, res;
        if (h.surrendered) { p = h.bet / 2; res = 'surrender'; }
        else if (pt.bust) { res = 'lose'; }
        else if (h.natural && !h.fromSplit) {
          if (dealerBJ) { p = h.bet; res = 'push'; } else { p = h.bet * 2.5; res = 'blackjack'; }
        }
        else if (dealerBJ) { res = 'lose'; }
        else if (dt.bust) { p = h.bet * 2; res = 'win'; }
        else if (pt.total > dt.total) { p = h.bet * 2; res = 'win'; }
        else if (pt.total === dt.total) { p = h.bet; res = 'push'; }
        else { res = 'lose'; }
        h.result = res; h.payout = p; payout += p;
        if (res === 'win' || res === 'blackjack') wins++;
        else if (res === 'push') pushes++;
        else losses++;
        if (res === 'blackjack') bjs++;
      }
      let insuranceWin = 0;
      if (this.insuranceBet > 0 && dealerBJ) insuranceWin = this.insuranceBet * 3;
      payout += insuranceWin;
      this.bankroll += payout;
      const net = payout + this.sidePayout - this.wagered; // las laterales ya se acreditaron al repartir
      const st = this.stats;
      st.rounds++; st.wins += wins; st.losses += losses; st.pushes += pushes; st.blackjacks += bjs;
      st.net += net; st.wagered += this.wagered;
      if (this.bankroll > st.peak) st.peak = this.bankroll;
      this.roundSummary = { net, dealerBJ, insuranceWin, dealerTotal: dt.total, dealerBust: dt.bust };
      this.phase = 'settled';
    }

    nextRound() {
      if (this.phase !== 'settled') return false;
      const last = this.lastBet;
      this.resetRound();
      if (this.bankroll < MIN_BET * this.spots) this.spots = 1;
      this.lastBet = last;
      return true;
    }
  }

  const api = { Game, MIN_BET, MAX_BET, START_BANK, EPS, MAX_HANDS, MAX_SPOTS, BET_UNIT, SIDE_STEPS, PAIRS_PAY, ROYAL_PAY, SIDE_NAMES };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.GameModule = api;
})(typeof window !== 'undefined' ? window : globalThis);
