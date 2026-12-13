// CPU の思考: 1手読み＋「取られそうな駒」の危険度で評価する軽量 AI
import {
  legalMoves, applyMove, attackMap, pieceValue, VALUE, HAND_TYPES, SIZE,
  inPromoZone, moveCooldown, DROP_COOLDOWN,
} from './rules.js';

export const LEVELS = {
  easy: { label: 'やさしい', delay: [1400, 2400], noise: 4, danger: 0.4 },
  normal: { label: 'ふつう', delay: [500, 1100], noise: 1.2, danger: 0.9 },
  hard: { label: 'つよい', delay: [220, 500], noise: 0.2, danger: 1.0 },
};

function evaluate(board, hands, me) {
  const opp = 1 - me;
  let score = 0;
  for (let i = 0; i < SIZE * SIZE; i++) {
    const p = board[i];
    if (!p) continue;
    const v = p.t === 'K' ? 0 : pieceValue(p);
    score += p.o === me ? v : -v;
  }
  for (const t of HAND_TYPES) score += (hands[me][t] - hands[opp][t]) * VALUE[t] * 0.9;

  const oppAtk = attackMap(board, opp);
  const myAtk = attackMap(board, me);
  let worstDanger = 0;
  let threat = 0;
  for (let i = 0; i < SIZE * SIZE; i++) {
    const p = board[i];
    if (!p) continue;
    if (p.o === me) {
      if (oppAtk.count[i] === 0) continue;
      const v = pieceValue(p);
      // 紐が付いていれば「攻め駒との交換」分だけが損
      const loss = myAtk.count[i] > 0 ? Math.max(0, v - oppAtk.min[i]) : v;
      worstDanger = Math.max(worstDanger, loss);
    } else if (myAtk.count[i] > 0) {
      const v = pieceValue(p);
      const gain = oppAtk.count[i] > 0 ? Math.max(0, v - myAtk.min[i]) : v;
      threat = Math.max(threat, gain);
    }
  }
  return { score, worstDanger, threat };
}

// 盤面で最善と思われる手を返す（なければ null）
export function chooseMove(board, hands, me, level = 'normal', rand = Math.random) {
  const cfg = LEVELS[level] || LEVELS.normal;
  const moves = legalMoves(board, hands, me);
  let best = null;
  let bestScore = -Infinity;
  for (const m of moves) {
    const b = board.slice();
    const h = hands.map((x) => ({ ...x }));
    const res = applyMove(b, h, me, m);
    let s;
    if (res.captured && res.captured.t === 'K') {
      s = 1e6; // 玉が取れるなら必ず取る
    } else {
      const e = evaluate(b, h, me);
      // 危険な駒は次の瞬間取られうる。こちらの脅しは相手が逃げられるので控えめに。
      s = e.score - e.worstDanger * cfg.danger + e.threat * 0.25;
      const ty = Math.floor(m.to / SIZE);
      if (!m.drop && inPromoZone(me, ty)) s += 0.15;
      // 前進ボーナス（歩・銀などが前に出る）
      if (!m.drop) {
        const fy = Math.floor(m.from / SIZE);
        const adv = me === 0 ? fy - ty : ty - fy;
        if (board[m.from].t !== 'K') s += adv * 0.05;
        else s -= 0.3; // 玉はむやみに動かさない
      }
      // 重いクールタイムは少し割り引く
      const cd = m.drop ? DROP_COOLDOWN[m.drop] : moveCooldown(board[m.from]);
      s -= cd / 4000;
    }
    s += (rand() - 0.5) * cfg.noise;
    if (s > bestScore) {
      bestScore = s;
      best = m;
    }
  }
  return best;
}

export function reactionDelay(level, rand = Math.random) {
  const [a, b] = (LEVELS[level] || LEVELS.normal).delay;
  return a + (b - a) * rand();
}
