// Ejecutar: node test/game.test.js [rondas]
// Juega con la estrategia recomendada y verifica pagos/contabilidad y que la ventaja de la casa sea razonable.
const { Game } = require('../js/game.js');

const rounds = parseInt(process.argv[2], 10) || 200000;
const g = new Game();
g.bankroll = 1e9;
let fails = 0;
let totalNet = 0, totalWager = 0;
const seenRes = {};

for (let i = 0; i < rounds; i++) {
  g.phase === 'settled' && g.nextRound();
  g.bet = 0;
  g.addChip(25);
  const before = g.bankroll;
  g.deal();
  if (g.phase === 'insurance') g.takeInsurance(false);
  let guard = 0;
  while (g.phase === 'player' && guard++ < 50) {
    const A = g.advice();
    g.act(A.best);
  }
  if (g.phase !== 'settled') { fails++; console.log('ronda no terminó', g.phase); break; }
  const net = g.bankroll - before;
  if (Math.abs(net - g.roundSummary.net) > 1e-9) { fails++; console.log('net inconsistente', net, g.roundSummary.net); break; }
  for (const h of g.hands) seenRes[h.result] = (seenRes[h.result] || 0) + 1;
  totalNet += net; totalWager += g.wagered;
}
const edge = totalNet / totalWager;
console.log('resultados:', seenRes);
console.log('rondas', rounds, ' neto/apostado = ' + (edge * 100).toFixed(2) + '%  (esperado ≈ −0.4%, error típico ≈ ±0.3%)');
if (edge < -0.02 || edge > 0.015) { fails++; console.log('Ventaja de la casa fuera de rango'); }

// Casos deterministas de pago
function scripted(playerCards, dealerCards, actions, extra) {
  const x = new Game();
  x.bankroll = 1000; x.bet = 100;
  const Eng = require('../js/engine.js');
  const mk = (s) => s.map(r => ({ rank: r, suit: '♠' }));
  const order = mk([playerCards[0], dealerCards[0], playerCards[1], dealerCards[1]].concat(extra || []));
  x.shoe.cards = order.reverse();
  x.shoe.cards.unshift(...Array(200).fill(0).map(() => ({ rank: '2', suit: '♠' })));
  x.deal();
  return x;
}
let t = scripted(['A', 'K'], ['9', '7'], []);
if (t.bankroll !== 1150 + 0 && t.bankroll !== 1150) { fails++; console.log('BJ 3:2 mal', t.bankroll); }
t = scripted(['10', '6'], ['10', '7'], [], ['K']);
t.act('hit');
if (t.hands[0].result !== 'lose' || t.bankroll !== 900) { fails++; console.log('bust mal', t.bankroll, t.hands[0].result); }
t = scripted(['5', '6'], ['10', '7'], [], ['9']);
t.act('double');
if (t.bankroll !== 1200) { fails++; console.log('double mal', t.bankroll); }
t = scripted(['8', '8'], ['10', '6'], [], ['3', '10', '8', '10']);
t.act('split');
if (t.hands.length !== 2) { fails++; console.log('split mal', t.hands.length); }
t = scripted(['10', '6'], ['A', '10'], []);
if (t.phase !== 'insurance') { fails++; console.log('esperaba insurance'); }
t.takeInsurance(true);
if (t.bankroll !== 1000 - 100 + 0 + 0 && t.bankroll !== 1000) { /* dealer BJ: pierde mano 100, seguro 50 -> gana 100 => 1000-100-50+150 = 1000 */ fails++; console.log('seguro mal', t.bankroll); }
t = scripted(['10', '6'], ['10', '9'], []);
t.act('surrender');
if (t.bankroll !== 950) { fails++; console.log('surrender mal', t.bankroll); }

// Dealer con 10 visible y As oculto: no se revisa; se revela al final
t = scripted(['10', '9'], ['K', 'A'], []);
if (t.phase !== 'player' || !t.dealer.hidden) { fails++; console.log('10 visible: no debe revisar la carta oculta', t.phase); }
t.act('stand');
if (t.phase !== 'settled' || t.hands[0].result !== 'lose' || t.bankroll !== 900) { fails++; console.log('10 visible + As oculto mal', t.bankroll); }
t = scripted(['A', 'K'], ['K', 'A'], []);
if (t.phase !== 'settled' || t.bankroll !== 1000) { fails++; console.log('BJ vs BJ debe empatar', t.bankroll); }

