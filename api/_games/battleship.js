/* Classic 10x10 Battleship: five ships, secret placement, then alternating shots. */
const SIZE = 10;
const FLEET = [
  { code: "C", name: "Carrier", length: 5 },
  { code: "B", name: "Battleship", length: 4 },
  { code: "R", name: "Cruiser", length: 3 },
  { code: "S", name: "Submarine", length: 3 },
  { code: "D", name: "Destroyer", length: 2 },
];
const SEATS = { w: "Player 1", b: "Player 2" };
const other = (seat) => (seat === "w" ? "b" : "w");

function parseCoordinate(value) {
  const match = /^([A-J])([1-9]|10)$/i.exec(String(value || "").trim());
  if (!match) return null;
  return { row: Number(match[2]) - 1, col: match[1].toUpperCase().charCodeAt(0) - 65 };
}

function coordinate({ row, col }) {
  return `${String.fromCharCode(65 + col)}${row + 1}`;
}

function shipCells(start, end) {
  if (start.row === end.row) {
    const step = start.col <= end.col ? 1 : -1;
    return Array.from({ length: Math.abs(start.col - end.col) + 1 }, (_, i) => ({
      row: start.row,
      col: start.col + i * step,
    }));
  }
  if (start.col === end.col) {
    const step = start.row <= end.row ? 1 : -1;
    return Array.from({ length: Math.abs(start.row - end.row) + 1 }, (_, i) => ({
      row: start.row + i * step,
      col: start.col,
    }));
  }
  return null;
}

function freshPosition() {
  return {
    phase: "placement",
    turn: "w",
    placements: { w: [], b: [] },
    shots: { w: [], b: [] },
    history: [],
    lastMove: null,
  };
}

function placementFor(pos, seat, code) {
  return pos.placements[seat].find((ship) => ship.code === code) || null;
}

function placedCount(pos, seat) {
  return pos.placements[seat].length;
}

function placementComplete(pos, seat) {
  return placedCount(pos, seat) === FLEET.length;
}

function occupied(pos, seat, cells) {
  const used = new Set(pos.placements[seat].flatMap((ship) => ship.cells.map((cell) => `${cell.row},${cell.col}`)));
  return cells.some((cell) => used.has(`${cell.row},${cell.col}`));
}

function parsePlacement(input) {
  const match = /^P:([CBRSD]):([A-J](?:[1-9]|10)):([A-J](?:[1-9]|10))$/i.exec(String(input).trim());
  if (!match) return null;
  const ship = FLEET.find((candidate) => candidate.code === match[1].toUpperCase());
  const start = parseCoordinate(match[2]);
  const end = parseCoordinate(match[3]);
  if (!ship || !start || !end) return null;
  const cells = shipCells(start, end);
  if (!cells || cells.length !== ship.length) return null;
  return { ship, cells, start, end };
}

function parseShot(input) {
  const match = /^S:([A-J](?:[1-9]|10))$/i.exec(String(input).trim());
  if (!match) return null;
  return parseCoordinate(match[1]);
}

function play(pos, input) {
  const text = String(input).trim().toUpperCase();
  if (pos.phase === "placement") {
    const parsed = parsePlacement(text);
    if (!parsed || placementFor(pos, pos.turn, parsed.ship.code) || occupied(pos, pos.turn, parsed.cells)) return null;
    pos.placements[pos.turn].push({
      code: parsed.ship.code,
      name: parsed.ship.name,
      length: parsed.ship.length,
      cells: parsed.cells,
    });
    pos.lastMove = { type: "place", color: pos.turn, ship: parsed.ship.code };
    pos.turn = other(pos.turn);
    if (placementComplete(pos, "w") && placementComplete(pos, "b")) pos.phase = "shooting";
    return text;
  }

  const target = parseShot(text);
  if (!target) return null;
  const opponent = other(pos.turn);
  if (pos.shots[pos.turn].some((shot) => shot.row === target.row && shot.col === target.col)) return null;
  const ship = pos.placements[opponent].find((candidate) =>
    candidate.cells.some((cell) => cell.row === target.row && cell.col === target.col));
  const hit = !!ship;
  pos.shots[pos.turn].push({ ...target, hit, ship: ship?.code || null });
  pos.history.push(`S:${coordinate(target)}`);
  pos.lastMove = { type: "shot", color: pos.turn, target: coordinate(target), hit };
  pos.turn = opponent;
  return text;
}

function replay(moves) {
  const pos = freshPosition();
  for (const move of moves) {
    if (!play(pos, move)) throw new Error(`Stored Battleship move '${move}' is not legal.`);
  }
  return pos;
}

function shipSunk(pos, seat, code) {
  const ship = placementFor(pos, seat, code);
  if (!ship) return false;
  const opponentShots = pos.shots[other(seat)];
  return ship.cells.every((cell) => opponentShots.some((shot) =>
    shot.row === cell.row && shot.col === cell.col && shot.hit));
}

function ending(pos) {
  for (const seat of ["w", "b"]) {
    if (placementComplete(pos, seat) && FLEET.every(({ code }) => shipSunk(pos, seat, code))) {
      const winner = other(seat);
      return { winner, result: `${SEATS[winner]} sinks every ship and wins.` };
    }
  }
  return null;
}

