/* Classic Connect Four: 7 columns by 6 rows, discs fall to the lowest free row. */
const SEATS = { w: "Player 1", b: "Player 2" };
const COLS = 7;
const ROWS = 6;
const COLUMN = "ABCDEFG";

const other = (seat) => (seat === "w" ? "b" : "w");
const columnOf = (letter) => COLUMN.indexOf(String(letter).toUpperCase());

function freshPosition() {
  return {
    board: Array.from({ length: ROWS }, () => Array(COLS).fill(null)),
    turn: "w",
    winner: null,
    lastMove: null,
  };
}

const dropRow = (pos, col) => pos.board.findIndex((row) => !row[col]);

/* Four in a row through the disc just played: across, down, or either diagonal. */
function connects(pos, row, col, seat) {
  for (const [dr, dc] of [[0, 1], [1, 0], [1, 1], [1, -1]]) {
    let count = 1;
    for (const sign of [1, -1]) {
      for (let step = 1; step < 4; step++) {
        const r = row + dr * step * sign, c = col + dc * step * sign;
        if (r < 0 || r >= ROWS || c < 0 || c >= COLS || pos.board[r][c] !== seat) break;
        count++;
      }
    }
    if (count >= 4) return true;
  }
  return false;
}

function play(pos, input) {
  const col = columnOf(String(input).trim());
  if (col < 0) return null;
  const row = dropRow(pos, col);
  if (row < 0) return null;
  const seat = pos.turn;
  pos.board[row][col] = seat;
  if (connects(pos, row, col, seat)) pos.winner = seat;
  pos.lastMove = { col, row, color: seat };
  pos.turn = other(seat);
  return COLUMN[col];
}

function replay(moves) {
  const pos = freshPosition();
  for (const move of moves) {
    if (!play(pos, move)) throw new Error(`Stored Connect Four move '${move}' is not legal.`);
  }
  return pos;
}

function ending(pos) {
  if (pos.winner) return { winner: pos.winner, result: `${SEATS[pos.winner]} connects four and wins.` };
  if (pos.board[ROWS - 1].every(Boolean)) return { winner: null, result: "Draw: the board is full." };
  return null;
}

function legalMoves(pos) {
  return COLUMN.split("").filter((_, col) => dropRow(pos, col) >= 0).map((letter) => ({ column: letter }));
}

const moveNames = (pos) => legalMoves(pos).map(({ column }) => column);

function view(pos) {
  return {
    board: pos.board.map((row) => row.slice()),
    last_move: pos.lastMove ? { ...pos.lastMove } : null,
  };
}

function describe(v) {
  const mark = (seat) => (seat === "w" ? "R" : seat === "b" ? "Y" : ".");
  const lines = [
    "Connect Four: 7 columns (A-G) by 6 rows. Drop a disc with a column letter, for example D, and it falls to the lowest free row.",
    "Four discs in a row wins: across, down, or diagonally. A full board with no four is a draw.",
    `R is ${SEATS.w} (red), Y is ${SEATS.b} (yellow). To move: ${v.turn_name}.`,
    "   A B C D E F G",
  ];
  for (let row = ROWS - 1; row >= 0; row--) {
    lines.push(`${row + 1}  ${v.board[row].map(mark).join(" ")}`);
  }
  lines.push("Row 1 is the bottom, row 6 the top.");
  return lines;
}

module.exports = {
  id: "connect-four",
  name: "Connect Four",
  seats: SEATS,
  rated: true,
  icon: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16M15 4v16M3 9.3h18M3 14.7h18"/>',
  moveHelp: "a column letter A-G (for example D); the disc falls to the lowest free row",
  moveExample: "D",
  maxMoveLength: 2,
  draws: false,
  defaultTimeControl: { base_ms: 900000, inc_ms: 10000 },
  replay,
  turn: (pos) => pos.turn,
  play,
  ending,
  legalMoves,
  moveNames,
  view,
  describe,
};
