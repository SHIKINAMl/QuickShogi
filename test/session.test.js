import test from 'node:test';
import assert from 'node:assert/strict';
import { HostSession, GuestSession, LocalSession } from '../js/session.js';
import { idx } from '../js/rules.js';
import { START_DELAY } from '../js/game.js';

// 遅延付きの擬似回線。clock.advance() で時間を進めると届く。
function makeNet(latency = 50) {
  const clock = { t: 1000, queue: [] };
  clock.now = () => clock.t;
  clock.advance = (ms) => {
    const end = clock.t + ms;
    for (;;) {
      clock.queue.sort((a, b) => a.at - b.at);
      const next = clock.queue[0];
      if (!next || next.at > end) break;
      clock.queue.shift();
      clock.t = Math.max(clock.t, next.at);
      next.fn();
    }
    clock.t = end;
  };
  const end = () => ({ handler: () => {}, closeHandler: () => {}, open: true });
  const a = end(), b = end();
  const mk = (self, other) => ({
    send(obj) {
      if (!self.open) return;
      const data = JSON.parse(JSON.stringify(obj));
      clock.queue.push({ at: clock.t + latency, fn: () => other.open && other.handler(data) });
    },
    onMessage(cb) { self.handler = cb; },
    onClose(cb) { self.closeHandler = cb; },
    close() { self.open = false; other.open = false; other.closeHandler(); },
  });
  return { clock, hostT: mk(a, b), guestT: mk(b, a) };
}

function setup(latency = 50) {
  const { clock, hostT, guestT } = makeNet(latency);
  const host = new HostSession({ name: 'ホスト', transport: hostT, clock: clock.now });
  const guest = new GuestSession({ name: 'ゲスト', transport: guestT, clock: clock.now });
  clock.advance(latency * 2 + 1);
  return { clock, host, guest };
}

const tick = (clock, host, guest, ms) => {
  for (let t = 0; t < ms; t += 16) { clock.advance(16); host.tick(); guest.tick(); }
};

test('接続すると名前が交換され、ゲストに盤面が届く', () => {
  const { host, guest } = setup();
  assert.equal(host.names[1], 'ゲスト');
  assert.equal(guest.names[0], 'ホスト');
  assert.ok(guest.game);
  assert.deepEqual(guest.game.board, host.game.board);
});

test('ゲストの手はホストで確定し、両者の盤面が一致する', () => {
  const { clock, host, guest } = setup();
  tick(clock, host, guest, START_DELAY);
  const m = { from: idx(6, 2), to: idx(6, 3), promote: false };
  assert.ok(guest.move(m));
  // 予測: 送信直後からゲスト画面には反映されている
  assert.equal(guest.game.board[idx(6, 3)].t, 'P');
  tick(clock, host, guest, 300);
  assert.equal(host.game.board[idx(6, 3)].t, 'P');
  assert.deepEqual(guest.game.board, host.game.board);
  assert.equal(guest.pending.length, 0);
});

test('ホストの手もゲストに届く', () => {
  const { clock, host, guest } = setup();
  tick(clock, host, guest, START_DELAY);
  assert.ok(host.move({ from: idx(2, 6), to: idx(2, 5), promote: false }));
  tick(clock, host, guest, 200);
  assert.deepEqual(guest.game.board, host.game.board);
});

test('同時に同じ駒を狙っても、ホストの判定に揃う（ズレない）', () => {
  const { clock, host, guest } = setup(80);
  const h = host.game;
  // 角道を開けて角同士を向かい合わせる
  h.board[idx(2, 6)] = null; // 先手 7筋の歩
  h.board[idx(6, 2)] = null; // 後手 3筋の歩
  host.broadcast();
  tick(clock, host, guest, START_DELAY);
  // 先手の角(1,7) と 後手の角(7,1) が同時に相手の角を取りに行く
  assert.ok(host.move({ from: idx(1, 7), to: idx(7, 1), promote: true }));
  assert.ok(guest.move({ from: idx(7, 1), to: idx(1, 7), promote: true }));
  tick(clock, host, guest, 1000);
  // ホストが先に処理したので先手が角を取り、ゲストの手は却下される
  assert.equal(host.game.hands[0].B, 1);
  assert.equal(host.game.hands[1].B, 0);
  assert.deepEqual(guest.game.board, host.game.board);
  assert.deepEqual(guest.game.hands, host.game.hands);
});

test('古い状態が後から届いても無視する', () => {
  const { clock, host, guest } = setup();
  tick(clock, host, guest, START_DELAY);
  host.move({ from: idx(2, 6), to: idx(2, 5), promote: false });
  tick(clock, host, guest, 200);
  const seq = guest.seq;
  guest.handle({ type: 'state', seq: seq - 1, ack: 0, names: ['x', 'y'], rematch: [false, false], state: host.game.snapshot(clock.now()) });
  assert.equal(guest.names[0], 'ホスト');
});

test('クールタイム表示はホストとゲストでほぼ一致する', () => {
  const { clock, host, guest } = setup(60);
  tick(clock, host, guest, START_DELAY + 200);
  host.move({ from: idx(2, 6), to: idx(2, 5), promote: false });
  tick(clock, host, guest, 2000); // ping で rtt を学習
  guest.move({ from: idx(4, 2), to: idx(4, 3), promote: false });
  tick(clock, host, guest, 200);
  const diff = Math.abs(guest.game.readyAt[1] - host.game.readyAt[1]);
  assert.ok(diff < 100, `diff=${diff}`);
});

test('投了と再戦', () => {
  const { clock, host, guest } = setup();
  tick(clock, host, guest, START_DELAY);
  guest.resign();
  tick(clock, host, guest, 200);
  assert.equal(host.game.winner, 0);
  assert.equal(guest.game.winner, 0);
  guest.rematch();
  tick(clock, host, guest, 200);
  assert.equal(host.game.winner, 0); // 片方だけでは始まらない
  host.rematch();
  tick(clock, host, guest, 200);
  assert.equal(host.game.winner, null);
  assert.equal(guest.game.winner, null);
  assert.equal(guest.game.moveCount, 0);
});

test('切断を検知する', () => {
  const { clock, host, guest } = setup();
  const events = [];
  host.onEvent = (e) => events.push(e.type);
  guest.close();
  tick(clock, host, guest, 100);
  assert.ok(events.includes('disconnect'));
  assert.equal(host.connected, false);
});

test('CPU 対戦: 時間が進めば CPU が指す', () => {
  let t = 0;
  const s = new LocalSession({ name: 'me', level: 'hard', clock: () => t, rand: () => 0.5 });
  for (; t < START_DELAY + 2000; t += 16) s.tick();
  assert.ok(s.game.moveCount >= 1);
  assert.equal(s.game.lastMove.owner, 1);
});
