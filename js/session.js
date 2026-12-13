// 対局セッション。UI はどのセッションも同じ形で扱う。
//   side        自分の陣営 (0 = 先手/下, 1 = 後手/上)
//   game        表示用の Game（時刻は clock() 基準）
//   names       [先手名, 後手名]
//   move(m)     手を指す（クールタイム中なら false）
//   tick()      毎フレーム呼ぶ
//   rematch(), resign(), close()
//   onChange    状態が変わったら呼ばれる
//   onEvent     { type: 'capture' | 'reject' | 'disconnect' | 'peer-joined' ... }
//
// オンライン対戦はホスト権威型: ホストだけが正しい盤面を持ち、ゲストは「指したい手」を送るだけ。
// ゲストは自分の手を先に画面へ反映（予測）し、ホストの確定盤面が届いたら置き換える。
import { Game } from './game.js';
import { applyMove, isLegalMove } from './rules.js';
import { chooseMove, reactionDelay, LEVELS } from './ai.js';

export const PROTOCOL = 2;
const EARLY_GRACE = 200; // ゲストの手がクールタイム明けより少し早く届いたら、明けた瞬間に適用する
const BROADCAST_INTERVAL = 1000;
const PING_INTERVAL = 1500;
const PEER_TIMEOUT = 8000;

const defaultClock = () => performance.now();

class BaseSession {
  constructor(clock) {
    this.clock = clock || defaultClock;
    this.onChange = () => {};
    this.onEvent = () => {};
    this.rematchWants = [false, false];
  }
  emit(ev) { this.onEvent(ev); }
  changed() { this.onChange(); }
}

// ---------------------------------------------------------------- CPU 対戦
export class LocalSession extends BaseSession {
  constructor({ name, level, clock, rand }) {
    super(clock);
    this.side = 0;
    this.level = level;
    this.rand = rand || Math.random;
    this.names = [name, `CPU（${LEVELS[level] ? LEVELS[level].label : level}）`];
    this.game = new Game(this.clock());
    this.cpuNextAt = null;
  }
  move(m) {
    const r = this.game.tryMove(0, m, this.clock());
    if (!r.ok) return false;
    if (r.captured) this.emit({ type: 'capture', owner: 0, piece: r.captured });
    this.changed();
    return true;
  }
  tick() {
    const now = this.clock();
    const g = this.game;
    if (g.winner !== null) return;
    if (!g.isReady(1, now)) { this.cpuNextAt = null; return; }
    if (this.cpuNextAt === null) this.cpuNextAt = now + reactionDelay(this.level, this.rand);
    if (now < this.cpuNextAt) return;
    this.cpuNextAt = null;
    const m = chooseMove(g.board, g.hands, 1, this.level, this.rand);
    if (!m) return;
    const r = g.tryMove(1, m, now);
    if (r.ok && r.captured) this.emit({ type: 'capture', owner: 1, piece: r.captured });
    this.changed();
  }
  rematch() {
    this.game.reset(this.clock());
    this.cpuNextAt = null;
    this.changed();
  }
  resign() { this.game.resign(0); this.changed(); }
  close() {}
}

// ---------------------------------------------------------------- ホスト
export class HostSession extends BaseSession {
  constructor({ name, transport, clock }) {
    super(clock);
    this.side = 0;
    this.names = [name, '???'];
    this.t = transport;
    this.game = new Game(this.clock());
    this.started = false;
    this.seq = 0;
    this.ack = 0; // 処理済みのゲスト手番号
    this.pendingTimer = null;
    this.lastHeard = this.clock();
    this.lastBroadcast = 0;
    this.connected = false;
    transport.onMessage((msg) => this.handle(msg));
    transport.onClose(() => this.disconnect());
  }