// Split de Ases: cada mano espera su carta y puede doblar
t = scripted(['A', 'A'], ['6', '10'], [], ['9', '10']);
t.act('split');
if (t.hands.length !== 2 || t.hands.some(h => h.cards.length !== 1) || t.phase !== 'player') { fails++; console.log('split A: manos deben esperar su carta'); }
if (!t.allowed().includes('double') || t.allowed().includes('hit') || t.allowed().includes('split')) { fails++; console.log('split A: acciones mal', t.allowed()); }
t.act('double'); t.act('stand');
// mano1 A+9=20 doblada (200), mano2 A+10=21 (100); dealer 16 + '2' = 18; ambas ganan: 1000-100-100-100+400+200
if (t.phase !== 'settled' || t.bankroll !== 1300) { fails++; console.log('split A + double mal', t.phase, t.bankroll); }

// Dos manos simultáneas: ambas se apuestan, se juegan y se pagan contra un dealer
{
  const x = new Game();
  x.bankroll = 1000;
  x.setSpots(2);
  x.bet = 0; x.addChip(100);
  const mk = (s) => s.map(r => ({ rank: r, suit: '♠' }));
  // orden: mano1, mano2, dealer up, mano1, mano2, dealer oculta, + extras
  x.shoe.cards = mk(['10', '10', '9', '10', '8', '7']).reverse();
  x.shoe.cards.unshift(...Array(200).fill(0).map(() => ({ rank: '2', suit: '♠' })));
  x.deal();
  if (x.hands.length !== 2 || x.bankroll !== 800) { fails++; console.log('2 manos: reparto mal', x.hands.length, x.bankroll); }
  x.act('stand'); x.act('stand');
  // dealer 9+7=16 pide '2' => 18; mano1 20 gana, mano2 18 empata
  if (x.phase !== 'settled' || x.hands[0].result !== 'win' || x.hands[1].result !== 'push' || x.bankroll !== 1100) {
    fails++; console.log('2 manos: pago mal', x.phase, x.hands.map(h => h.result), x.bankroll);
  }
}

// Conteo: el desglose de la ronda cuadra con el running count y la oculta se cuenta al voltearse
{
  const Eng = require('../js/engine.js');
  const x = new Game();
  x.bankroll = 1000;
  x.shoe.runningCount = 2;
  x.bet = 0; x.addChip(25);
  const mk = (s) => s.map(r => ({ rank: r, suit: '♠' }));
  // mano 10,6 · dealer 5 (visible) y K (oculta) · pide 2
  x.shoe.cards = mk(['10', '5', '6', 'K', '2']).reverse();
  x.shoe.cards.unshift(...Array(200).fill(0).map(() => ({ rank: '7', suit: '♠' })));
  x.deal();
  if (x.startCount !== 2 || x.seen.length !== 3 || x.runningCount !== 2 + (-1 + 1 + 1)) {
    fails++; console.log('conteo: reparto mal', x.startCount, x.seen.length, x.runningCount);
  }
  x.act('hit'); // 18
  x.act('stand');
  const sum = x.seen.reduce((s, c) => s + Eng.hiLo(c), 0);
  if (x.phase !== 'settled' || x.runningCount !== x.startCount + sum || x.seen.length !== x.hands[0].cards.length + x.dealer.cards.length) {
    fails++; console.log('conteo: desglose mal', x.runningCount, x.startCount, sum, x.seen.length);
  }
  if (!x.checkCount(x.runningCount) || x.checkCount(x.runningCount + 1) || x.stats.countChecks !== 2 || x.stats.countCorrect !== 1) {
    fails++; console.log('conteo: comprobación mal', x.stats.countChecks, x.stats.countCorrect);
  }
  x.nextRound();
  x.shoe.runningCount = 30; // TC muy alto -> 8 unidades = $80
  if (x.suggestedBet().amount !== 80 || !x.setBet(x.suggestedBet().amount) || x.bet !== 80) {
    fails++; console.log('conteo: apuesta sugerida mal', x.suggestedBet(), x.bet);
  }
  x.bankroll = 30; // la sugerencia no puede pasar de la banca
  if (x.suggestedBet().amount !== 30) { fails++; console.log('conteo: sugerencia sobre la banca', x.suggestedBet()); }
}

