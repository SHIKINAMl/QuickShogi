// QuickShogi のルール（純粋関数のみ。DOM・時間に依存しない）
//
// 座標: x = 0..8（左→右, 先手視点）, y = 0..8（上→下, 先手視点）
// 先手(0) は下側 y=6..8 から上へ進む。後手(1) は上側から下へ進む。
// リアルタイム制なので「王手放置」は合法。玉を取った側が勝ち。

export const SIZE = 9;

export const TYPES = ['P', 'L', 'N', 'S', 'G', 'B', 'R', 'K'];
export const HAND_TYPES = ['R', 'B', 'G', 'S', 'N', 'L', 'P'];

export const NAMES = { P: '歩', L: '香', N: '桂', S: '銀', G: '金', B: '角', R: '飛', K: '玉' };
export const PROMOTED_NAMES = { P: 'と', L: '杏', N: '圭', S: '全', B: '馬', R: '龍' };

export const PROMOTABLE = new Set(['P', 'L', 'N', 'S', 'B', 'R']);

// 駒の価値（AI 評価用）
export const VALUE = { P: 1, L: 3, N: 3.5, S: 5, G: 5.5, B: 8, R: 10, K: 1000 };
export const PROMOTED_VALUE = { P: 5.5, L: 5.5, N: 5.5, S: 5.5, B: 11, R: 13 };

// クールタイム（ms）: 動かした駒（打った駒）で次に動けるまでの時間が決まる。
// 軽い駒はすぐ動ける、大駒は強いぶん重い。
export const COOLDOWN = { P: 700, L: 1100, N: 1100, S: 1400, G: 1400, B: 2000, R: 2000, K: 1200 };
export const PROMOTED_COOLDOWN = { P: 1400, L: 1400, N: 1400, S: 1400, B: 2400, R: 2400 };
export const DROP_COOLDOWN = { P: 900, L: 1100, N: 1100, S: 1300, G: 1300, B: 1700, R: 1700 };

const GOLD_STEPS = [[0, 1], [1, 1], [-1, 1], [1, 0], [-1, 0], [0, -1]];
const SILVER_STEPS = [[0, 1], [1, 1], [-1, 1], [1, -1], [-1, -1]];
const KING_STEPS = [[0, 1], [1, 1], [-1, 1], [1, 0], [-1, 0], [0, -1], [1, -1], [-1, -1]];
const ORTHO = [[0, 1], [0, -1], [1, 0], [-1, 0]];
const DIAG = [[1, 1], [1, -1], [-1, 1], [-1, -1]];

export const idx = (x, y) => y * SIZE + x;
export const inBoard = (x, y) => x >= 0 && x < SIZE && y >= 0 && y < SIZE;

// 先手は上(-y)が前、後手は下(+y)が前
const forward = (owner) => (owner === 0 ? -1 : 1);

export function pieceName(p) {
  return p.pr ? PROMOTED_NAMES[p.t] : NAMES[p.t];
}

export function pieceValue(p) {
  return p.pr ? PROMOTED_VALUE[p.t] : VALUE[p.t];
}

export function moveCooldown(piece) {
  return piece.pr ? PROMOTED_COOLDOWN[piece.t] : COOLDOWN[piece.t];
}

export function initialBoard() {
  const b = new Array(SIZE * SIZE).fill(null);
  const back = ['L', 'N', 'S', 'G', 'K', 'G', 'S', 'N', 'L'];
  for (let x = 0; x < SIZE; x++) {
    b[idx(x, 0)] = { t: back[x], o: 1, pr: false };
    b[idx(x, 8)] = { t: back[x], o: 0, pr: false };
    b[idx(x, 2)] = { t: 'P', o: 1, pr: false };
    b[idx(x, 6)] = { t: 'P', o: 0, pr: false };
  }
  // 後手: 飛 は先手から見て左(x=1)、角 は右(x=7)
  b[idx(1, 1)] = { t: 'R', o: 1, pr: false };
  b[idx(7, 1)] = { t: 'B', o: 1, pr: false };
  b[idx(7, 7)] = { t: 'R', o: 0, pr: false };
  b[idx(1, 7)] = { t: 'B', o: 0, pr: false };
  return b;
}

export function emptyHands() {
  const h = () => Object.fromEntries(HAND_TYPES.map((t) => [t, 0]));
  return [h(), h()];
}

// 駒の利き先（自駒のマスは除外、相手駒のマスは含む）
export function pieceTargets(board, x, y) {
  const p = board[idx(x, y)];
  if (!p) return [];
  const f = forward(p.o);
  const out = [];
  const step = (dx, dy) => {
    const nx = x + dx, ny = y + dy * f;
    if (!inBoard(nx, ny)) return;
    const q = board[idx(nx, ny)];
    if (!q || q.o !== p.o) out.push(idx(nx, ny));
  };
  const slide = (dx, dy) => {
    let nx = x + dx, ny = y + dy * f;
    while (inBoard(nx, ny)) {
      const q = board[idx(nx, ny)];
      if (q) {
        if (q.o !== p.o) out.push(idx(nx, ny));
        return;
      }
      out.push(idx(nx, ny));
      nx += dx;
      ny += dy * f;
    }
  };
  const goldLike = p.pr && (p.t === 'P' || p.t === 'L' || p.t === 'N' || p.t === 'S');
  if (goldLike || p.t === 'G') GOLD_STEPS.forEach(([a, b]) => step(a, b));
  else if (p.t === 'S') SILVER_STEPS.forEach(([a, b]) => step(a, b));
  else if (p.t === 'K') KING_STEPS.forEach(([a, b]) => step(a, b));
  else if (p.t === 'N') { step(1, 2); step(-1, 2); }
  else if (p.t === 'P') step(0, 1);
  else if (p.t === 'L') slide(0, 1);
  else if (p.t === 'B') {
    DIAG.forEach(([a, b]) => slide(a, b));
    if (p.pr) ORTHO.forEach(([a, b]) => step(a, b));
  } else if (p.t === 'R') {
    ORTHO.forEach(([a, b]) => slide(a, b));
    if (p.pr) DIAG.forEach(([a, b]) => step(a, b));
  }
  return out;
}

