/* Battleship bot. Part of the game is hidden, so there is nothing to search: the bot reasons about
 * where the opponent's ships can still be. Every placement of every unsunk ship that fits the shots
 * so far counts towards the cells it covers, and the bot fires at the cell covered most. Placements
 * that cover a hit that is not yet part of a sunk ship count extra, which makes it hunt along a hit
 * until the ship goes down.
 *
 * It reads only what its seat knows: its own ships and its own shots, with a ship identified only
 * once it is sunk. It never looks at where the opponent put the fleet. */
const SIZE = 10;
const FLEET = [
  { code: "C", length: 5 },
  { code: "B", length: 4 },
  { code: "R", length: 3 },
  { code: "S", length: 3 },
  { code: "D", length: 2 },
];
const coordinate = (row, col) => `${String.fromCharCode(65 + col)}${row + 1}`;
const inside = (row, col) => row >= 0 && row < SIZE && col >= 0 && col < SIZE;

/* Random legal placement of the next ship that is still to be placed. */
function place(pos, color, random) {
  const mine = pos.placements[color];
  const ship = FLEET.find((candidate) => !mine.some((placed) => placed.code === candidate.code));
  const used = new Set(mine.flatMap((placed) => placed.cells.map((cell) => `${cell.row},${cell.col}`)));
  const options = [];
  for (let row = 0; row < SIZE; row++) {
    for (let col = 0; col < SIZE; col++) {
      for (const [dr, dc] of [[0, 1], [1, 0]]) {
        const endRow = row + dr * (ship.length - 1), endCol = col + dc * (ship.length - 1);
        if (!inside(endRow, endCol)) continue;
        let free = true;
        for (let k = 0; k < ship.length && free; k++) free = !used.has(`${row + dr * k},${col + dc * k}`);
        if (free) options.push([row, col, endRow, endCol]);
      }
    }
  }
  const [row, col, endRow, endCol] = options[Math.floor(random() * options.length)];
  return `P:${ship.code}:${coordinate(row, col)}:${coordinate(endRow, endCol)}`;
}

function knowledge(pos, color) {
  const shots = pos.shots[color];
  const state = Array.from({ length: SIZE }, () => new Array(SIZE).fill(0)); // 0 unknown, 1 miss, 2 hit, 3 hit on a sunk ship
  for (const shot of shots) state[shot.row][shot.col] = shot.hit ? 2 : 1;
  const sunk = new Set();
  for (const ship of FLEET) {
    const hits = shots.filter((shot) => shot.ship === ship.code);
    if (hits.length === ship.length) {
      sunk.add(ship.code);
      for (const hit of hits) state[hit.row][hit.col] = 3;
    }
  }
  return { state, remaining: FLEET.filter((ship) => !sunk.has(ship.code)).map((ship) => ship.length) };
}

/* How many placements of the remaining ships cover each cell. hitBonus is the extra weight a placement
 * gets for each open hit it covers. */
function density({ state, remaining }, hitBonus) {
  const map = Array.from({ length: SIZE }, () => new Array(SIZE).fill(0));
  for (const length of remaining) {
    for (let row = 0; row < SIZE; row++) {
      for (let col = 0; col < SIZE; col++) {
        for (const [dr, dc] of [[0, 1], [1, 0]]) {
          if (!inside(row + dr * (length - 1), col + dc * (length - 1))) continue;
          let ok = true, hits = 0;
          for (let k = 0; k < length && ok; k++) {
            const mark = state[row + dr * k][col + dc * k];
            if (mark === 1 || mark === 3) ok = false; else if (mark === 2) hits++;
          }
          if (!ok) continue;
          const weight = 1 + hitBonus * hits;
          for (let k = 0; k < length; k++) {
            if (state[row + dr * k][col + dc * k] === 0) map[row + dr * k][col + dc * k] += weight;
          }
        }
      }
    }
  }
  return map;
}

function unshot(state) {
  const cells = [];
  for (let row = 0; row < SIZE; row++) for (let col = 0; col < SIZE; col++) if (state[row][col] === 0) cells.push([row, col]);
  return cells;
}

const LEVELS = {
  easy: { hitBonus: null },
  medium: { hitBonus: 4 },
  hard: { hitBonus: 60 },
};
const pickRandom = (list, random) => list[Math.floor(random() * list.length)];

function choose(game, pos, { color, level = "medium", random = Math.random } = {}) {
  if (pos.phase === "placement") return place(pos, color, random);
  const known = knowledge(pos, color);
  const cells = unshot(known.state);
  if (!cells.length) return null;
  const setting = LEVELS[level] || LEVELS.medium;
  let target;
  if (setting.hitBonus === null) {
    // Easy: random shots, but finish a ship once it is found.
    const next = [];
    for (let row = 0; row < SIZE; row++) {
      for (let col = 0; col < SIZE; col++) {
        if (known.state[row][col] !== 2) continue;
        for (const [dr, dc] of [[0, 1], [0, -1], [1, 0], [-1, 0]]) {
          if (inside(row + dr, col + dc) && known.state[row + dr][col + dc] === 0) next.push([row + dr, col + dc]);
        }
      }
    }
    target = pickRandom(next.length ? next : cells, random);
  } else {
    const map = density(known, setting.hitBonus);
    let best = -1, bestCells = [];
    for (const [row, col] of cells) {
      // With no open hit, a checkerboard pattern finds the smallest ship fastest.
      const parity = !known.state.some((line) => line.includes(2)) && (row + col) % 2 === 0 ? 1.15 : 1;
      const value = map[row][col] * parity;
      if (value > best + 1e-9) { best = value; bestCells = [[row, col]]; } else if (Math.abs(value - best) <= 1e-9) bestCells.push([row, col]);
    }
    target = pickRandom(bestCells, random);
  }
  return `S:${coordinate(target[0], target[1])}`;
}

module.exports = { choose, levels: Object.keys(LEVELS) };
