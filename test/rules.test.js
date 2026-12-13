import test from 'node:test';
import assert from 'node:assert/strict';
import {
  initialBoard, emptyHands, legalMoves, isLegalMove, applyMove, idx, pieceTargets,
  promotionOptions, canDrop, attackMap,
} from '../js/rules.js';
import { Game, START_DELAY } from '../js/game.js';
import { chooseMove } from '../js/ai.js';

test('初期局面の合法手は 30 通り（先手）', () => {
  const b = initialBoard();
  assert.equal(legalMoves(b, emptyHands(), 0).length, 30);
  assert.equal(legalMoves(b, emptyHands(), 1).length, 30);
});

test('先手の飛車は右、角は左', () => {
  const b = initialBoard();
  assert.equal(b[idx(7, 7)].t, 'R');
  assert.equal(b[idx(1, 7)].t, 'B');
  assert.equal(b[idx(1, 1)].t, 'R');
  assert.equal(b[idx(7, 1)].o, 1);
});

test('桂馬は2マス前の左右に跳ぶ', () => {
  const b = new Array(81).fill(null);
  b[idx(4, 4)] = { t: 'N', o: 0, pr: false };
  assert.deepEqual(pieceTargets(b, 4, 4).sort(), [idx(3, 2), idx(5, 2)].sort());
  b[idx(4, 4)] = { t: 'N', o: 1, pr: false };
  assert.deepEqual(pieceTargets(b, 4, 4).sort(), [idx(3, 6), idx(5, 6)].sort());
});

test('龍は斜め1マスにも動ける', () => {
  const b = new Array(81).fill(null);
  b[idx(4, 4)] = { t: 'R', o: 0, pr: true };
  const t = pieceTargets(b, 4, 4);
  assert.ok(t.includes(idx(5, 5)));
  assert.ok(!t.includes(idx(6, 6)));
  assert.equal(t.length, 16 + 4);
});

test('成りの判定: 歩は最奥で強制、敵陣から出ても成れる', () => {
  const p = { t: 'P', o: 0, pr: false };
  assert.deepEqual(promotionOptions(p, 1, 0), { can: true, must: true });
  assert.deepEqual(promotionOptions(p, 3, 2), { can: true, must: false });
  const s = { t: 'S', o: 0, pr: false };
  assert.deepEqual(promotionOptions(s, 2, 3), { can: true, must: false });
  assert.deepEqual(promotionOptions({ t: 'G', o: 0, pr: false }, 1, 0), { can: false, must: false });
});

test('不成で行き所のない手は不正', () => {
  const b = new Array(81).fill(null);
  b[idx(0, 1)] = { t: 'P', o: 0, pr: false };
  const h = emptyHands();
  assert.equal(isLegalMove(b, h, 0, { from: idx(0, 1), to: idx(0, 0), promote: false }), false);
  assert.equal(isLegalMove(b, h, 0, { from: idx(0, 1), to: idx(0, 0), promote: true }), true);
});

test('二歩・行き所のない打ちは不可', () => {
  const b = initialBoard();
  b[idx(4, 6)] = null;
  assert.equal(canDrop(b, 0, 'P', idx(3, 4)), false); // 3筋に歩あり
  assert.equal(canDrop(b, 0, 'P', idx(4, 4)), true);
  const e = new Array(81).fill(null);
  assert.equal(canDrop(e, 0, 'N', idx(0, 1)), false);
  assert.equal(canDrop(e, 1, 'N', idx(0, 7)), false);
  assert.equal(canDrop(e, 1, 'L', idx(0, 7)), true);
});

test('駒を取ると持ち駒になり、成駒は元に戻る', () => {
  const b = new Array(81).fill(null);
  const h = emptyHands();
  b[idx(4, 4)] = { t: 'R', o: 0, pr: false };
  b[idx(4, 2)] = { t: 'B', o: 1, pr: true };
  const r = applyMove(b, h, 0, { from: idx(4, 4), to: idx(4, 2), promote: false });
  assert.equal(r.captured.t, 'B');
  assert.equal(h[0].B, 1);
  assert.equal(r.cooldown, 2000);
});