  handle(msg) {
    this.lastHeard = this.clock();
    if (!msg || typeof msg !== 'object') return;
    switch (msg.type) {
      case 'hello':
        if (msg.protocol !== PROTOCOL) {
          this.t.send({ type: 'error', reason: 'version' });
          return;
        }
        this.names[1] = String(msg.name || 'ゲスト').slice(0, 16);
        this.connected = true;
        this.started = true;
        this.game.reset(this.clock());
        this.ack = 0;
        this.emit({ type: 'peer-joined' });
        this.broadcast();
        this.changed();
        break;
      case 'move':
        this.guestMove(msg);
        break;
      case 'resign':
        this.game.resign(1);
        this.broadcast();
        this.changed();
        break;
      case 'rematch':
        this.wantRematch(1);
        break;
      case 'ping':
        this.t.send({ type: 'pong', t: msg.t });
        break;
      case 'bye':
        this.disconnect();
        break;
    }
  }

  guestMove(msg) {
    const id = msg.id | 0;
    if (id <= this.ack) return; // 重複
    const now = this.clock();
    const g = this.game;
    const wait = g.readyAt[1] - now;
    if (g.winner === null && wait > 0 && wait <= EARLY_GRACE && !this.pendingTimer) {
      // 通信遅延の補正で少し早く届いた手は、クールタイム明けに適用する
      this.pendingTimer = setTimeout(() => {
        this.pendingTimer = null;
        this.guestMove(msg);
      }, wait + 1);
      return;
    }
    this.ack = id;
    const r = g.tryMove(1, msg.move, now);
    if (!r.ok) {
      this.t.send({ type: 'reject', id, reason: r.reason });
    } else if (r.captured) {
      this.emit({ type: 'capture', owner: 1, piece: r.captured });
    }
    this.broadcast();
    this.changed();
  }

  move(m) {
    if (!this.started) return false;
    const r = this.game.tryMove(0, m, this.clock());
    if (!r.ok) return false;
    if (r.captured) this.emit({ type: 'capture', owner: 0, piece: r.captured });
    this.broadcast();
    this.changed();
    return true;
  }

  wantRematch(side) {
    if (this.game.winner === null) return;
    this.rematchWants[side] = true;
    if (this.rematchWants[0] && this.rematchWants[1]) {
      this.rematchWants = [false, false];
      this.game.reset(this.clock());
    }
    this.broadcast();
    this.changed();
  }

  broadcast() {
    if (!this.connected) return;
    this.lastBroadcast = this.clock();
    this.t.send({
      type: 'state',
      seq: ++this.seq,
      ack: this.ack,
      names: this.names,
      rematch: this.rematchWants,
      state: this.game.snapshot(this.clock()),
    });
  }

  tick() {
    const now = this.clock();
    if (!this.connected) return;
    if (now - this.lastHeard > PEER_TIMEOUT) { this.disconnect(); return; }
    if (now - this.lastBroadcast > BROADCAST_INTERVAL) this.broadcast();
  }

  disconnect() {
    if (!this.connected && !this.started) return;
    const was = this.connected;
    this.connected = false;
    if (was) this.emit({ type: 'disconnect' });
    this.changed();
  }

  rematch() { this.wantRematch(0); }
  resign() { this.game.resign(0); this.broadcast(); this.changed(); }
  close() {
    try { this.t.send({ type: 'bye' }); } catch { /* 切断済み */ }
    clearTimeout(this.pendingTimer);
    this.t.close();
  }
}

// ---------------------------------------------------------------- ゲスト
export class GuestSession extends BaseSession {
  constructor({ name, transport, clock }) {
    super(clock);
    this.side = 1;
    this.names = ['???', name];
    this.t = transport;
    this.game = null; // 最初の state を受け取るまで null
    this.base = null; // ホストから届いた最新の確定スナップショット
    this.baseAt = 0;
    this.seq = 0;
    this.nextId = 1;
    this.pending = []; // ホスト未確認の自分の手 [{ id, move }]
    this.rtt = 100;
    this.lastHeard = this.clock();
    this.lastPing = 0;
    this.connected = true;
    transport.onMessage((msg) => this.handle(msg));
    transport.onClose(() => this.disconnect());
    transport.send({ type: 'hello', protocol: PROTOCOL, name });
  }