// Dealer paso a paso: una carta por llamada y liquida al terminar
{
  const x = new Game();
  x.stepDealer = true; x.bankroll = 1000; x.bet = 0; x.addChip(100);
  const mk = (s) => s.map(r => ({ rank: r, suit: '♠' }));
  x.shoe.cards = mk(['10', '5', '9', '6', '3', '4']).reverse(); // dealer 5+6=11, luego 3 (14), 4 (18)
  x.shoe.cards.unshift(...Array(200).fill(0).map(() => ({ rank: '2', suit: '♠' })));
  x.deal();
  x.act('stand');
  if (x.phase !== 'dealer' || x.dealer.cards.length !== 2) { fails++; console.log('paso a paso: debe esperar', x.phase, x.dealer.cards.length); }
  x.dealerStep();
  if (x.phase !== 'dealer' || x.dealer.cards.length !== 3) { fails++; console.log('paso a paso: 1 carta por paso', x.dealer.cards.length); }
  x.dealerStep();
  if (x.phase !== 'settled' || x.dealer.cards.length !== 4 || x.hands[0].result !== 'win' || x.bankroll !== 1100) { fails++; console.log('paso a paso: cierre mal', x.phase, x.bankroll); }
}

// Apuestas laterales: Pares perfectos y Royal Match
function sideRound(cards, suits, side) {
  const x = new Game();
  x.bankroll = 1000; x.side = side; x.bet = 0; x.addChip(100);
  const c = (r, su) => ({ rank: r, suit: su });
  // orden: mano1, dealer up, mano1, dealer oculta
  x.shoe.cards = [c(cards[0], suits[0]), c('9', '♠'), c(cards[1], suits[1]), c('7', '♠')].reverse();
  x.shoe.cards.unshift(...Array(200).fill(0).map(() => ({ rank: '2', suit: '♠' })));
  x.deal();
  return x;
}
let sd = sideRound(['8', '8'], ['♠', '♠'], { pairs: 10, royal: 0 });
if (sd.sideResults[0].hit !== 'perfect' || sd.bankroll !== 1000 - 100 - 10 + 10 * 26) { fails++; console.log('par perfecto mal', sd.bankroll); }
sd = sideRound(['8', '8'], ['♥', '♦'], { pairs: 10, royal: 0 });
if (sd.sideResults[0].hit !== 'colored' || sd.bankroll !== 1000 - 110 + 130) { fails++; console.log('par color mal', sd.bankroll); }
sd = sideRound(['8', '8'], ['♥', '♠'], { pairs: 10, royal: 0 });
if (sd.sideResults[0].hit !== 'mixed' || sd.bankroll !== 1000 - 110 + 70) { fails++; console.log('par mixto mal', sd.bankroll); }
sd = sideRound(['K', 'Q'], ['♥', '♥'], { pairs: 0, royal: 10 });
if (sd.sideResults[0].hit !== 'royal' || sd.bankroll !== 1000 - 110 + 260) { fails++; console.log('royal mal', sd.bankroll); }
sd = sideRound(['5', '9'], ['♣', '♣'], { pairs: 0, royal: 10 });
if (sd.sideResults[0].hit !== 'suited' || sd.bankroll !== 1000 - 110 + 35) { fails++; console.log('mismo palo mal', sd.bankroll); }
sd = sideRound(['5', '9'], ['♣', '♦'], { pairs: 10, royal: 10 });
if (sd.sideResults.length !== 2 || sd.sideResults.some(r => r.hit) || sd.bankroll !== 1000 - 120) { fails++; console.log('laterales perdidas mal', sd.bankroll); }
sd.act('stand');
if (Math.abs(sd.roundSummary.net - (sd.bankroll - 1000)) > 1e-9) { fails++; console.log('net con laterales inconsistente', sd.roundSummary.net, sd.bankroll); }
{
  const x = new Game(); x.bankroll = 100;
  x.setSide('pairs', 50); x.bet = 0;
  if (x.addChip(100) || x.addChip(25) !== true || x.bet !== 25) { fails++; console.log('límite de banca con laterales mal'); }
  if (x.setSide('royal', 50)) { fails++; console.log('lateral no debe exceder la banca'); }
}

console.log(fails === 0 ? 'OK' : fails + ' fallo(s)');
process.exit(fails === 0 ? 0 : 1);
