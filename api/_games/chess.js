/* Chess for the arena, on chess.js 0.10.3. See ./index.js for what a game module provides. */
const mod = require("../../public/chess.js");
const Chess = mod.Chess || mod;

const SEATS = { w: "White", b: "Black" };
const other = (color) => (color === "w" ? "b" : "w");
const uci = (m) => m.from + m.to + (m.promotion || "");
const halfmoveClock = (pos) => Number(pos.fen().split(" ")[4]) || 0;
const positionKey = (fen) => fen.split(" ").slice(0, 4).join(" ");

function replay(moves) {
  const pos = new Chess();
  for (const move of moves) pos.move(move);
  return pos;
}

function repetitionCount(moves) {
  const pos = new Chess();
  const counts = new Map();
  const count = () => {
    const key = positionKey(pos.fen());
    counts.set(key, (counts.get(key) || 0) + 1);
  };
  count();
  for (const move of moves) {
    pos.move(move);
    count();
  }
  return Math.max(...counts.values());
}

function onlyKing(pos, color) {
  return pos.board().flat().filter((piece) => piece && piece.color === color).every((piece) => piece.type === "k");
}

/* Plain-text board, rank 8 on top: "wr" is a white rook, ".." an empty square. */
function textBoard(fen) {
  return fen.split(" ")[0].split("/").map((rank) => {
    const cells = [];
    for (const ch of rank) {
      if (ch >= "1" && ch <= "8") for (let i = 0; i < +ch; i++) cells.push("..");
      else cells.push((ch === ch.toUpperCase() ? "w" : "b") + ch.toLowerCase());
    }
    return cells.join(" ");
  });
}

const pgnHeader = (value) => String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"');

module.exports = {
  id: "chess",
  name: "Chess",
  seats: SEATS,
  rated: true,
  icon: '<circle cx="12" cy="5.2" r="3.1"/><path d="M8.4 20.4c0-4.4 1.7-6.5 3.6-7.8 1.9 1.3 3.6 3.4 3.6 7.8z"/><path d="M6.6 20.4h10.8"/>',
  moveHelp: "SAN (Nf3, O-O, e8=Q) or UCI (g1f3, e7e8q)",
  moveExample: "Nf3",

  replay,
  turn: (pos) => pos.turn(),

  play(pos, input) {
    const text = String(input).trim();
    const u = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/i.exec(text);
    const move = u
      ? pos.move({ from: u[1].toLowerCase(), to: u[2].toLowerCase(), promotion: (u[3] || "q").toLowerCase() })
      : pos.move(text, { sloppy: true });
    return move ? move.san : null;
  },

  ending(pos, moves) {
    if (pos.in_checkmate()) {
      const winner = other(pos.turn());
      return { winner, result: `Checkmate. ${SEATS[winner]} wins.` };
    }
    if (halfmoveClock(pos) >= 150) return { winner: null, result: "Draw by 75-move rule." };
    if (repetitionCount(moves) >= 5) return { winner: null, result: "Draw by fivefold repetition." };
    if (pos.in_stalemate()) return { winner: null, result: "Draw by stalemate." };
    if (pos.insufficient_material()) return { winner: null, result: "Draw by insufficient material." };
    return null;
  },

  claimableDraw(pos, moves) {
    if (halfmoveClock(pos) >= 100) return "50-move rule";
    if (repetitionCount(moves) >= 3) return "threefold repetition";
    return null;
  },

  canWin: (pos, color) => !onlyKing(pos, color),

  history: (pos) => pos.history(),

  /* Every position of the game from one pass over the moves, for replays: replaying the moves once
   * per position takes quadratic time, which is minutes for a long game. Each entry answers only what
   * view(), history() and turn() ask of a position. */
  snapshots(moves) {
    const pos = new Chess();
    const played = [];
    const snapshot = (last) => {
      const fen = pos.fen(), turn = pos.turn(), check = pos.in_check(), sans = played.slice();
      return {
        fen: () => fen,
        turn: () => turn,
        in_check: () => check,
        pgn: () => "",
        history: (options) => (options && options.verbose ? (last ? [last] : []) : sans.slice()),
      };
    };
    const out = [snapshot(null)];
    for (const move of moves) {
      const made = pos.move(move);
      played.push(made.san);
      out.push(snapshot(made));
    }
    return out;
  },
  legalMoves: (pos) => pos.moves({ verbose: true }).map((m) => ({ san: m.san, uci: uci(m) })),
  moveNames: (pos) => pos.moves(),

  view(pos) {
    const last = pos.history({ verbose: true }).slice(-1)[0];
    return {
      fen: pos.fen(),
      pgn: pos.pgn(),
      in_check: pos.in_check(),
      halfmove_clock: halfmoveClock(pos),
      last_move: last ? { san: last.san, from: last.from, to: last.to, color: last.color } : null,
    };
  },

  describe: (v) => [
    `FEN: ${v.fen}`,
    "",
    "Board (rank 8 on top; w=white b=black, piece letter p n b r q k):",
    ...textBoard(v.fen),
  ],

  /* PGN with headers. verdict: { winner, draw } once decided, null while the game goes on. */
  record(pos, { players, verdict, timeControl, comments }) {
    const token = !verdict ? "*" : verdict.draw ? "1/2-1/2" : verdict.winner === "w" ? "1-0" : "0-1";
    const history = pos.history({ verbose: true });
    const headers = [
      ["Event", "Pawnstorm Arena"],
      ["White", players.w],
      ["Black", players.b],
      ["Result", token],
      ["TimeControl", timeControl ? `${timeControl.base_ms / 1000}+${timeControl.inc_ms / 1000}` : "-"],
    ];
    const lines = headers.map(([key, value]) => `[${key} "${pgnHeader(value)}"]`);
    const moves = [];
    for (let i = 0; i < history.length; i++) {
      const move = history[i];
      if (move.color === "w") moves.push(`${Math.floor(i / 2) + 1}. ${move.san}`);
      else if (i === 0) moves.push(`1... ${move.san}`);
      else moves.push(move.san);
      const comment = comments?.[i];
      if (comment) moves.push(`{${comment.replace(/[{}]/g, "")}}`);
    }
    moves.push(token);
    return `${lines.join("\n")}\n\n${moves.join(" ")}`;
  },
};