function legalMoves(pos) {
  if (pos.phase === "placement") {
    const placed = new Set(pos.placements[pos.turn].map((ship) => ship.code));
    const choices = [];
    for (const ship of FLEET.filter((candidate) => !placed.has(candidate.code))) {
      for (let row = 0; row < SIZE; row++) {
        for (let col = 0; col < SIZE; col++) {
          for (const [dr, dc] of [[0, 1], [1, 0]]) {
            const end = { row: row + dr * (ship.length - 1), col: col + dc * (ship.length - 1) };
            if (end.row >= SIZE || end.col >= SIZE) continue;
            const cells = shipCells({ row, col }, end);
            if (!occupied(pos, pos.turn, cells)) choices.push({ type: "place", ship: ship.code, start: coordinate({ row, col }), end: coordinate(end) });
          }
        }
      }
    }
    return choices;
  }
  const used = new Set(pos.shots[pos.turn].map((shot) => `${shot.row},${shot.col}`));
  const choices = [];
  for (let row = 0; row < SIZE; row++) {
    for (let col = 0; col < SIZE; col++) {
      if (!used.has(`${row},${col}`)) choices.push({ type: "shot", coordinate: coordinate({ row, col }) });
    }
  }
  return choices;
}

function moveNames(pos) {
  return legalMoves(pos).map((move) => move.type === "place"
    ? `P:${move.ship}:${move.start}:${move.end}`
    : `S:${move.coordinate}`);
}

function publicBoard(pos, seat) {
  const opponent = other(seat);
  const board = Array.from({ length: SIZE }, () => Array(SIZE).fill(null));
  for (const shot of pos.shots[seat]) {
    board[shot.row][shot.col] = shot.hit ? (shipSunk(pos, opponent, shot.ship) ? "sunk" : "hit") : "miss";
  }
  return board;
}

function ownBoard(pos, seat) {
  const board = Array.from({ length: SIZE }, () => Array(SIZE).fill(null));
  for (const ship of pos.placements[seat]) {
    const sunk = shipSunk(pos, seat, ship.code);
    for (const cell of ship.cells) board[cell.row][cell.col] = sunk ? "sunk" : "ship";
  }
  for (const shot of pos.shots[other(seat)]) {
    if (!shot.hit) board[shot.row][shot.col] = "miss";
    else board[shot.row][shot.col] = shipSunk(pos, seat, shot.ship) ? "sunk" : "hit";
  }
  return board;
}

function view(pos, moves, viewers = []) {
  const viewer = viewers.includes(pos.turn) ? pos.turn : viewers[0] || null;
  const publicShots = {};
  for (const seat of ["w", "b"]) {
    publicShots[seat] = pos.shots[seat].map((shot) => ({
      row: shot.row,
      col: shot.col,
      hit: shot.hit,
      sunk: !!shot.ship && shipSunk(pos, other(seat), shot.ship),
      coordinate: coordinate(shot),
    }));
  }
  const sunk = {};
  for (const seat of ["w", "b"]) {
    sunk[seat] = FLEET.filter(({ code }) => shipSunk(pos, seat, code)).map(({ code }) => code);
  }
  return {
    phase: pos.phase,
    own_board: viewer ? ownBoard(pos, viewer) : null,
    target_board: viewer ? publicBoard(pos, viewer) : null,
    shots: publicShots,
    sunk_ships: sunk,
    fleet: viewer ? pos.placements[viewer].map(({ code, name, length, cells }) => ({
      code, name, length, cells: cells.map(coordinate),
    })) : null,
    last_move: pos.lastMove ? { ...pos.lastMove } : null,
  };
}

function history(pos) {
  return pos.history.slice();
}

function describe(v) {
  const lines = [
    "Battleship: 10x10. Place your fleet one ship per turn, then fire alternating shots. Sink all five enemy ships to win.",
    `Phase: ${v.phase}. To move: ${v.turn_name}.`,
    "Placement: P:<ship>:<start>:<end>, for example P:C:A1:A5 (one ship per turn; the opponent places one before your next). Ships may touch but may not overlap.",
    "Shot: S:<coordinate>, for example S:E7.",
  ];
  if (v.own_board) {
    lines.push("Your fleet board (ship/hit/miss/sunk):");
    lines.push(...v.own_board.map((row) => row.map((cell) => cell ? cell[0].toUpperCase() : ".").join(" ")));
  }
  lines.push(`Sunk ships: ${v.seat_names?.w || "Player 1"}=${v.sunk_ships.w.join(",") || "-"}; ${v.seat_names?.b || "Player 2"}=${v.sunk_ships.b.join(",") || "-"}.`);
  return lines;
}

module.exports = {
  id: "battleship",
  name: "Battleship",
  seats: SEATS,
  rated: true,
  icon: '<path d="M4 17h16M6 17v-5h12v5M8 12V8h8v4M10 8V5h4v3M3 20h18"/><path d="M7 20l2-3M17 20l-2-3"/>',
  moveHelp: "P:<ship>:<start>:<end> for placement or S:<coordinate> for a shot",
  moveExample: "P:C:A1:A5",
  maxMoveLength: 24,
  draws: false,
  defaultTimeControl: { base_ms: 900000, inc_ms: 10000 },
  replay,
  turn: (pos) => pos.turn,
  play,
  ending,
  legalMoves,
  moveNames,
  history,
  view,
  describe,
  SIZE,
  FLEET,
  parseCoordinate,
  shipSunk,
};
