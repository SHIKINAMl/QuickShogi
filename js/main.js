import {
  SIZE, NAMES, HAND_TYPES, COOLDOWN, PROMOTED_COOLDOWN, DROP_COOLDOWN, PROMOTED_NAMES,
  pieceName, pieceTargets, canDrop, promotionOptions, isLegalMove, inPromoZone, moveCooldown,
} from './rules.js';
import { LocalSession, HostSession, GuestSession } from './session.js';
import { LEVELS } from './ai.js';
import { hostRoom, joinRoom, normalizeCode } from './net.js';

const $ = (id) => document.getElementById(id);
const now = () => performance.now();

// ------------------------------------------------------------ 画面切り替え
function show(id) {
  document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === id));
}

function setStatus(el, text, isError = false) {
  el.textContent = text;
  el.classList.toggle('error', isError);
}

// ------------------------------------------------------------ タイトル
const nameInput = $('name-input');
nameInput.value = localStorage.getItem('qs-name') || '';
const playerName = () => {
  const n = nameInput.value.trim().slice(0, 12) || 'プレイヤー';
  localStorage.setItem('qs-name', nameInput.value.trim());
  return n;
};

function renderCtTable() {
  const fmt = (ms) => (ms / 1000).toFixed(1) + 's';
  const rows = ['P', 'L', 'N', 'S', 'G', 'B', 'R', 'K'].map((t) => {
    const promo = PROMOTED_NAMES[t] ? `${PROMOTED_NAMES[t]} ${fmt(PROMOTED_COOLDOWN[t])}` : '—';
    const drop = DROP_COOLDOWN[t] ? fmt(DROP_COOLDOWN[t]) : '—';
    return `<tr><td>${NAMES[t]}</td><td>${fmt(COOLDOWN[t])}</td><td>${promo}</td><td>${drop}</td></tr>`;
  });
  $('ct-table').innerHTML = `<tr><th>駒</th><th>移動</th><th>成駒</th><th>打つ</th></tr>${rows.join('')}`;
}
renderCtTable();

document.querySelectorAll('[data-cpu]').forEach((b) => {
  b.addEventListener('click', () => {
    const level = b.dataset.cpu;
    startPlay(new LocalSession({ name: playerName(), level }));
  });
});

let pendingNet = null;
const titleStatus = $('title-status');

$('host-btn').addEventListener('click', () => {
  if (!window.Peer) return setStatus(titleStatus, '通信ライブラリを読み込めませんでした。', true);
  const name = playerName();
  setStatus(titleStatus, '部屋を作っています…');
  pendingNet = hostRoom({
    onReady(code) {
      $('room-code').textContent = code;
      setStatus($('lobby-status'), '');
      show('lobby');
    },
    onJoin(transport) {
      pendingNet = null;
      const s = new HostSession({ name, transport });
      // ゲストの hello を受け取ったら対局開始
      const onEvent = (ev) => { if (ev.type === 'peer-joined') startPlay(s); };
      s.onEvent = onEvent;
    },
    onError(msg) {
      pendingNet = null;
      show('title');
      setStatus(titleStatus, msg, true);
    },
  });
});

$('lobby-cancel').addEventListener('click', () => {
  if (pendingNet) pendingNet.cancel();
  pendingNet = null;
  setStatus(titleStatus, '');
  show('title');
});

$('copy-link').addEventListener('click', async () => {
  const url = new URL(location.href);
  url.search = '?room=' + $('room-code').textContent;
  url.hash = '';
  try {
    await navigator.clipboard.writeText(url.toString());
    setStatus($('lobby-status'), 'コピーしました');
  } catch {
    setStatus($('lobby-status'), url.toString());
  }
});

function doJoin() {
  const code = normalizeCode($('code-input').value);
  if (code.length < 4) return setStatus(titleStatus, '部屋コードを入力してください', true);
  if (!window.Peer) return setStatus(titleStatus, '通信ライブラリを読み込めませんでした。', true);
  const name = playerName();
  setStatus(titleStatus, '接続しています…');
  $('join-btn').disabled = true;
  pendingNet = joinRoom(code, {
    onJoin(transport) {
      pendingNet = null;
      const s = new GuestSession({ name, transport });
      s.onEvent = (ev) => {
        if (ev.type === 'error') {
          $('join-btn').disabled = false;
          setStatus(titleStatus, ev.reason === 'full' ? 'その部屋は満員です' : 'バージョンが違います。ページを再読み込みしてください。', true);
          s.close();
        }
      };
      s.onChange = () => {
        if (s.game) { $('join-btn').disabled = false; setStatus(titleStatus, ''); startPlay(s); }
      };
    },
    onError(msg) {
      pendingNet = null;
      $('join-btn').disabled = false;
      setStatus(titleStatus, msg, true);
    },
  });
}
$('join-btn').addEventListener('click', doJoin);
$('code-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') doJoin(); });

