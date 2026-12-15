/* Congklak board for the play and watch pages: two rows of pits and a store per seat. */
(function () {
  const PITS = 7;
  const SEAT_NAME = { w: "Player 1", b: "Player 2" };

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  const seatIcon = (seat) => el("span", `ck-icon ${seat}`);

  function pitEl(num, seeds, playable, onClick) {
    const button = el("button", `ck-pit${playable ? " playable" : ""}${seeds > 0 ? "" : " empty"}`);
    button.type = "button";
    button.disabled = !playable;
    button.setAttribute("aria-label", `Pit ${num}${seeds > 0 ? `, ${seeds} seeds` : ", empty"}${playable ? ", sow" : ""}`);
    button.textContent = seeds > 0 ? String(seeds) : "";
    if (onClick) button.onclick = () => onClick(String(num));
    return button;
  }

  function storeEl(seat, count) {
    const store = el("div", "ck-store");
    const label = seat === "w" ? "P1" : "P2";
    store.setAttribute("aria-label", `${SEAT_NAME[seat]} store, ${count} seeds`);
    store.append(el("span", "ck-store-label", `${label} store`));
    store.append(el("span", "ck-store-count", String(count)));
    return store;
  }

  function createBoard(frame, { onMove } = {}) {
    frame.classList.add("congklak");
    const note = el("div", "ck-note");
    note.setAttribute("role", "status");
    const board = el("div", "ck-board");
    frame.replaceChildren(note, board);

    let S = null, opts = {};

    function render() {
      const live = !!S && S.status === "playing" && !S.game_over;
      const canMove = live && !!opts.canMove?.(S.turn);
      if (!S) note.textContent = "Loading the board…";
      else if (S.game_over) note.textContent = S.result || "Game over.";
      else if (canMove) note.textContent = "Choose a pit to sow.";
      else note.textContent = `${S.seat_names?.[S.turn] || "Opponent"} to move.`;

      const pits = S ? S.pits : Array(PITS * 2).fill(null);
      const stores = S ? S.stores : { w: 0, b: 0 };
      const turn = S ? S.turn : "w";
      const legal = new Set((S ? S.legal_moves : []).map((m) => m.pit));

      /* Stores sit at opposite ends so the pits read as one counterclockwise ring:
       * bottom w1..w7 then the w store, top b7..b1 then the b store. */
      const top = el("div", "ck-row");
      top.append(storeEl("b", stores.b));
      for (let i = PITS - 1; i >= 0; i--) {
        top.append(pitEl(i + 1, pits[PITS + i], canMove && turn === "b" && legal.has(i + 1), onMove));
      }

      const bottom = el("div", "ck-row");
      for (let i = 0; i < PITS; i++) {
        bottom.append(pitEl(i + 1, pits[i], canMove && turn === "w" && legal.has(i + 1), onMove));
      }
      bottom.append(storeEl("w", stores.w));

      board.replaceChildren(top, bottom);
      board.setAttribute("aria-label", `Congklak board${canMove ? "" : ", read only"}`);
    }

    return {
      render(nextS, nextOpts = {}) {
        S = nextS;
        opts = nextOpts;
        render();
      },
    };
  }

  /* Seats do not strictly alternate (an extra turn is common), and the view does not carry a
   * colour per move, so the list numbers the sows instead of naming a seat. */
  function renderHistory(ol, S) {
    const items = (S?.history || []).map((move, index) => {
      const li = el("li", "ck-history");
      li.textContent = `${index + 1}. pit ${move}`;
      return li;
    });
    if (!items.length) items.push(el("li", "empty-moves", "No seeds sown yet."));
    ol.replaceChildren(...items);
  }

  Arena.registerGame({
    id: "congklak",
    name: "Congklak",
    aspect: 1.7,
    historyLabel: "Sows",
    createBoard,
    seatIcon,
    renderHistory,
  });
})();
