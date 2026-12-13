// リアルタイム対局の状態。時刻は呼び出し側から渡す（テストしやすくするため）。
import { initialBoard, emptyHands, isLegalMove, applyMove, SIZE } from './rules.js';

export const START_DELAY = 3000; // 対局開始までのカウントダウン

export class Game {
  constructor(now = 0) {
    this.reset(now);
  }

  reset(now) {
    this.board = initialBoard();
    this.hands = emptyHands();
    this.readyAt = [now + START_DELAY, now + START_DELAY]; // 各陣営が次に動ける時刻
    this.cooldownLen = [START_DELAY, START_DELAY]; // 直近クールタイムの長さ（ゲージ表示用）
    this.startAt = now + START_DELAY;
    this.winner = null;
    this.winReason = null;
    this.lastMove = null; // { owner, from, to, drop }
    this.moveCount = 0;
  }

  isReady(owner, now) {
    return this.winner === null && now >= this.readyAt[owner];
  }

  // 検証して適用する。{ ok, reason, captured, cooldown }
  tryMove(owner, move, now) {
    if (this.winner !== null) return { ok: false, reason: 'over' };
    if (now < this.readyAt[owner]) return { ok: false, reason: 'cooldown' };
    if (!isLegalMove(this.board, this.hands, owner, move)) return { ok: false, reason: 'illegal' };
    const res = applyMove(this.board, this.hands, owner, move);
    this.readyAt[owner] = now + res.cooldown;
    this.cooldownLen[owner] = res.cooldown;
    this.lastMove = { owner, from: move.drop ? null : move.from, to: move.to, drop: move.drop || null };
    this.moveCount++;
    if (res.captured && res.captured.t === 'K') {
      this.winner = owner;
      this.winReason = 'king';
    }
    return { ok: true, captured: res.captured, cooldown: res.cooldown };
  }

  resign(owner) {
    if (this.winner !== null) return;
    this.winner = 1 - owner;
    this.winReason = 'resign';
  }

  // 通信用スナップショット。時刻は「残り ms」に変換して送る（端末間で時計を共有しないため）
  snapshot(now) {
    return {
      board: this.board.map((p) => (p ? p.t + p.o + (p.pr ? '+' : '') : '')),
      hands: this.hands.map((h) => ({ ...h })),
      remain: this.readyAt.map((t) => Math.max(0, t - now)),
      cdLen: this.cooldownLen.slice(),
      startIn: Math.max(0, this.startAt - now),
      winner: this.winner,
      winReason: this.winReason,
      lastMove: this.lastMove,
      moveCount: this.moveCount,
    };
  }

  static fromSnapshot(s, now) {
    const g = new Game(now);
    g.board = s.board.map((c) =>
      c ? { t: c[0], o: Number(c[1]), pr: c.length > 2 } : null,
    );
    if (g.board.length !== SIZE * SIZE) throw new Error('bad snapshot');
    g.hands = s.hands.map((h) => ({ ...h }));
    g.readyAt = s.remain.map((r) => now + r);
    g.cooldownLen = s.cdLen.slice();
    g.startAt = now + s.startIn;
    g.winner = s.winner;
    g.winReason = s.winReason;
    g.lastMove = s.lastMove;
    g.moveCount = s.moveCount;
    return g;
  }
}