const roomParam = new URLSearchParams(location.search).get('room');
if (roomParam) {
  $('code-input').value = normalizeCode(roomParam);
  setStatus(titleStatus, '名前を入れて「入る」を押してください');
}

// ------------------------------------------------------------ 効果音
let soundOn = localStorage.getItem('qs-sound') !== 'off';
let audioCtx = null;
function beep(freq, dur = 0.06, vol = 0.08) {
  if (!soundOn) return;
  try {
    audioCtx = audioCtx || new AudioContext();
    const o = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    o.frequency.value = freq;
    o.type = 'triangle';
    g.gain.setValueAtTime(vol, audioCtx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + dur);
    o.connect(g).connect(audioCtx.destination);
    o.start();
    o.stop(audioCtx.currentTime + dur);
  } catch { /* 音が出せない環境 */ }
}
const soundBtn = $('sound-btn');
const updateSoundBtn = () => {
  soundBtn.textContent = soundOn ? '音 ON' : '音 OFF';
  soundBtn.setAttribute('aria-pressed', String(soundOn));
};
updateSoundBtn();
soundBtn.addEventListener('click', () => {
  soundOn = !soundOn;
  localStorage.setItem('qs-sound', soundOn ? 'on' : 'off');
  updateSoundBtn();
});

// ------------------------------------------------------------ 対局画面
const boardEl = $('board');
const squares = [];
for (let d = 0; d < SIZE * SIZE; d++) {
  const sq = document.createElement('div');
  sq.className = 'sq';
  sq.dataset.d = d;
  boardEl.appendChild(sq);
  squares.push(sq);
}

const autoPromo = $('auto-promo');
autoPromo.checked = localStorage.getItem('qs-autopromo') !== 'off';
autoPromo.addEventListener('change', () => localStorage.setItem('qs-autopromo', autoPromo.checked ? 'on' : 'off'));

let session = null;
let sel = null; // { from } | { drop }
let premove = null; // CT 明けに指す予約手
let promoWait = null; // 成り選択待ちの手
let dirty = true;
let toastTimer = null;
let lastResultKey = '';

function toast(text) {
  $('toast').textContent = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').textContent = ''; }, 1800);
}

// 表示上のマス d と盤の添字の変換（後手は盤を180度回して見る）
const toBoard = (d) => (session.side === 0 ? d : SIZE * SIZE - 1 - d);

function startPlay(s) {
  session = s;
  sel = null; premove = null; promoWait = null;
  $('promo-pop').hidden = true;
  $('result').hidden = true;
  lastResultKey = '';
  s.onChange = () => { dirty = true; };
  s.onEvent = (ev) => {
    if (ev.type === 'capture') {
      beep(ev.owner === s.side ? 880 : 330, 0.1, 0.1);
      dirty = true;
    } else if (ev.type === 'reject') {
      toast('相手の手が先に通りました');
      beep(200, 0.12);
    } else if (ev.type === 'disconnect') {
      toast('相手との接続が切れました');
      dirty = true;
    } else if (ev.type === 'rematch-start') {
      sel = null; premove = null;
    }
  };
  show('play');
  dirty = true;
}

function targetsOf(game, side, s) {
  if (!s) return [];
  if (s.drop) {
    const out = [];
    for (let i = 0; i < SIZE * SIZE; i++) if (canDrop(game.board, side, s.drop, i)) out.push(i);
    return out;
  }
  return pieceTargets(game.board, s.from % SIZE, Math.floor(s.from / SIZE));
}

function submit(move) {
  const g = session.game;
  if (g.winner !== null) return;
  if (session.move(move)) {
    beep(520);
    premove = null;
  } else if (!g.isReady(session.side, now())) {
    premove = move;
    toast('予約しました（CT 明けに指します）');
  } else {
    toast('そこには指せません');
  }
  sel = null;
  dirty = true;
}

