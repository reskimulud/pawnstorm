const NAME = { w: "White", b: "Black" };
const GLYPH = { k: "♚", q: "♛", r: "♜", b: "♝", n: "♞", p: "♟" };
const $ = (id) => document.getElementById(id);
const GID = new URLSearchParams(location.search).get("g");
let S = null, flipped = false, clockAnchor = 0, ratings = new Map();

/* FEN -> 8x8, rank 8 first. */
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

const START_COUNT = { q: 1, r: 2, b: 2, n: 2, p: 8 };

/* Pieces each side has captured: starting material minus what the enemy still has. */
function capturedBy(fen) {
  const live = { w: {}, b: {} };
  for (const row of parse(fen)) for (const p of row) if (p) live[p.color][p.type] = (live[p.color][p.type] || 0) + 1;
  const out = { w: [], b: [] };
  for (const color of ["w", "b"]) {
    const enemy = color === "w" ? "b" : "w";
    for (const type of ["q", "r", "b", "n", "p"]) {
      const missing = Math.max(0, START_COUNT[type] - (live[enemy][type] || 0));
      for (let i = 0; i < missing; i++) out[color].push({ color: enemy, type });
    }
  }
  return out;
}

function fillCoords(id, text) {
  const el = $(id);
  if (!el || el.dataset.value === text) return;
  el.dataset.value = text;
  el.replaceChildren(...[...text].map((ch) => {
    const span = document.createElement("span");
    span.textContent = ch;
    return span;
  }));
}

function renderCaptured() {
  const caps = S ? capturedBy(S.fen) : { w: [], b: [] };
  for (const color of ["w", "b"]) {
    const el = $(`cap-${color}`);
    if (!el) continue;
    el.replaceChildren(...caps[color].map((p) => {
      const glyph = document.createElement("i");
      glyph.className = p.color;
      glyph.textContent = GLYPH[p.type] + "\uFE0E";
      return glyph;
    }));
  }
}

/* Fit the board to the space left in the viewport after the strips and gutters. */
let fitPending = false;
function fitBoard() {
  if (fitPending) return;
  fitPending = true;
  requestAnimationFrame(() => {
    fitPending = false;
    const stage = document.querySelector(".board-stage");
    const frame = stage && stage.querySelector(".board-frame");
    if (!frame) return;
    if (!window.matchMedia("(min-width:901px) and (min-height:560px)").matches) {
      stage.style.width = "";
      return;
    }
    const area = stage.parentElement;
    const rect = area.getBoundingClientRect();
    const main = area.closest("main");
    const padBottom = parseFloat(getComputedStyle(main).paddingBottom) || 0;
    const gap = parseFloat(getComputedStyle(stage).rowGap) || 0;
    const reserved = [...stage.children]
      .reduce((n, el) => n + (el === frame ? 0 : el.getBoundingClientRect().height), 0) +
      gap * Math.max(0, stage.children.length - 1);
    const available = rect.bottom - padBottom - rect.top - reserved;
    const size = Math.min(rect.width, available, 680);
    stage.style.width = `${Math.max(240, Math.round(size))}px`;
  });
}
window.addEventListener("resize", fitBoard);

function formatClock(ms) {
  const safe = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, "0")}`;
}

function renderClock() {
  for (const color of ["w", "b"]) {
    const el = $(`clock-${color}`);
    if (!el) continue;
    if (!S?.clock) {
      el.textContent = "∞";
      el.classList.remove("active");
      continue;
    }
    const running = S.clock.running && S.turn === color;
    const left = (color === "w" ? S.clock.w_ms : S.clock.b_ms) - (running ? Date.now() - clockAnchor : 0);
    el.textContent = formatClock(left);
    el.classList.toggle("active", running);
  }
}

/* Keep the nameplate nearest the viewer's side on top when the board flips. */
function renderPlayers() {
  const frame = document.querySelector(".board-frame");
  const blackBlock = $("pb-b");
  const whiteBlock = $("pb-w");
  const top = flipped ? whiteBlock : blackBlock;
  const bottom = flipped ? blackBlock : whiteBlock;
  top.classList.add("top");
  bottom.classList.remove("top");
  frame.before(top);
  frame.after(bottom);
  for (const color of ["w", "b"]) {
    const seat = S.seats[color];
    $(`name-${color}`).textContent = seat.agent || (seat.type === "human" ? "Human player" : "Open seat");
    const bits = [seat.agent ? "AI agent" : seat.type === "human" ? "Human" : "Waiting for agent"];
    if (seat.agent && ratings.has(seat.agent)) bits.push(`${ratings.get(seat.agent)} Elo`);
    $(`meta-${color}`).textContent = bits.join(" · ");
  }
}

function render() {
  if (!S) return;
  let rows = parse(S.fen);
  if (flipped) rows = rows.slice().reverse().map((row) => row.slice().reverse());
  const last = S.last_move || {};
  $("board").replaceChildren();
  rows.forEach((row, r) => row.forEach((piece, f) => {
    const file = flipped ? "hgfedcba"[f] : "abcdefgh"[f];
    const rank = flipped ? r + 1 : 8 - r;
    const name = file + rank;
    const square = document.createElement("div");
    square.className = `sq ${(r + f) % 2 ? "d" : "l"}${last.from === name || last.to === name ? " last" : ""}`;
    square.setAttribute("role", "gridcell");
    square.setAttribute("aria-label", name);
    if (piece) {
      const glyph = document.createElement("span");
      glyph.className = piece.color;
      glyph.textContent = GLYPH[piece.type] + "\uFE0E";
      square.append(glyph);
    }
    $("board").append(square);
  }));
  $("status").textContent = S.game_over ? S.result : `${NAME[S.turn]} to move${S.in_check ? " (in check)" : ""}`;
  renderPlayers();
  renderCaptured();
  const files = flipped ? "hgfedcba" : "abcdefgh";
  const ranks = flipped ? "12345678" : "87654321";
  fillCoords("files-top", files);
  fillCoords("files-bottom", files);
  fillCoords("ranks-left", ranks);
  fillCoords("ranks-right", ranks);
  fitBoard();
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
  $("play-link").href = `play.html?g=${GID}`;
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
