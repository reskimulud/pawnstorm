/* Congklak board for the play and watch pages: one oval wooden board with a store at
 * each end and two rows of seven pits between them. Player 2's row is drawn reversed so
 * the pits read as a single ring: w1..w7 (bottom), the w store (right), b1..b7 (top,
 * right to left), then the b store (left). */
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
    const button = el("button", `ck-pit${playable ? " playable" : ""}${seeds > 0 ? "" : " bare"}`);
    button.type = "button";
    button.disabled = !playable;
    button.setAttribute("aria-label", `Pit ${num}${seeds > 0 ? `, ${seeds} seeds` : ", empty"}${playable ? ", sow" : ""}`);
    button.textContent = seeds > 0 ? String(seeds) : "";
    if (onClick) button.onclick = () => onClick(String(num));
    return button;
  }

  /* A store is a big round hole between the two rows, tinted with that seat's wood tone. */
  function storeEl(seat, count) {
    const store = el("div", `ck-store ${seat}`);
    const hole = el("div", "ck-hole", String(count));
    hole.setAttribute("role", "img");
    hole.setAttribute("aria-label", `${SEAT_NAME[seat]} store, ${count} seeds`);
    store.append(hole);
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
      const legal = new Set((S?.legal_moves || []).map((m) => m.pit));
      const open = (seat, pit) => canMove && S.turn === seat && legal.has(pit);

      const top = el("div", "ck-row");
      for (let i = PITS - 1; i >= 0; i--) top.append(pitEl(i + 1, pits[PITS + i], open("b", i + 1), onMove));

      const bottom = el("div", "ck-row");
      for (let i = 0; i < PITS; i++) bottom.append(pitEl(i + 1, pits[i], open("w", i + 1), onMove));

      const middle = el("div", "ck-mid");
      middle.append(top, bottom);

      board.replaceChildren(storeEl("b", stores.b), middle, storeEl("w", stores.w));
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

  /* The view describes only the last sow. When a bot answered in the same update, a short sow stands
   * in for the moves before it. */
  function sounds(prev, next) {
    if (next.ply <= prev.ply || !next.last_move) return [];
    const at = next.ply - prev.ply > 1 ? 0.6 : 0;
    const seeds = Math.min(next.last_move.seeds, 16);
    const end = at + seeds * Sfx.SEED_GAP;
    const cues = at ? [["sow", 0, 5], ["sow", at, seeds]] : [["sow", 0, seeds]];
    // Passing a store drops one seed in it; a bigger gain is a capture or the final sweep.
    const gain = next.stores.w + next.stores.b - prev.stores.w - prev.stores.b;
    if (gain > 2) cues.push(["scoop", end]);
    else if (gain > 0) cues.push(["store", end]);
    return cues;
  }

  Arena.registerGame({
    id: "congklak",
    name: "Congklak",
    aspect: 3.6,
    historyLabel: "Sows",
    createBoard,
    seatIcon,
    renderHistory,
    sounds,
  });
})();