function buildMove(to) {
  const g = session.game;
  if (sel.drop) return { drop: sel.drop, to };
  const p = g.board[sel.from];
  const { can, must } = promotionOptions(p, Math.floor(sel.from / SIZE), Math.floor(to / SIZE));
  if (must) return { from: sel.from, to, promote: true };
  if (!can) return { from: sel.from, to, promote: false };
  if (autoPromo.checked) return { from: sel.from, to, promote: true };
  return { from: sel.from, to, promote: null }; // 成り選択が必要
}

boardEl.addEventListener('click', (e) => {
  const sq = e.target.closest('.sq');
  if (!sq || !session || !session.game || promoWait) return;
  const g = session.game;
  if (g.winner !== null) return;
  const i = toBoard(Number(sq.dataset.d));
  const p = g.board[i];
  if (sel && targetsOf(g, session.side, sel).includes(i)) {
    const m = buildMove(i);
    if (m.promote === null) {
      promoWait = m;
      $('promo-pop').hidden = false;
      return;
    }
    submit(m);
    return;
  }
  if (p && p.o === session.side) {
    sel = sel && sel.from === i ? null : { from: i };
    if (sel) toast(`${pieceName(p)}：CT ${(moveCooldown(p) / 1000).toFixed(1)}s`);
  } else {
    sel = null;
    if (premove) { premove = null; toast('予約を取り消しました'); }
  }
  dirty = true;
});

$('promo-pop').addEventListener('click', (e) => {
  const b = e.target.closest('[data-promo]');
  if (!b || !promoWait) return;
  const m = { ...promoWait, promote: b.dataset.promo === '1' };
  promoWait = null;
  $('promo-pop').hidden = true;
  submit(m);
});

function handClick(e) {
  const hp = e.target.closest('.hpiece');
  if (!hp || !session || !session.game) return;
  const t = hp.dataset.t;
  sel = sel && sel.drop === t ? null : { drop: t };
  if (sel) toast(`${NAMES[t]}を打つ：CT ${(DROP_COOLDOWN[t] / 1000).toFixed(1)}s`);
  dirty = true;
}
$('hand-me').addEventListener('click', handClick);

$('resign-btn').addEventListener('click', () => {
  if (!session || !session.game || session.game.winner !== null) return;
  if (confirm('投了しますか？')) session.resign();
});

$('rematch-btn').addEventListener('click', () => {
  if (!session) return;
  session.rematch();
  sel = null; premove = null;
  dirty = true;
});

$('exit-btn').addEventListener('click', () => {
  if (session) session.close();
  session = null;
  $('result').hidden = true;
  show('title');
});

function pieceHtml(p, mySide) {
  const cls = ['piece'];
  if (p.o !== mySide) cls.push('opp');
  if (p.pr) cls.push('promoted');
  if (p.t === 'K') cls.push('king');
  let name = pieceName(p);
  if (p.t === 'K' && p.o !== 0) name = '王';
  return `<div class="${cls.join(' ')}">${name}</div>`;
}

function renderHand(el, hand, owner, mySide) {
  const html = HAND_TYPES.filter((t) => hand[t] > 0).map((t) => {
    const selected = owner === mySide && sel && sel.drop === t ? ' selected' : '';
    const count = hand[t] > 1 ? `<span class="count">${hand[t]}</span>` : '';
    return `<div class="hpiece${selected}" data-t="${t}">${pieceHtml({ t, o: owner, pr: false }, mySide)}${count}</div>`;
  }).join('');
  if (el.innerHTML !== html) el.innerHTML = html;
}

