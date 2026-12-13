// PeerJS (WebRTC) による P2P 接続。サーバー不要で、部屋コードだけで繋がる。
// window.Peer は vendor/peerjs.min.js が読み込む。
const PREFIX = 'quickshogi-v2-';
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 紛らわしい文字(I,O,0,1)を除く

export function randomCode(len = 5) {
  let s = '';
  const buf = new Uint32Array(len);
  crypto.getRandomValues(buf);
  for (const v of buf) s += CODE_CHARS[v % CODE_CHARS.length];
  return s;
}

export function normalizeCode(code) {
  return String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

// 開発用: ?peer=localhost:9000 で自前の PeerJS サーバーを使う
function peerOptions() {
  const v = new URLSearchParams(location.search).get('peer');
  if (!v) return {};
  const [host, port] = v.split(':');
  return { host, port: Number(port) || 9000, path: '/', secure: location.protocol === 'https:' };
}

function wrap(conn, peer) {
  // ハンドラ登録前に届いたメッセージ（ゲストの hello など）は取りこぼさないよう溜めておく
  let backlog = [];
  let onMsg = (d) => backlog.push(d);
  let onClose = () => {};
  let closed = false;
  const fireClose = () => {
    if (closed) return;
    closed = true;
    onClose();
  };
  conn.on('data', (d) => onMsg(d));
  conn.on('close', fireClose);
  conn.on('error', fireClose);
  return {
    send(obj) { if (conn.open) conn.send(obj); },
    onMessage(cb) {
      onMsg = cb;
      const queued = backlog;
      backlog = [];
      queued.forEach((d) => cb(d));
    },
    onClose(cb) { onClose = cb; },
    close() {
      closed = true;
      try { conn.close(); } catch { /* noop */ }
      try { peer.destroy(); } catch { /* noop */ }
    },
  };
}

function peerError(err) {
  const t = err && err.type;
  if (t === 'unavailable-id') return '部屋コードが使用中です。もう一度お試しください。';
  if (t === 'peer-unavailable') return 'その部屋は見つかりませんでした。コードを確認してください。';
  if (t === 'network' || t === 'server-error' || t === 'socket-error') return '接続サーバーに繋がりませんでした。';
  if (t === 'browser-incompatible') return 'このブラウザは対応していません。';
  return `接続エラー: ${t || err}`;
}

// 部屋を作る。onReady(code) の後、相手が来たら onJoin(transport) が呼ばれる。
export function hostRoom({ onReady, onJoin, onError }) {
  const code = randomCode();
  const peer = new window.Peer(PREFIX + code, peerOptions());
  let joined = false;
  peer.on('open', () => onReady(code));
  peer.on('connection', (conn) => {
    if (joined) {
      // 2人目以降は満員として断る
      conn.on('open', () => { conn.send({ type: 'error', reason: 'full' }); setTimeout(() => conn.close(), 300); });
      return;
    }
    joined = true;
    conn.on('open', () => onJoin(wrap(conn, peer)));
  });
  peer.on('error', (e) => { if (!joined) onError(peerError(e)); });
  return { cancel: () => peer.destroy() };
}

export function joinRoom(code, { onJoin, onError }) {
  const peer = new window.Peer(peerOptions());
  let done = false;
  const timer = setTimeout(() => {
    if (done) return;
    done = true;
    onError('接続がタイムアウトしました。');
    peer.destroy();
  }, 15000);
  peer.on('open', () => {
    const conn = peer.connect(PREFIX + normalizeCode(code), { reliable: true, serialization: 'json' });
    conn.on('open', () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      onJoin(wrap(conn, peer));
    });
  });
  peer.on('error', (e) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    onError(peerError(e));
    peer.destroy();
  });
  return { cancel: () => { done = true; clearTimeout(timer); peer.destroy(); } };
}
