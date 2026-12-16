/* Chess bot: negamax with alpha-beta pruning, iterative deepening, a capture-only quiescence search
 * and a material + piece-square evaluation.
 *
 * chess.js generates moves far too slowly to search with (about 0.6 ms per node), so the bot keeps its
 * own board and move generator (0x88 layout). Tests check it against chess.js with perft counts and
 * check that every move it picks is accepted by the game module. */
const mod = require("../../public/chess.js");
const Chess = mod.Chess || mod;

const WHITE = 0, BLACK = 1;
const PAWN = 1, KNIGHT = 2, BISHOP = 3, ROOK = 4, QUEEN = 5, KING = 6;
const PIECE_LETTER = { p: PAWN, n: KNIGHT, b: BISHOP, r: ROOK, q: QUEEN, k: KING };
const LETTER = ".pnbrqk";
const VALUE = [0, 100, 320, 330, 500, 900, 0];
const MATE = 30000;
const INF = 1e9;

const KNIGHT_STEPS = [33, 31, 18, 14, -14, -18, -31, -33];
const KING_STEPS = [1, -1, 16, -16, 17, 15, -17, -15];
const BISHOP_DIRS = [17, 15, -17, -15];
const ROOK_DIRS = [1, -1, 16, -16];

// A move is packed in an integer: from | to << 8 | flags << 16 | promotion << 24.
const F_CAPTURE = 1, F_EP = 2, F_CASTLE = 4, F_DOUBLE = 8;
const from = (m) => m & 255;
const to = (m) => (m >> 8) & 255;
const flagsOf = (m) => (m >> 16) & 15;
const promoOf = (m) => m >> 24;
const pack = (f, t, flags = 0, promo = 0) => f | (t << 8) | (flags << 16) | (promo << 24);

// Castling rights: 1 white king side, 2 white queen side, 4 black king side, 8 black queen side.
const RIGHTS_LOST = new Int8Array(128).fill(15);
RIGHTS_LOST[0x00] = ~2 & 15; RIGHTS_LOST[0x04] = ~3 & 15; RIGHTS_LOST[0x07] = ~1 & 15;
RIGHTS_LOST[0x70] = ~8 & 15; RIGHTS_LOST[0x74] = ~12 & 15; RIGHTS_LOST[0x77] = ~4 & 15;

const squareName = (sq) => String.fromCharCode(97 + (sq & 7)) + ((sq >> 4) + 1);
const squareFrom = (name) => (name.charCodeAt(0) - 97) + (Number(name[1]) - 1) * 16;

class Board {
  constructor(fen) {
    this.b = new Int8Array(128);
    this.kings = [0, 0];
    this.stack = [];
    const [placement, side, castling, ep, half] = fen.split(" ");
    let rank = 7, file = 0;
    for (const ch of placement) {
      if (ch === "/") { rank--; file = 0; } else if (ch >= "1" && ch <= "8") file += Number(ch); else {
        const color = ch === ch.toLowerCase() ? BLACK : WHITE;
        const piece = PIECE_LETTER[ch.toLowerCase()] | (color << 3);
        const sq = rank * 16 + file++;
        this.b[sq] = piece;
        if ((piece & 7) === KING) this.kings[color] = sq;
      }
    }
    this.side = side === "b" ? BLACK : WHITE;
    this.rights = (castling.includes("K") ? 1 : 0) | (castling.includes("Q") ? 2 : 0) | (castling.includes("k") ? 4 : 0) | (castling.includes("q") ? 8 : 0);
    this.ep = ep && ep !== "-" ? squareFrom(ep) : -1;
    this.half = Number(half) || 0;
  }

  /* Placement, side to move and castling rights, the part of a FEN that tells repeated positions apart. */
  key() {
    let out = "";
    for (let rank = 7; rank >= 0; rank--) {
      let empty = 0;
      for (let file = 0; file < 8; file++) {
        const piece = this.b[rank * 16 + file];
        if (!piece) { empty++; continue; }
        if (empty) { out += empty; empty = 0; }
        const letter = LETTER[piece & 7];
        out += piece >> 3 ? letter : letter.toUpperCase();
      }
      if (empty) out += empty;
      if (rank) out += "/";
    }
    const rights = (this.rights & 1 ? "K" : "") + (this.rights & 2 ? "Q" : "") + (this.rights & 4 ? "k" : "") + (this.rights & 8 ? "q" : "");
    return `${out} ${this.side ? "b" : "w"} ${rights || "-"}`;
  }