let lastMoveCount = -1;
function renderBoard() {
  const g = session.game;
  const side = session.side;
  // 取られた駒を選択していたら解除
  if (sel && sel.from !== undefined && !(g.board[sel.from] && g.board[sel.from].o === side)) sel = null;
  if (sel && sel.drop && !(g.hands[side][sel.drop] > 0)) sel = null;
  const targets = new Set(targetsOf(g, side, sel));
  const lm = g.lastMove;
  const flash = g.moveCount !== lastMoveCount && lm;
  lastMoveCount = g.moveCount;
  for (let d = 0; d < SIZE * SIZE; d++) {
    const i = toBoard(d);
    const sq = squares[d];
    const p = g.board[i];
    const y = Math.floor(i / SIZE);
    const cls = ['sq'];
    if (inPromoZone(side, y)) cls.push('zone-opp');
    if (lm && lm.to === i) cls.push('last');
    if (sel && sel.from === i) cls.push('selected');
    if (targets.has(i)) cls.push('target', ...(p ? ['capture'] : []));
    if (premove && (premove.to === i || premove.from === i)) cls.push('premove');
    const className = cls.join(' ');
    if (sq.className !== className) sq.className = className;
    const html = p ? pieceHtml(p, side) : '';
    if (sq.innerHTML !== html) sq.innerHTML = html;
  }
  if (flash && lm.owner !== side) {
    const d = side === 0 ? lm.to : SIZE * SIZE - 1 - lm.to;
    squares[d].classList.add('flash');
    setTimeout(() => squares[d].classList.remove('flash'), 450);
  }
  renderHand($('hand-me'), g.hands[side], side, side);
  renderHand($('hand-opp'), g.hands[1 - side], 1 - side, side);
  $('name-me').textContent = session.names[side];
  $('name-opp').textContent = session.names[1 - side];
}

function renderGauges() {
  const g = session.game;
  const t = now();
  const side = session.side;
  for (const [who, key] of [[side, 'me'], [1 - side, 'opp']]) {
    const remain = Math.max(0, g.readyAt[who] - t);
    const len = Math.max(1, g.cooldownLen[who]);
    const ready = remain <= 0 && g.winner === null;
    const fill = $('gauge-' + key);
    fill.style.width = `${(1 - remain / len) * 100}%`;
    fill.classList.toggle('ready', ready);
    const txt = $('ct-' + key);
    txt.textContent = g.winner !== null ? '' : ready ? 'READY' : `${(remain / 1000).toFixed(1)}s`;
    txt.classList.toggle('ready', ready);
  }
  boardEl.classList.toggle('ready', g.isReady(side, t));
  const startIn = g.startAt - t;
  $('countdown').textContent = g.winner === null && startIn > 0 ? String(Math.ceil(startIn / 1000)) : '';
}

function renderNet() {
  let text = '';
  if (session instanceof GuestSession) text = session.connected ? `通信 ${Math.round(session.rtt)}ms` : '切断';
  else if (session instanceof HostSession) text = session.connected ? '接続中（ホスト）' : '切断';
  else text = `CPU：${LEVELS[session.level] ? LEVELS[session.level].label : ''}`;
  $('net-status').textContent = text;
}

function renderResult() {
  const g = session.game;
  const online = !(session instanceof LocalSession);
  const disconnected = online && !session.connected;
  const key = `${g.winner}|${session.rematchWants}|${disconnected}`;
  if (key === lastResultKey) return;
  lastResultKey = key;
  if (g.winner === null && !disconnected) {
    $('result').hidden = true;
    return;
  }
  $('result').hidden = false;
  const title = $('result-title');
  const sub = $('result-sub');
  const rs = $('rematch-status');
  if (g.winner === null) {
    title.textContent = '接続切れ';
    title.className = '';
    sub.textContent = '相手との接続が切れました';
  } else {
    const win = g.winner === session.side;
    title.textContent = win ? '勝ち！' : '負け…';
    title.className = win ? 'win' : 'lose';
    const reason = g.winReason === 'resign' ? (win ? '相手が投了しました' : '投了しました') : (win ? '玉を討ち取りました' : '玉を取られました');
    sub.textContent = `${reason}（${g.moveCount}手）`;
  }
  $('rematch-btn').disabled = disconnected;
  if (disconnected) rs.textContent = '相手が退出しました';
  else if (online && session.rematchWants[session.side]) rs.textContent = '相手の返事を待っています…';
  else if (online && session.rematchWants[1 - session.side]) rs.textContent = '相手が再戦を希望しています';
  else rs.textContent = '';
}

function loop() {
  requestAnimationFrame(loop);
  if (!session || !session.game) return;
  session.tick();
  const g = session.game;
  // 予約手の実行
  if (premove && g.winner === null && g.isReady(session.side, now())) {
    const m = premove;
    premove = null;
    if (isLegalMove(g.board, g.hands, session.side, m) && session.move(m)) beep(520);
    else toast('予約手は指せなくなりました');
    dirty = true;
  }
  if (g.winner !== null && premove) premove = null;
  if (dirty) {
    dirty = false;
    renderBoard();
  }
  renderGauges();
  renderNet();
  renderResult();
}
requestAnimationFrame(loop);
