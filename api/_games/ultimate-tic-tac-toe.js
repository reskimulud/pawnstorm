/* Standard Ultimate Tic-Tac-Toe. Board and cell indices are row-major, 0 through 8. */
const SEATS = { w: "X", b: "O" };
const LINES = [
  [0, 1, 2], [3, 4, 5], [6, 7, 8],
  [0, 3, 6], [1, 4, 7], [2, 5, 8],
  [0, 4, 8], [2, 4, 6],
];

const other = (seat) => (seat === "w" ? "b" : "w");
const hasLine = (cells, seat) => LINES.some((line) => line.every((cell) => cells[cell] === seat));
const boardClosed = (pos, board) => !!pos.winners[board] || pos.boards[board].every(Boolean);

function freshPosition() {
  return {
    boards: Array.from({ length: 9 }, () => Array(9).fill(null)),
    winners: Array(9).fill(null),
    activeBoard: null,
    turn: "w",
    lastMove: null,
  };
}

function play(pos, input) {
  const match = /^([0-8])-([0-8])$/.exec(String(input).trim());
  if (!match) return null;
  const board = Number(match[1]), cell = Number(match[2]);
  if ((pos.activeBoard !== null && pos.activeBoard !== board) ||
      boardClosed(pos, board) || pos.boards[board][cell]) return null;

  const seat = pos.turn;
  pos.boards[board][cell] = seat;
  if (hasLine(pos.boards[board], seat)) pos.winners[board] = seat;
  pos.activeBoard = boardClosed(pos, cell) ? null : cell;
  pos.lastMove = { board, cell, color: seat };
  pos.turn = other(seat);
  return `${board}-${cell}`;
}

function replay(moves) {
  const pos = freshPosition();
  for (const move of moves) {
    if (!play(pos, move)) throw new Error(`Stored Ultimate Tic-Tac-Toe move '${move}' is not legal.`);
  }
  return pos;
}

function ending(pos) {
  if (hasLine(pos.winners, "w")) return { winner: "w", result: "X wins the match." };
  if (hasLine(pos.winners, "b")) return { winner: "b", result: "O wins the match." };
  if (pos.winners.every((_, board) => boardClosed(pos, board))) {
    return { winner: null, result: "Draw: all small boards are complete." };
  }
  return null;
}

function legalMoves(pos) {
  const boards = pos.activeBoard === null
    ? Array.from({ length: 9 }, (_, board) => board).filter((board) => !boardClosed(pos, board))
    : [pos.activeBoard];
  return boards.flatMap((board) => pos.boards[board]
    .map((mark, cell) => mark ? null : { board, cell })
    .filter(Boolean));
}

const moveNames = (pos) => legalMoves(pos).map(({ board, cell }) => `${board}-${cell}`);

function view(pos) {
  return {
    boards: pos.boards.map((board) => board.slice()),
    small_winners: pos.winners.slice(),
    small_draws: pos.boards.map((board, index) => !pos.winners[index] && board.every(Boolean)),
    active_board: pos.activeBoard,
    last_move: pos.lastMove ? { ...pos.lastMove } : null,
  };
}

function describe(v) {
  const mark = (seat) => seat ? SEATS[seat] : ".";
  const lines = [
    "Ultimate Tic-Tac-Toe: each move is board-cell, with row-major indices 0-8 (example: 4-2).",
    "The cell index of your move selects the opponent's next small board; if it is closed, they may choose any open board.",
    `To move: ${v.turn_name}. ${v.active_board === null ? "Choose any open board." : `Play in small board ${v.active_board}.`}`,
    "Small boards (index: rows):",
  ];
  for (let board = 0; board < 9; board++) {
    const cells = v.boards[board];
    const rows = [0, 3, 6].map((start) => cells.slice(start, start + 3).map(mark).join(""));
    const state = v.small_winners[board]
      ? `won by ${SEATS[v.small_winners[board]]}`
      : v.small_draws[board] ? "drawn" : "open";
    lines.push(`${board} (${state}): ${rows.join("/")}`);
  }
  lines.push("Small-board winners (0-8): " + v.small_winners.map(mark).join(""));
  return lines;
}

module.exports = {
  id: "ultimate-tic-tac-toe",
  name: "Ultimate Tic-Tac-Toe",
  seats: SEATS,
  rated: false,
  icon: '<rect x="3.2" y="3.2" width="17.6" height="17.6" rx="2"/><path d="M9.1 3.2v17.6M14.9 3.2v17.6M3.2 9.1h17.6M3.2 14.9h17.6"/>',
  moveHelp: "board-cell using row-major indices 0-8 (for example 4-2); the cell selects the opponent's next board",
  moveExample: "4-4",
  replay,
  turn: (pos) => pos.turn,
  play,
  ending,
  legalMoves,
  moveNames,
  view,
  describe,
};