  /* Is sq attacked by a piece of color `by`? */
  attacked(sq, by) {
    const b = this.b, hi = by << 3;
    const pawnFrom = by === WHITE ? [-15, -17] : [15, 17];
    for (const step of pawnFrom) {
      const s = sq + step;
      if (!(s & 0x88) && b[s] === (PAWN | hi)) return true;
    }
    for (const step of KNIGHT_STEPS) {
      const s = sq + step;
      if (!(s & 0x88) && b[s] === (KNIGHT | hi)) return true;
    }
    for (const step of KING_STEPS) {
      const s = sq + step;
      if (!(s & 0x88) && b[s] === (KING | hi)) return true;
    }
    for (const step of BISHOP_DIRS) {
      for (let s = sq + step; !(s & 0x88); s += step) {
        const piece = b[s];
        if (piece) {
          if (piece === (BISHOP | hi) || piece === (QUEEN | hi)) return true;
          break;
        }
      }
    }
    for (const step of ROOK_DIRS) {
      for (let s = sq + step; !(s & 0x88); s += step) {
        const piece = b[s];
        if (piece) {
          if (piece === (ROOK | hi) || piece === (QUEEN | hi)) return true;
          break;
        }
      }
    }
    return false;
  }

  inCheck() {
    return this.attacked(this.kings[this.side], this.side ^ 1);
  }

  /* Pseudo-legal moves: they may leave the mover's own king attacked, which make() rejects. */
  generate(capturesOnly = false) {
    const b = this.b, side = this.side, mine = side << 3, out = [];
    const pushPromotions = (f, t, flags) => {
      for (const promo of [QUEEN, ROOK, BISHOP, KNIGHT]) out.push(pack(f, t, flags, promo));
    };
    for (let sq = 0; sq < 120; sq++) {
      if (sq & 0x88) { sq += 7; continue; }
      const piece = b[sq];
      if (!piece || (piece >> 3) !== side) continue;
      const type = piece & 7;
      if (type === PAWN) {
        const dir = side === WHITE ? 16 : -16;
        const rank = sq >> 4;
        const lastStep = side === WHITE ? 6 : 1;
        const startRank = side === WHITE ? 1 : 6;
        const ahead = sq + dir;
        if (!b[ahead]) {
          if (rank === lastStep) pushPromotions(sq, ahead, 0);
          else if (!capturesOnly) {
            out.push(pack(sq, ahead));
            if (rank === startRank && !b[ahead + dir]) out.push(pack(sq, ahead + dir, F_DOUBLE));
          }
        }
        for (const side2 of [-1, 1]) {
          const target = ahead + side2;
          if (target & 0x88) continue;
          const there = b[target];
          if (there && (there >> 3) !== side) {
            if (rank === lastStep) pushPromotions(sq, target, F_CAPTURE);
            else out.push(pack(sq, target, F_CAPTURE));
          } else if (target === this.ep && !there) out.push(pack(sq, target, F_CAPTURE | F_EP));
        }
        continue;
      }
      if (type === KNIGHT || type === KING) {
        for (const step of type === KNIGHT ? KNIGHT_STEPS : KING_STEPS) {
          const target = sq + step;
          if (target & 0x88) continue;
          const there = b[target];
          if (!there) { if (!capturesOnly) out.push(pack(sq, target)); } else if ((there >> 3) !== side) out.push(pack(sq, target, F_CAPTURE));
        }
        continue;
      }
      const dirs = type === BISHOP ? BISHOP_DIRS : type === ROOK ? ROOK_DIRS : KING_STEPS;
      for (const step of dirs) {
        for (let target = sq + step; !(target & 0x88); target += step) {
          const there = b[target];
          if (!there) { if (!capturesOnly) out.push(pack(sq, target)); continue; }
          if ((there >> 3) !== side) out.push(pack(sq, target, F_CAPTURE));
          break;
        }
      }
    }
    if (!capturesOnly) this.generateCastles(out, side, mine);
    return out;
  }

