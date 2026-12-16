/* Ultimate Tic-Tac-Toe bot: Monte Carlo tree search (UCT). The game is fully visible but has no
 * good hand-written evaluation, which is where MCTS does well: it judges a move by playing many
 * random games from it. Rollouts take a small board win when one is on offer, which makes them
 * a lot more informative than purely random play. */
const LINES = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];
const OPEN = 0, DRAW = 3;

/* The state is flat typed arrays: cells[board * 9 + cell] is 0, 1 or 2; winners[board] is 0 (open),
 * 1, 2 (a player's board) or 3 (full, no line). active is the board that must be played, or -1. */
class State {
  constructor() {
    this.cells = new Int8Array(81);
    this.winners = new Int8Array(9);
    this.active = -1;
    this.turn = 1;
    this.result = 0; // 0 running, 1 or 2 a winner, 3 draw
  }

  static from(pos, me) {
    const s = new State();
    const mark = (seat) => (seat === me ? 1 : 2);
    for (let b = 0; b < 9; b++) {
      for (let c = 0; c < 9; c++) if (pos.boards[b][c]) s.cells[b * 9 + c] = mark(pos.boards[b][c]);
      s.winners[b] = pos.winners[b] ? mark(pos.winners[b]) : pos.boards[b].every(Boolean) ? DRAW : OPEN;
    }
    s.active = pos.activeBoard === null ? -1 : pos.activeBoard;
    s.turn = mark(pos.turn);
    return s;
  }

  copyFrom(other) {
    this.cells.set(other.cells);
    this.winners.set(other.winners);
    this.active = other.active;
    this.turn = other.turn;
    this.result = other.result;
  }

  moves(out) {
    out.length = 0;
    for (let b = this.active >= 0 ? this.active : 0; b < (this.active >= 0 ? this.active + 1 : 9); b++) {
      if (this.winners[b] !== OPEN) continue;
      for (let c = 0; c < 9; c++) if (!this.cells[b * 9 + c]) out.push(b * 9 + c);
    }
    return out;
  }

  /* Would this move win its small board? */
  winsBoard(move) {
    const b = (move / 9) | 0, c = move % 9, t = this.turn, base = b * 9;
    for (const line of LINES) {
      if (!line.includes(c)) continue;
      if (line.every((cell) => cell === c || this.cells[base + cell] === t)) return true;
    }
    return false;
  }

  play(move) {
    const b = (move / 9) | 0, c = move % 9, t = this.turn, base = b * 9;
    this.cells[base + c] = t;
    if (this.winsBoardAfter(base, t)) this.winners[b] = t;
    else {
      let full = true;
      for (let i = 0; i < 9; i++) if (!this.cells[base + i]) { full = false; break; }
      if (full) this.winners[b] = DRAW;
    }
    this.active = this.winners[c] !== OPEN ? -1 : c;
    this.turn = 3 - t;
    this.settle();
  }

  winsBoardAfter(base, t) {
    for (const [x, y, z] of LINES) {
      if (this.cells[base + x] === t && this.cells[base + y] === t && this.cells[base + z] === t) return true;
    }
    return false;
  }

  settle() {
    for (const player of [1, 2]) {
      for (const [x, y, z] of LINES) {
        if (this.winners[x] === player && this.winners[y] === player && this.winners[z] === player) {
          this.result = player;
          return;
        }
      }
    }
    if (this.winners.every((w) => w !== OPEN)) this.result = DRAW;
  }
}

class Node {
  constructor(parent, move, mover, untried) {
    this.parent = parent;
    this.move = move;
    this.mover = mover; // the player who made `move`
    this.untried = untried;
    this.children = [];
    this.visits = 0;
    this.score = 0; // for the mover
  }
}

function search(root, { iterations, deadline, random, smart }) {
  const scratch = new State();
  const list = [];
  const top = new Node(null, -1, 3 - root.turn, root.moves([]).slice());
  let done = 0;
  while (done < iterations && (done & 31 || Date.now() < deadline)) {
    done++;
    scratch.copyFrom(root);
    let node = top;
    // Select: walk down while every move has been tried, taking the best UCT child.
    while (!node.untried.length && node.children.length && !scratch.result) {
      let best = null, bestValue = -Infinity;
      const logN = Math.log(node.visits);
      for (const child of node.children) {
        const value = child.score / child.visits + 1.4 * Math.sqrt(logN / child.visits);
        if (value > bestValue) { bestValue = value; best = child; }
      }
      node = best;
      scratch.play(node.move);
    }
    // Expand one untried move.
    if (node.untried.length && !scratch.result) {
      const index = Math.floor(random() * node.untried.length);
      const move = node.untried[index];
      node.untried[index] = node.untried[node.untried.length - 1];
      node.untried.pop();
      const mover = scratch.turn;
      scratch.play(move);
      const child = new Node(node, move, mover, scratch.result ? [] : scratch.moves([]).slice());
      node.children.push(child);
      node = child;
    }
    // Roll out to the end of the game.
    let guard = 0;
    while (!scratch.result && guard++ < 90) {
      const moves = scratch.moves(list);
      if (!moves.length) break;
      let move = moves[Math.floor(random() * moves.length)];
      if (smart) {
        for (const candidate of moves) if (scratch.winsBoard(candidate)) { move = candidate; break; }
      }
      scratch.play(move);
    }
    const winner = scratch.result;
    // Back up: a node's score counts for the player who moved into it.
    for (let n = node; n; n = n.parent) {
      n.visits++;
      if (winner === DRAW || !winner) n.score += 0.5;
      else if (winner === n.mover) n.score += 1;
    }
  }
  return top;
}

const LEVELS = {
  easy: { iterations: 120, ms: 80, slip: 0.25, smart: false },
  medium: { iterations: 2500, ms: 500, slip: 0, smart: true },
  hard: { iterations: 60000, ms: 1500, slip: 0, smart: true },
};

function choose(game, pos, { color, level = "medium", random = Math.random } = {}) {
  const setting = LEVELS[level] || LEVELS.medium;
  const state = State.from(pos, color);
  const moves = state.moves([]).slice();
  if (!moves.length) return null;
  const name = (move) => `${(move / 9) | 0}-${move % 9}`;
  if (moves.length === 1) return name(moves[0]);
  if (setting.slip && random() < setting.slip) return name(moves[Math.floor(random() * moves.length)]);
  const root = search(state, { iterations: setting.iterations, deadline: Date.now() + setting.ms, random, smart: setting.smart });
  // The most visited move is the most robust choice.
  const best = root.children.reduce((a, b) => (b.visits > a.visits ? b : a), root.children[0]);
  return name(best.move);
}

module.exports = { choose, levels: Object.keys(LEVELS), _internals: { State } };