test('Game: クールタイム中は指せない、明ければ指せる', () => {
  const g = new Game(0);
  const m = { from: idx(2, 6), to: idx(2, 5), promote: false };
  assert.equal(g.tryMove(0, m, 100).reason, 'cooldown'); // 開始前
  assert.equal(g.tryMove(0, m, START_DELAY).ok, true);
  const m2 = { from: idx(2, 5), to: idx(2, 4), promote: false };
  assert.equal(g.tryMove(0, m2, START_DELAY + 100).reason, 'cooldown');
  assert.equal(g.tryMove(0, m2, START_DELAY + 700).ok, true);
  // 相手は独立して指せる（手番なし）
  assert.equal(g.tryMove(1, { from: idx(6, 2), to: idx(6, 3), promote: false }, START_DELAY + 700).ok, true);
});

test('Game: 玉を取ったら勝ち、その後は指せない', () => {
  const g = new Game(0);
  g.board = new Array(81).fill(null);
  g.board[idx(4, 0)] = { t: 'K', o: 1, pr: false };
  g.board[idx(4, 8)] = { t: 'K', o: 0, pr: false };
  g.board[idx(4, 5)] = { t: 'L', o: 0, pr: false };
  const r = g.tryMove(0, { from: idx(4, 5), to: idx(4, 0), promote: true }, START_DELAY);
  assert.ok(r.ok);
  assert.equal(g.winner, 0);
  assert.equal(g.tryMove(1, { from: idx(4, 0), to: idx(4, 1) }, START_DELAY + 5000).reason, 'over');
});

test('Game: スナップショットの往復で状態が保たれる', () => {
  const g = new Game(0);
  g.tryMove(0, { from: idx(2, 6), to: idx(2, 5), promote: false }, START_DELAY);
  const s = JSON.parse(JSON.stringify(g.snapshot(START_DELAY + 200)));
  const h = Game.fromSnapshot(s, 10000);
  assert.deepEqual(h.board, g.board);
  assert.equal(h.readyAt[0], 10000 + 500);
  assert.equal(h.readyAt[1], 10000);
});

test('不正な入力を弾く', () => {
  const b = initialBoard();
  const h = emptyHands();
  for (const m of [null, {}, { to: 999 }, { drop: 'K', to: 40 }, { drop: 'P', to: 40 }, { from: -1, to: 3 }, { from: idx(0, 0), to: idx(0, 1) }]) {
    assert.equal(isLegalMove(b, h, 0, m), false, JSON.stringify(m));
  }
});

test('attackMap は紐（自駒への利き）も数える', () => {
  const b = initialBoard();
  const a = attackMap(b, 0);
  assert.ok(a.count[idx(7, 6)] > 0); // 飛車先の歩は飛車に守られている
  assert.equal(a.count[idx(4, 6)], 0); // 5筋の歩は無防備
});

test('AI: 玉が取れるなら取る / 取られそうな大駒は逃げる', () => {
  const b = new Array(81).fill(null);
  const h = emptyHands();
  b[idx(4, 8)] = { t: 'K', o: 0, pr: false };
  b[idx(0, 0)] = { t: 'K', o: 1, pr: false };
  b[idx(4, 4)] = { t: 'R', o: 1, pr: false };
  const m = chooseMove(b, h, 1, 'hard', () => 0.5);
  assert.deepEqual([m.from, m.to], [idx(4, 4), idx(4, 8)]);

  const b2 = new Array(81).fill(null);
  b2[idx(4, 8)] = { t: 'K', o: 0, pr: false };
  b2[idx(0, 0)] = { t: 'K', o: 1, pr: false };
  b2[idx(4, 4)] = { t: 'R', o: 1, pr: false };
  b2[idx(4, 6)] = { t: 'P', o: 0, pr: false };
  b2[idx(3, 5)] = { t: 'S', o: 0, pr: false }; // 銀が飛車を狙っている
  b2[idx(8, 8)] = { t: 'G', o: 0, pr: false };
  const m2 = chooseMove(b2, h, 1, 'hard', () => 0.5);
  assert.equal(m2.from, idx(4, 4));
});

test('AI: 互いに指し続けても例外が出ず決着する', () => {
  let seed = 1;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const g = new Game(0);
  let t = START_DELAY;
  for (let n = 0; n < 2000 && g.winner === null; n++) {
    for (const side of [0, 1]) {
      if (!g.isReady(side, t)) continue;
      const m = chooseMove(g.board, g.hands, side, side ? 'normal' : 'easy', rand);
      if (m) assert.ok(g.tryMove(side, m, t).ok);
    }
    t += 100;
  }
  assert.notEqual(g.winner, null);
});