  handle(msg) {
    this.lastHeard = this.clock();
    if (!msg || typeof msg !== 'object') return;
    switch (msg.type) {
      case 'state': {
        if (msg.seq <= this.seq) return; // 古い状態は捨てる
        this.seq = msg.seq;
        this.names = msg.names;
        this.rematchWants = msg.rematch;
        const prev = this.game;
        this.pending = this.pending.filter((p) => p.id > msg.ack);
        // 片道の遅延ぶん、残り時間を差し引いて受け取る
        this.base = msg.state;
        this.baseAt = this.clock() - this.rtt / 2;
        this.rebuild();
        // ホストの手で自分の駒が取られたら通知
        const lm = this.game.lastMove;
        if (prev && lm && lm.owner === 0 && this.game.moveCount !== prev.moveCount) {
          const victim = prev.board[lm.to];
          if (victim && victim.o === 1) this.emit({ type: 'capture', owner: 0, piece: victim });
        }
        if (prev && prev.winner !== null && this.game.winner === null) this.emit({ type: 'rematch-start' });
        this.changed();
        break;
      }
      case 'reject':
        this.pending = this.pending.filter((p) => p.id !== msg.id);
        if (this.base) this.rebuild();
        this.emit({ type: 'reject', reason: msg.reason });
        this.changed();
        break;
      case 'pong': {
        const sample = this.clock() - msg.t;
        this.rtt = this.rtt * 0.7 + sample * 0.3;
        break;
      }
      case 'error':
        this.emit({ type: 'error', reason: msg.reason });
        break;
      case 'bye':
        this.disconnect();
        break;
    }
  }

  // 確定盤面 + 未確認の自分の手 で表示用の盤面を作る（予測）
  rebuild() {
    const g = Game.fromSnapshot(this.base, this.baseAt);
    for (const p of this.pending) {
      if (g.winner !== null) break;
      if (!isLegalMove(g.board, g.hands, 1, p.move)) continue;
      const r = applyMove(g.board, g.hands, 1, p.move);
      g.readyAt[1] = p.at + r.cooldown;
      g.cooldownLen[1] = r.cooldown;
      g.lastMove = { owner: 1, from: p.move.drop ? null : p.move.from, to: p.move.to, drop: p.move.drop || null };
      if (r.captured && r.captured.t === 'K') g.winner = 1;
    }
    this.game = g;
  }

  move(m) {
    if (!this.game || !this.connected) return false;
    const now = this.clock();
    if (!this.game.isReady(1, now)) return false;
    const before = this.game.board[m.to];
    const r = this.game.tryMove(1, m, now);
    if (!r.ok) return false;
    const id = this.nextId++;
    this.pending.push({ id, move: m, at: now });
    this.t.send({ type: 'move', id, move: m });
    if (before) this.emit({ type: 'capture', owner: 1, piece: before });
    this.changed();
    return true;
  }

  tick() {
    const now = this.clock();
    if (!this.connected) return;
    if (now - this.lastPing > PING_INTERVAL) {
      this.lastPing = now;
      this.t.send({ type: 'ping', t: now });
    }
    if (now - this.lastHeard > PEER_TIMEOUT) this.disconnect();
  }

  disconnect() {
    if (!this.connected) return;
    this.connected = false;
    this.emit({ type: 'disconnect' });
    this.changed();
  }

  rematch() {
    this.rematchWants[1] = true;
    this.t.send({ type: 'rematch' });
    this.changed();
  }
  resign() { this.t.send({ type: 'resign' }); }
  close() {
    try { this.t.send({ type: 'bye' }); } catch { /* 切断済み */ }
    this.t.close();
  }
}
