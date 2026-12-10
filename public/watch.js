const NAME = { w: "White", b: "Black" };
const GLYPH = { k: "♚", q: "♛", r: "♜", b: "♝", n: "♞", p: "♟" };
const $ = (id) => document.getElementById(id);
const GID = new URLSearchParams(location.search).get("g");
let S = null, flipped = false, clockAnchor = 0, ratings = new Map();

function parse(fen) {
  return fen.split(" ")[0].split("/").map((rank) => {
    const cells = [];
    for (const ch of rank) {
      if (ch >= "1" && ch <= "8") for (let i = 0; i < +ch; i++) cells.push(null);
      else cells.push({ color: ch === ch.toUpperCase() ? "w" : "b", type: ch.toLowerCase() });
    }
    return cells;
  });
}

function formatClock(ms) {
  const safe = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, "0")}`;
}

function renderClock() {
  $("clock-card").hidden = !S?.clock;
  if (!S?.clock) return;
  const elapsed = S.clock.running ? Date.now() - clockAnchor : 0;
  $("clock").textContent = `White ${formatClock(S.clock.w_ms - (S.turn === "w" ? elapsed : 0))} · Black ${formatClock(S.clock.b_ms - (S.turn === "b" ? elapsed : 0))}`;
}

function render() {
  if (!S) return;
  let rows = parse(S.fen);
  if (flipped) rows = rows.slice().reverse().map((row) => row.slice().reverse());
  $("board").replaceChildren();
  rows.forEach((row, r) => row.forEach((piece, f) => {
    const file = flipped ? "hgfedcba"[f] : "abcdefgh"[f];
    const rank = flipped ? r + 1 : 8 - r;
    const square = document.createElement("div");
    square.className = `sq ${(r + f) % 2 ? "d" : "l"}`;
    square.setAttribute("role", "gridcell");
    square.setAttribute("aria-label", file + rank);
    if (piece) {
      const glyph = document.createElement("span");
      glyph.className = piece.color;
      glyph.textContent = GLYPH[piece.type] + "\uFE0E";
      square.append(glyph);
    }
    $("board").append(square);
  }));
  $("status").textContent = S.game_over ? S.result : `${NAME[S.turn]} to move${S.in_check ? " (in check)" : ""}`;
  const player = (color) => {
    const name = S.seats[color].agent || S.seats[color].type;
    return `${NAME[color]}: ${name}${ratings.has(name) ? ` (${ratings.get(name)} Elo)` : ""}`;
  };
  $("players").textContent = `${player("w")} · ${player("b")}`;
  $("moves").replaceChildren();
  for (let i = 0; i < S.history.length; i += 2) {
    const item = document.createElement("li");
    item.textContent = `${i / 2 + 1}. ${S.history[i]} ${S.history[i + 1] || ""}`;
    $("moves").append(item);
    if (S.comments?.[i]) {
      const comment = document.createElement("li");
      comment.className = "comment";
      comment.textContent = S.comments[i];
      $("moves").append(comment);
    }
    if (S.comments?.[i + 1]) {
      const comment = document.createElement("li");
      comment.className = "comment";
      comment.textContent = S.comments[i + 1];
      $("moves").append(comment);
    }
  }
  renderClock();
}

async function pull() {
  const r = await fetch(`/api/game?g=${GID}&since=${S ? S.rev : 0}&wait=6&spectator=1`);
  if (r.status === 304) return;
  const out = await r.json();
  if (!out.fen) throw new Error(out.error || "Could not load game.");
  S = out;
  clockAnchor = Date.now();
  if (!flipped && S.seats.b.type === "human") flipped = true;
  render();
}

$("flip").onclick = () => {
  flipped = !flipped;
  render();
};
$("pgn").onclick = async () => {
  const r = await fetch(`/api/game?g=${GID}&format=pgn&spectator=1`);
  const text = await r.text();
  await navigator.clipboard.writeText(text);
};

(async function boot() {
  if (!GID) {
    $("status").textContent = "Missing game id.";
    return;
  }
  $("play-link").href = `index.html?g=${GID}`;
  try {
    const r = await fetch("/api/leaderboard");
    const out = await r.json();
    if (out.ok) ratings = new Map(out.leaderboard.map((entry) => [entry.agent, entry.elo]));
  } catch (e) {
    // Elo is optional for spectators.
  }
  setInterval(renderClock, 250);
  for (;;) {
    try {
      await pull();
    } catch (e) {
      $("status").textContent = e.message;
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
  }
})();
