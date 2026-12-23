/* Chess board for the play and watch pages. Reads the server's chess fields (fen, legal_moves,
 * last_move, in_check) and plays moves as UCI. Registers itself with Arena (public/arena.js). */
(function () {
  const GLYPH = { k: "♚", q: "♛", r: "♜", b: "♝", n: "♞", p: "♟" };
  const NAMES = { k: "king", q: "queen", r: "rook", b: "bishop", n: "knight", p: "pawn" };
  const VALUE = { q: 9, r: 5, b: 3, n: 3, p: 1 };
  const START = { q: 1, r: 2, b: 2, n: 2, p: 8 };
  const FILES = "abcdefgh";
  const SEAT = { w: "White", b: "Black" };
  const EMPTY = "8/8/8/8/8/8/8/8 w - - 0 1";

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  /* The same glyph and styling as on the board; ︎ keeps it from turning into an emoji. */
  const piece = (color, type) => el("span", `piece ${color}`, GLYPH[type] + "︎");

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

  /* Pieces each side has taken: the starting set minus what the opponent still has. */
  function captured(fen) {
    const live = { w: {}, b: {} };
    for (const row of parse(fen)) for (const p of row) if (p) live[p.color][p.type] = (live[p.color][p.type] || 0) + 1;
    const out = { w: [], b: [] };
    for (const seat of ["w", "b"]) {
      const enemy = seat === "w" ? "b" : "w";
      for (const type of ["q", "r", "b", "n", "p"]) {
        const missing = Math.max(0, START[type] - (live[enemy][type] || 0));
        for (let i = 0; i < missing; i++) out[seat].push(type);
      }
    }
    return out;
  }

  function renderCaptured(container, S, seat) {
    const taken = captured(S.fen);
    const mine = taken[seat];
    const enemy = seat === "w" ? "b" : "w";
    const groups = [];
    for (const type of ["q", "r", "b", "n", "p"]) {
      const count = mine.filter((t) => t === type).length;
      if (!count) continue;
      const group = el("span", "cap-group");
      for (let i = 0; i < count; i++) group.append(piece(enemy, type));
      groups.push(group);
    }
    const score = (list) => list.reduce((sum, t) => sum + VALUE[t], 0);
    const lead = score(mine) - score(taken[enemy]);
    if (lead > 0) groups.push(el("span", "cap-lead", `+${lead}`));
    container.replaceChildren(...groups);
    // The tray takes the board square color that makes the captured pieces stand out.
    container.classList.toggle("of-w", enemy === "w");
    container.classList.toggle("of-b", enemy === "b");
    container.setAttribute("aria-label", mine.length
      ? `${SEAT[seat]} has taken ${mine.length} piece${mine.length > 1 ? "s" : ""}${lead > 0 ? `, ahead by ${lead}` : ""}`
      : `${SEAT[seat]} has taken nothing yet`);
  }

  /* The seat's king on a board square: White on a dark square, Black on a light one. */
  function seatIcon(seat) {
    const tile = el("span", `chess-tile ${seat === "w" ? "d" : "l"}`);
    tile.append(piece(seat, "k"));
    return tile;
  }

  function createBoard(frame, { onMove } = {}) {
    frame.classList.add("chess");
    const coords = (cls) => el("div", `coords ${cls}`);
    const filesTop = coords("ft"), filesBottom = coords("fb"), ranksLeft = coords("rl"), ranksRight = coords("rr");
    const grid = el("div", "chess-board");
    grid.setAttribute("role", "grid");
    const promo = el("div", "promo");
    promo.hidden = true;
    frame.replaceChildren(filesTop, ranksLeft, grid, ranksRight, filesBottom, promo);

    let S = null, opts = {}, selected = null, focusSq = "e2", pending = null;

    const active = () => !!S && S.status === "playing" && !S.game_over && !!opts.canMove?.(S.turn);
    const movesFrom = (sq) => (S?.legal_moves || []).filter((m) => m.uci.startsWith(sq));

    function fill(node, text) {
      if (node.dataset.value === text) return;
      node.dataset.value = text;
      node.replaceChildren(...[...text].map((ch) => el("span", "", ch)));
    }

    function kingInCheck(rows) {
      if (!S?.in_check) return null;
      for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
        const p = rows[r][f];
        if (p && p.type === "k" && p.color === S.turn) return FILES[f] + (8 - r);
      }
      return null;
    }

    function draw() {
      const flipped = !!opts.flipped;
      const rows = parse(S ? S.fen : EMPTY);
      const check = kingInCheck(rows);
      const targets = new Set(selected ? movesFrom(selected).map((m) => m.uci.slice(2, 4)) : []);
      const last = S?.last_move || {};
      const squares = [];
      for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
        const rank = flipped ? r + 1 : 8 - r;
        const file = flipped ? 7 - f : f;
        const name = FILES[file] + rank;
        const p = rows[8 - rank][file];
        const sq = el("div", `sq ${(r + f) % 2 ? "d" : "l"}`);
        if (last.from === name || last.to === name) sq.classList.add("last");
        if (selected === name) sq.classList.add("sel");
        if (targets.has(name)) sq.classList.add(p ? "cap" : "tgt");
        if (check === name) sq.classList.add("check");
        sq.dataset.sq = name;
        sq.tabIndex = name === focusSq ? 0 : -1;
        sq.setAttribute("role", "gridcell");
        sq.setAttribute("aria-label", name + (p ? ` ${SEAT[p.color]} ${NAMES[p.type]}` : ""));
        if (p) sq.append(piece(p.color, p.type));
        sq.onclick = () => click(name);
        sq.onkeydown = (e) => key(e, name);
        squares.push(sq);
      }
      grid.replaceChildren(...squares);
      grid.classList.toggle("can-move", active());
      grid.setAttribute("aria-label", `${S?.game_name || "Chess"} board${active() ? "" : ", read only"}`);
      fill(filesTop, flipped ? "hgfedcba" : FILES);
      fill(filesBottom, flipped ? "hgfedcba" : FILES);
      fill(ranksLeft, flipped ? "12345678" : "87654321");
      fill(ranksRight, flipped ? "12345678" : "87654321");
      drawPromo();
    }

    /* Choosing a promotion piece happens on the board, where the move was made. */
    function drawPromo() {
      promo.hidden = !pending;
      if (!pending) return promo.replaceChildren();
      const box = el("div", "promo-box");
      box.setAttribute("role", "dialog");
      box.setAttribute("aria-label", "Promote to");
      const title = el("div", "promo-title", "Promote to");
      const choices = el("div", "promo-choices");
      for (const type of ["q", "r", "b", "n"]) {
        const button = el("button");
        button.type = "button";
        button.setAttribute("aria-label", NAMES[type]);
        button.append(piece(S.turn, type));
        button.onclick = () => {
          const move = pending.from + pending.to + type;
          pending = null;
          selected = null;
          draw();
          onMove?.(move);
        };
        choices.append(button);
      }
      const cancel = el("button", "btn-ghost btn-sm promo-cancel", "Cancel");
      cancel.type = "button";
      cancel.onclick = () => { pending = null; draw(); };
      box.append(title, choices, cancel);
      promo.replaceChildren(box);
      choices.firstChild.focus();
    }
    promo.onkeydown = (e) => {
      if (e.key !== "Escape") return;
      pending = null;
      draw();
    };

    function click(sq) {
      focusSq = sq;
      if (!active()) {
        selected = null;
        return draw();
      }
      if (selected && selected !== sq) {
        const moves = movesFrom(selected).filter((m) => m.uci.slice(2, 4) === sq);
        if (moves.length > 1) {
          pending = { from: selected, to: sq };
          return draw();
        }
        if (moves.length === 1) {
          selected = null;
          draw();
          return onMove?.(moves[0].uci);
        }
      }
      selected = selected !== sq && movesFrom(sq).length ? sq : null;
      draw();
    }

    function key(e, sq) {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        return click(sq);
      }
      if (e.key === "Escape") {
        selected = null;
        return draw();
      }
      let [df, dr] = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key] || [];
      if (df === undefined) return;
      e.preventDefault();
      if (opts.flipped) { df = -df; dr = -dr; }
      const f = FILES.indexOf(sq[0]) + df, r = Number(sq[1]) + dr;
      if (f < 0 || f > 7 || r < 1 || r > 8) return;
      focusSq = FILES[f] + r;
      draw();
      grid.querySelector(`[data-sq="${focusSq}"]`)?.focus();
    }

    return {
      render(nextS, nextOpts = {}) {
        const moved = !S || !nextS || S.rev !== nextS.rev;
        S = nextS;
        opts = nextOpts;
        if (moved) {
          selected = null;
          pending = null;
        }
        draw();
      },
    };
  }

  /* The last two moves at most: yours and a bot's reply. */
  function sounds(prev, next) {
    return next.history.slice(prev.ply).slice(-2).flatMap((san, i) => {
      const at = i * 0.45;
      const cues = [[san.startsWith("O-O") ? "castle" : san.includes("x") ? "capture" : "move", at]];
      if (san.includes("=")) cues.push(["promote", at + 0.1]);
      if (/[+#]/.test(san)) cues.push(["check", at + 0.14]);
      return cues;
    });
  }

  Arena.registerGame({
    id: "chess",
    name: "Chess",
    aspect: 1,
    recordLabel: "PGN",
    createBoard,
    seatIcon,
    renderSeatExtra: renderCaptured,
    turnNote: (S) => (S.in_check ? "in check" : ""),
    sounds,
  });
})();