  generateCastles(out, side, mine) {
    const b = this.b, base = side === WHITE ? 0 : 0x70, enemy = side ^ 1;
    if (b[base + 4] !== (KING | mine) || this.attacked(base + 4, enemy)) return;
    const kingSide = side === WHITE ? 1 : 4, queenSide = side === WHITE ? 2 : 8;
    if ((this.rights & kingSide) && b[base + 7] === (ROOK | mine) && !b[base + 5] && !b[base + 6] &&
      !this.attacked(base + 5, enemy) && !this.attacked(base + 6, enemy)) out.push(pack(base + 4, base + 6, F_CASTLE));
    if ((this.rights & queenSide) && b[base] === (ROOK | mine) && !b[base + 1] && !b[base + 2] && !b[base + 3] &&
      !this.attacked(base + 3, enemy) && !this.attacked(base + 2, enemy)) out.push(pack(base + 4, base + 2, F_CASTLE));
  }

  /* Play m. Returns false (and leaves the board as it was) if it leaves the mover's king in check. */
  make(m) {
    const b = this.b, f = from(m), t = to(m), flags = flagsOf(m), promo = promoOf(m);
    const piece = b[f], side = this.side;
    let captured = b[t];
    let capturedSquare = t;
    if (flags & F_EP) {
      capturedSquare = t + (side === WHITE ? -16 : 16);
      captured = b[capturedSquare];
    }
    this.stack.push([m, captured, this.rights, this.ep, this.half]);
    b[capturedSquare] = 0;
    b[t] = promo ? (promo | (side << 3)) : piece;
    b[f] = 0;
    if (flags & F_CASTLE) {
      if (t > f) { b[t - 1] = b[t + 1]; b[t + 1] = 0; } else { b[t + 1] = b[t - 2]; b[t - 2] = 0; }
    }
    if ((piece & 7) === KING) this.kings[side] = t;
    this.rights &= RIGHTS_LOST[f] & RIGHTS_LOST[t];
    this.ep = flags & F_DOUBLE ? (f + t) >> 1 : -1;
    this.half = (piece & 7) === PAWN || captured ? 0 : this.half + 1;
    this.side ^= 1;
    if (this.attacked(this.kings[side], this.side)) {
      this.unmake();
      return false;
    }
    return true;
  }

  unmake() {
    const [m, captured, rights, ep, half] = this.stack.pop();
    const b = this.b, f = from(m), t = to(m), flags = flagsOf(m), promo = promoOf(m);
    this.side ^= 1;
    const side = this.side;
    const piece = promo ? (PAWN | (side << 3)) : b[t];
    b[f] = piece;
    b[t] = 0;
    if (flags & F_EP) b[t + (side === WHITE ? -16 : 16)] = captured;
    else b[t] = captured;
    if (flags & F_CASTLE) {
      if (t > f) { b[t + 1] = b[t - 1]; b[t - 1] = 0; } else { b[t - 2] = b[t + 1]; b[t + 1] = 0; }
    }
    if ((piece & 7) === KING) this.kings[side] = f;
    this.rights = rights;
    this.ep = ep;
    this.half = half;
  }

  legalMoves() {
    const out = [];
    for (const m of this.generate()) {
      if (this.make(m)) { out.push(m); this.unmake(); }
    }
    return out;
  }
}

