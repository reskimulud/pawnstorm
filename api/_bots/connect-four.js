/* Connect Four bot: negamax with alpha-beta pruning and iterative deepening. Everything is visible
 * and a move has at most seven choices, so deep search is cheap. The evaluation counts the open
 * four-cell windows each side can still complete, plus a small bonus for the centre column. */
const ROWS = 6, COLS = 7;
const WIN = 100000;
const CENTER_FIRST = [3, 2, 4, 1, 5, 0, 6];
const LETTERS = "ABCDEFG";

// Every window of four cells that could become a line, as cell indices (row * 7 + col).
const WINDOWS = [];
for (let r = 0; r < ROWS; r++) {
  for (let c = 0; c < COLS; c++) {
    for (const [dr, dc] of [[0, 1], [1, 0], [1, 1], [1, -1]]) {
      const cells = [];
      for (let k = 0; k < 4; k++) {
        const rr = r + dr * k, cc = c + dc * k;
        if (rr < 0 || rr >= ROWS || cc < 0 || cc >= COLS) break;
        cells.push(rr * COLS + cc);
      }
      if (cells.length === 4) WINDOWS.push(cells);
    }
  }
}

class Position {
  constructor(pos, me) {
    this.cells = new Int8Array(ROWS * COLS);
    this.heights = new Int8Array(COLS);
    this.moves = 0;
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const mark = pos.board[r][c];
        if (!mark) continue;
        this.cells[r * COLS + c] = mark === me ? 1 : 2;
        this.heights[c] = Math.max(this.heights[c], r + 1);
        this.moves++;
      }
    }
  }

  /* Drop for player p (1 = the bot, 2 = its opponent). Returns true if that wins. */
  drop(col, p) {
    const row = this.heights[col]++;
    this.cells[row * COLS + col] = p;
    this.moves++;
    return this.connects(row, col, p);
  }

  undo(col) {
    const row = --this.heights[col];
    this.cells[row * COLS + col] = 0;
    this.moves--;
  }

  connects(row, col, p) {
    for (const [dr, dc] of [[0, 1], [1, 0], [1, 1], [1, -1]]) {
      let count = 1;
      for (const sign of [1, -1]) {
        for (let step = 1; step < 4; step++) {
          const r = row + dr * step * sign, c = col + dc * step * sign;
          if (r < 0 || r >= ROWS || c < 0 || c >= COLS || this.cells[r * COLS + c] !== p) break;
          count++;
        }
      }
      if (count >= 4) return true;
    }
    return false;
  }

  open(col) {
    return this.heights[col] < ROWS;
  }

  /* From the bot's side: positive is good for it. */
  evaluate() {
    let score = 0;
    for (let r = 0; r < ROWS; r++) {
      const mark = this.cells[r * COLS + 3];
      if (mark) score += mark === 1 ? 3 : -3;
    }
    for (const w of WINDOWS) {
      let mine = 0, theirs = 0;
      for (const cell of w) {
        const mark = this.cells[cell];
        if (mark === 1) mine++; else if (mark === 2) theirs++;
      }
      if (mine && theirs) continue;
      if (mine === 3) score += 5; else if (mine === 2) score += 2;
      else if (theirs === 3) score -= 5; else if (theirs === 2) score -= 2;
    }
    return score;
  }
}

class Search {
  constructor(position, deadline) {
    this.position = position;
    this.deadline = deadline;
    this.nodes = 0;
    this.stopped = false;
    this.table = new Map(); // positions already searched: key -> [depth, score, bound]
  }

  /* p is the player to move; the score is from p's side. Scores are stored by the depth they were
   * searched to, so a position reached by another order of moves is not searched twice. */
  negamax(depth, alpha, beta, p, ply) {
    if ((++this.nodes & 1023) === 0 && Date.now() > this.deadline) this.stopped = true;
    if (this.stopped) return 0;
    const pos = this.position;
    if (pos.moves === ROWS * COLS) return 0;
    if (depth === 0) return p === 1 ? pos.evaluate() : -pos.evaluate();
    const key = `${p}${pos.cells.join("")}`;
    const known = this.table.get(key);
    if (known && known[0] >= depth) {
      if (known[2] === 0) return known[1];
      if (known[2] === 1 && known[1] >= beta) return known[1];
      if (known[2] === -1 && known[1] <= alpha) return known[1];
    }
    const originalAlpha = alpha;
    let best = -Infinity;
    for (const col of CENTER_FIRST) {
      if (!pos.open(col)) continue;
      let score;
      if (pos.drop(col, p)) score = WIN - ply;
      else score = -this.negamax(depth - 1, -beta, -alpha, 3 - p, ply + 1);
      pos.undo(col);
      if (this.stopped) return 0;
      if (score > best) best = score;
      if (score > alpha) alpha = score;
      if (alpha >= beta) break;
    }
    // 0: exact, 1: at least this (cut off), -1: at most this.
    this.table.set(key, [depth, best, best >= beta ? 1 : best <= originalAlpha ? -1 : 0]);
    return best;
  }
}

const LEVELS = {
  easy: { depth: 2, ms: 100, slip: 0.3 },
  medium: { depth: 5, ms: 400, slip: 0 },
  hard: { depth: 20, ms: 1500, slip: 0 },
};

function choose(game, pos, { color, level = "medium", random = Math.random } = {}) {
  const setting = LEVELS[level] || LEVELS.medium;
  const position = new Position(pos, color);
  const cols = CENTER_FIRST.filter((col) => position.open(col));
  if (!cols.length) return null;
  const search = new Search(position, Date.now() + setting.ms);
  let scores = null;
  for (let depth = 1; depth <= setting.depth; depth++) {
    const round = [];
    for (const col of cols) {
      let score;
      if (position.drop(col, 1)) score = WIN;
      else score = -search.negamax(depth - 1, -Infinity, Infinity, 2, 1);
      position.undo(col);
      if (search.stopped) break;
      round.push([score, col]);
    }
    if (search.stopped) break;
    scores = round;
    if (round.some(([score]) => score >= WIN - 50)) break;
  }
  if (!scores) scores = cols.map((col) => [0, col]);
  // An easy bot sometimes plays a random column, but it still takes a win that is on the board.
  if (setting.slip && random() < setting.slip && !scores.some(([score]) => score >= WIN)) {
    return LETTERS[cols[Math.floor(random() * cols.length)]];
  }
  const top = Math.max(...scores.map(([score]) => score));
  const best = scores.filter(([score]) => score === top);
  return LETTERS[best[Math.floor(random() * best.length)][1]];
}

module.exports = { choose, levels: Object.keys(LEVELS) };
