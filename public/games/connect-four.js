/* Connect Four board for the play and watch pages: one clickable column per letter. */
(function () {
  const COLUMNS = "ABCDEFG";
  const ROWS = 6;

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  const seatIcon = (seat) => el("span", `c4-icon ${seat}`);

  function createBoard(frame, { onMove } = {}) {
    frame.classList.add("connect-four");
    const note = el("div", "c4-note");
    note.setAttribute("role", "status");
    const board = el("div", "c4-board");
    board.setAttribute("role", "group");
    frame.replaceChildren(note, board);

    let S = null, opts = {};

    function render() {
      const live = !!S && S.status === "playing" && !S.game_over;
      const canMove = live && !!opts.canMove?.(S.turn);
      if (!S) note.textContent = "Loading the board…";
      else if (S.game_over) note.textContent = S.result || "Game over.";
      else if (canMove) note.textContent = "Choose a column to drop your disc.";
      else note.textContent = `${S.seat_names?.[S.turn] || "Opponent"} to move.`;

      const raw = S?.board;
      const grid = Array.isArray(raw) ? raw : Array.from({ length: ROWS }, () => Array(COLUMNS.length).fill(null));
      const columns = [];
      for (let col = 0; col < COLUMNS.length; col++) {
        const discs = grid.map((row) => row[col]).filter(Boolean);
        const full = discs.length === ROWS;
        const button = el("button", "c4-column");
        button.type = "button";
        button.disabled = !canMove || full;
        button.setAttribute("aria-label", `Column ${COLUMNS[col]}, ${discs.length} of ${ROWS} filled${full ? ", full" : ", drop a disc"}`);
        for (let row = ROWS - 1; row >= 0; row--) {
          const value = grid[row][col];
          button.append(el("span", `c4-slot${value ? ` ${value}` : ""}`));
        }
        button.onclick = () => onMove?.(COLUMNS[col]);
        columns.push(button);
      }
      board.replaceChildren(...columns);
      board.setAttribute("aria-label", `Connect Four board${canMove ? "" : ", read only"}`);
    }

    return {
      render(nextS, nextOpts = {}) {
        S = nextS;
        opts = nextOpts;
        render();
      },
    };
  }

  function renderHistory(ol, S) {
    const items = (S?.history || []).map((move, index) => {
      const seat = index % 2 ? "b" : "w";
      const li = el("li", "c4-history");
      li.textContent = `${index + 1}. ${S.seat_names?.[seat] || (seat === "w" ? "Player 1" : "Player 2")}: column ${move}`;
      return li;
    });
    if (!items.length) items.push(el("li", "empty-moves", "No discs dropped yet."));
    ol.replaceChildren(...items);
  }

  /* A disc falls to the row its column had reached when it was dropped. */
  function sounds(prev, next) {
    const first = Math.max(prev.ply, next.ply - 2);
    return next.history.slice(first).map((column, i) => {
      const below = next.history.slice(0, first + i).filter((c) => c === column).length;
      return ["drop", i * 0.55, ROWS - below];
    });
  }

  Arena.registerGame({
    id: "connect-four",
    name: "Connect Four",
    aspect: 7 / 6,
    historyLabel: "Moves",
    createBoard,
    seatIcon,
    renderHistory,
    turnNote: () => "dropping a disc",
    sounds,
  });
})();