/* Piece-square tables, written the way a board is drawn: the first row is rank 8. */
const PST = [null,
  [0, 0, 0, 0, 0, 0, 0, 0, 50, 50, 50, 50, 50, 50, 50, 50, 10, 10, 20, 30, 30, 20, 10, 10, 5, 5, 10, 25, 25, 10, 5, 5, 0, 0, 0, 20, 20, 0, 0, 0, 5, -5, -10, 0, 0, -10, -5, 5, 5, 10, 10, -20, -20, 10, 10, 5, 0, 0, 0, 0, 0, 0, 0, 0],
  [-50, -40, -30, -30, -30, -30, -40, -50, -40, -20, 0, 0, 0, 0, -20, -40, -30, 0, 10, 15, 15, 10, 0, -30, -30, 5, 15, 20, 20, 15, 5, -30, -30, 0, 15, 20, 20, 15, 0, -30, -30, 5, 10, 15, 15, 10, 5, -30, -40, -20, 0, 5, 5, 0, -20, -40, -50, -40, -30, -30, -30, -30, -40, -50],
  [-20, -10, -10, -10, -10, -10, -10, -20, -10, 0, 0, 0, 0, 0, 0, -10, -10, 0, 5, 10, 10, 5, 0, -10, -10, 5, 5, 10, 10, 5, 5, -10, -10, 0, 10, 10, 10, 10, 0, -10, -10, 10, 10, 10, 10, 10, 10, -10, -10, 5, 0, 0, 0, 0, 5, -10, -20, -10, -10, -10, -10, -10, -10, -20],
  [0, 0, 0, 0, 0, 0, 0, 0, 5, 10, 10, 10, 10, 10, 10, 5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, 0, 0, 0, 5, 5, 0, 0, 0],
  [-20, -10, -10, -5, -5, -10, -10, -20, -10, 0, 0, 0, 0, 0, 0, -10, -10, 0, 5, 5, 5, 5, 0, -10, -5, 0, 5, 5, 5, 5, 0, -5, 0, 0, 5, 5, 5, 5, 0, -5, -10, 5, 5, 5, 5, 5, 0, -10, -10, 0, 5, 0, 0, 0, 0, -10, -20, -10, -10, -5, -5, -10, -10, -20],
  [-30, -40, -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40, -30, -20, -30, -30, -40, -40, -30, -30, -20, -10, -20, -20, -20, -20, -20, -20, -10, 20, 20, 0, 0, 0, 0, 20, 20, 20, 30, 10, 0, 0, 10, 30, 20],
];
const KING_END = [-50, -40, -30, -20, -20, -30, -40, -50, -30, -20, -10, 0, 0, -10, -20, -30, -30, -10, 20, 30, 30, 20, -10, -30, -30, -10, 30, 40, 40, 30, -10, -30, -30, -10, 30, 40, 40, 30, -10, -30, -30, -10, 20, 30, 30, 20, -10, -30, -30, -30, 0, 0, 0, 0, -30, -30, -50, -30, -30, -30, -30, -30, -30, -50];

/* Score for the side to move, in centipawns. */
function evaluate(board) {
  const b = board.b;
  let score = 0, material = 0;
  for (let sq = 0; sq < 120; sq++) {
    if (sq & 0x88) { sq += 7; continue; }
    const piece = b[sq];
    if (piece && (piece & 7) !== PAWN && (piece & 7) !== KING) material += VALUE[piece & 7];
  }
  const endgame = material <= 2600;
  for (let sq = 0; sq < 120; sq++) {
    if (sq & 0x88) { sq += 7; continue; }
    const piece = b[sq];
    if (!piece) continue;
    const type = piece & 7, color = piece >> 3;
    const file = sq & 7, rank = sq >> 4;
    const row = color === WHITE ? 7 - rank : rank;
    const table = type === KING && endgame ? KING_END : PST[type];
    const value = VALUE[type] + table[row * 8 + file];
    score += color === WHITE ? value : -value;
  }
  return board.side === WHITE ? score : -score;
}

class Search {
  constructor(board, { deadline, random }) {
    this.board = board;
    this.deadline = deadline;
    this.random = random;
    this.nodes = 0;
    this.stopped = false;
    this.killers = Array.from({ length: 64 }, () => [0, 0]);
    this.history = new Int32Array(128 * 128);
  }

  order(moves, ply, first = 0) {
    const b = this.board.b;
    const scored = moves.map((m) => {
      let score = 0;
      if (m === first) score = 1e6;
      else if (flagsOf(m) & F_CAPTURE) {
        const victim = flagsOf(m) & F_EP ? PAWN : b[to(m)] & 7;
        score = 10000 + VALUE[victim] * 10 - (b[from(m)] & 7);
      } else if (this.killers[ply]?.[0] === m) score = 9000;
      else if (this.killers[ply]?.[1] === m) score = 8900;
      else score = this.history[from(m) * 128 + to(m)];
      if (promoOf(m)) score += 9500 + VALUE[promoOf(m)];
      return [score, m];
    });
    scored.sort((x, y) => y[0] - x[0]);
    return scored.map((x) => x[1]);
  }

  tick() {
    if ((++this.nodes & 1023) === 0 && Date.now() > this.deadline) this.stopped = true;
    return this.stopped;
  }