// 相手陣（成れるゾーン）
export const inPromoZone = (owner, y) => (owner === 0 ? y <= 2 : y >= 6);

// その段に行き所のない駒か（先手基準で y=0 が最奥）
function deadEnd(t, owner, y) {
  const rank = owner === 0 ? y : SIZE - 1 - y; // 0 = 最奥
  if (t === 'P' || t === 'L') return rank === 0;
  if (t === 'N') return rank <= 1;
  return false;
}

export function promotionOptions(piece, fromY, toY) {
  if (piece.pr || !PROMOTABLE.has(piece.t)) return { can: false, must: false };
  const can = inPromoZone(piece.o, fromY) || inPromoZone(piece.o, toY);
  const must = deadEnd(piece.t, piece.o, toY);
  return { can, must };
}

export function canDrop(board, owner, t, to) {
  if (board[to]) return false;
  const x = to % SIZE, y = Math.floor(to / SIZE);
  if (deadEnd(t, owner, y)) return false;
  if (t === 'P') {
    for (let yy = 0; yy < SIZE; yy++) {
      const q = board[idx(x, yy)];
      if (q && q.o === owner && q.t === 'P' && !q.pr) return false; // 二歩
    }
  }
  return true;
}

// move: { from, to, promote } または { drop: 'P', to }
export function isLegalMove(board, hands, owner, move) {
  if (!move || typeof move.to !== 'number' || move.to < 0 || move.to >= SIZE * SIZE) return false;
  if (move.drop) {
    if (!HAND_TYPES.includes(move.drop)) return false;
    if (!(hands[owner][move.drop] > 0)) return false;
    return canDrop(board, owner, move.drop, move.to);
  }
  if (typeof move.from !== 'number' || move.from < 0 || move.from >= SIZE * SIZE) return false;
  const p = board[move.from];
  if (!p || p.o !== owner) return false;
  const fx = move.from % SIZE, fy = Math.floor(move.from / SIZE);
  if (!pieceTargets(board, fx, fy).includes(move.to)) return false;
  const ty = Math.floor(move.to / SIZE);
  const { can, must } = promotionOptions(p, fy, ty);
  if (move.promote && !can) return false;
  if (must && !move.promote) return false;
  return true;
}

// 盤と持ち駒を破壊的に更新し、結果を返す
export function applyMove(board, hands, owner, move) {
  if (move.drop) {
    hands[owner][move.drop]--;
    board[move.to] = { t: move.drop, o: owner, pr: false };
    return { captured: null, piece: board[move.to], cooldown: DROP_COOLDOWN[move.drop] };
  }
  const p = board[move.from];
  const cooldown = moveCooldown(p);
  const captured = board[move.to];
  if (captured && captured.t !== 'K') hands[owner][captured.t]++;
  board[move.from] = null;
  board[move.to] = { t: p.t, o: p.o, pr: p.pr || !!move.promote };
  return { captured, piece: board[move.to], cooldown };
}

export function legalMoves(board, hands, owner) {
  const out = [];
  for (let i = 0; i < SIZE * SIZE; i++) {
    const p = board[i];
    if (!p || p.o !== owner) continue;
    const fx = i % SIZE, fy = Math.floor(i / SIZE);
    for (const to of pieceTargets(board, fx, fy)) {
      const { can, must } = promotionOptions(p, fy, Math.floor(to / SIZE));
      if (!must) out.push({ from: i, to, promote: false });
      if (can) out.push({ from: i, to, promote: true });
    }
  }
  for (const t of HAND_TYPES) {
    if (!(hands[owner][t] > 0)) continue;
    for (let to = 0; to < SIZE * SIZE; to++) {
      if (canDrop(board, owner, t, to)) out.push({ drop: t, to });
    }
  }
  return out;
}

// 各マスに対する、その陣営の最も安い攻め駒の価値（利きがなければ Infinity）
export function attackMap(board, owner) {
  const map = new Array(SIZE * SIZE).fill(Infinity);
  const cnt = new Array(SIZE * SIZE).fill(0);
  for (let i = 0; i < SIZE * SIZE; i++) {
    const p = board[i];
    if (!p || p.o !== owner) continue;
    const v = pieceValue(p);
    // 自駒への利き（＝紐）も数えるため、所有者判定をしない版で求める
    for (const to of rawTargets(board, i)) {
      cnt[to]++;
      if (v < map[to]) map[to] = v;
    }
  }
  return { min: map, count: cnt };
}

// 自駒のマスも含めた利き
function rawTargets(board, i) {
  const p = board[i];
  // 自駒を一時的に「相手駒」扱いにして利き先に含める
  const copy = board.map((q, j) => (q && q.o === p.o && j !== i ? { t: q.t, o: 1 - p.o, pr: q.pr } : q));
  return pieceTargets(copy, i % SIZE, Math.floor(i / SIZE));
}

export function findKing(board, owner) {
  return board.findIndex((p) => p && p.t === 'K' && p.o === owner);
}