  quiescence(alpha, beta, ply) {
    if (this.tick()) return 0;
    const stand = evaluate(this.board);
    if (stand >= beta) return stand;
    if (stand > alpha) alpha = stand;
    if (ply > 40) return stand;
    for (const m of this.order(this.board.generate(true), ply)) {
      if (!this.board.make(m)) continue;
      const score = -this.quiescence(-beta, -alpha, ply + 1);
      this.board.unmake();
      if (this.stopped) return 0;
      if (score >= beta) return score;
      if (score > alpha) alpha = score;
    }
    return alpha;
  }

  negamax(depth, alpha, beta, ply) {
    if (this.tick()) return 0;
    const board = this.board;
    if (board.half >= 100) return 0;
    const check = board.inCheck();
    if (check && ply < 40) depth++;
    if (depth <= 0) return this.quiescence(alpha, beta, ply);
    let legal = 0, best = -INF;
    for (const m of this.order(board.generate(), ply)) {
      if (!board.make(m)) continue;
      legal++;
      const score = -this.negamax(depth - 1, -beta, -alpha, ply + 1);
      board.unmake();
      if (this.stopped) return 0;
      if (score > best) best = score;
      if (score > alpha) alpha = score;
      if (alpha >= beta) {
        if (!(flagsOf(m) & F_CAPTURE)) {
          const k = this.killers[ply];
          if (k && k[0] !== m) { k[1] = k[0]; k[0] = m; }
          this.history[from(m) * 128 + to(m)] += depth * depth;
        }
        break;
      }
    }
    if (!legal) return check ? -MATE + ply : 0;
    return best;
  }

  /* Score every root move at the given depth. exact: search each with a full window, so the scores can
   * be compared (the easier levels pick among near-equal moves). */
  root(moves, depth, exact, seen) {
    const board = this.board;
    const out = [];
    let alpha = -INF;
    for (const m of moves) {
      board.make(m);
      let score = -this.negamax(depth - 1, -INF, exact ? INF : -alpha, 1);
      if (!this.stopped && (seen.get(board.key()) || 0) >= 2) score = Math.min(score, 0);
      board.unmake();
      if (this.stopped) return null;
      out.push([score, m]);
      if (!exact && score > alpha) alpha = score;
    }
    return out;
  }
}

const LEVELS = {
  easy: { depth: 2, ms: 120, noise: 150, exact: true },
  medium: { depth: 4, ms: 500, noise: 20, exact: true },
  hard: { depth: 9, ms: 1500, noise: 0, exact: false },
};

const uci = (m) => squareName(from(m)) + squareName(to(m)) + (promoOf(m) ? LETTER[promoOf(m)] : "");

/* How many times each position has occurred, from the moves played so far. */
function seenPositions(moves) {
  const seen = new Map();
  if (moves.length < 8) return seen;
  const replay = new Chess();
  for (const move of moves) {
    replay.move(move);
    const key = replay.fen().split(" ").slice(0, 3).join(" ");
    seen.set(key, (seen.get(key) || 0) + 1);
  }
  return seen;
}

function choose(game, pos, { level = "medium", random = Math.random, moves = [] } = {}) {
  const setting = LEVELS[level] || LEVELS.medium;
  const board = new Board(pos.fen());
  const legal = board.legalMoves();
  if (!legal.length) return null;
  if (legal.length === 1) return uci(legal[0]);
  const seen = setting.depth > 1 ? seenPositions(moves) : new Map();
  const search = new Search(board, { deadline: Date.now() + setting.ms, random });
  let scored = null;
  let ordered = legal;
  for (let depth = 1; depth <= setting.depth; depth++) {
    const result = search.root(ordered, depth, setting.exact || depth === 1, seen);
    if (!result) break;
    scored = result;
    result.sort((a, c) => c[0] - a[0]);
    ordered = result.map((x) => x[1]);
    // A forced mate cannot be improved on by looking further.
    if (result[0][0] > MATE - 100) break;
  }
  if (!scored) scored = legal.map((m) => [0, m]);
  if (setting.noise) for (const entry of scored) entry[0] += (random() - 0.5) * 2 * setting.noise;
  scored.sort((a, c) => c[0] - a[0]);
  return uci(scored[0][1]);
}

module.exports = { choose, levels: Object.keys(LEVELS), _internals: { Board, evaluate } };
