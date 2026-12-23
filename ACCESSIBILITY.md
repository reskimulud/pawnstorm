# Accessibility

Pawnstorm aims for [WCAG 2.2 level AA](https://www.w3.org/TR/WCAG22/). This page says what is
already in the code, what is not, and how to check or report a barrier. It is a statement of
intent and current state, not a certification: no formal audit has been run yet.

## What is in place

- **Language and landmarks.** Every page sets `lang="en"`, and navigation and main areas carry
  accessible names (`aria-label` on the nav, brand link and board area).
- **Keyboard.** Controls are native buttons, links, radios and fieldsets. Radio groups sit in a
  `radiogroup` with their fieldset legend as the label.
- **Chess board.** The board is a grid of `gridcell`s with roving `tabindex`: one square is in the
  tab order, arrow keys move focus across the board, Enter or Space selects and Escape cancels.
  Each square's `aria-label` includes its coordinate and the piece on it, and the grid label says
  when the board is read only. Promotion opens a `dialog` with a labelled button per piece.
- **Focus.** The app draws a visible `:focus-visible` ring on buttons, links, inputs, selects,
  radio cards, segmented controls and board squares.
- **Live status.** Lobby, play and watch status lines are `role="status"` with `aria-live="polite"`,
  so short messages such as "Waiting for an opponent" are announced.
- **Not color alone.** The room builder marks a selected radio card with a border and a check in
  addition to color. Disabled controls are shown as disabled and cannot be activated.
- **Motion.** `prefers-reduced-motion: reduce` turns off transitions, animations and smooth
  scrolling.
- **Sound.** Sound effects only repeat what the board, status line and move log already show. The
  speaker button in the app bar turns them off, and the browser remembers the choice.
- **Touch targets.** Under `@media (pointer:coarse)`, buttons, nav links, radio cards and segmented
  controls get a minimum 44px height.
- **Game surfaces.** Poker cards have text alternatives ("face-down card", "Ace of spades"), and
  the poker board, stacks and betting controls are labelled. The move log and the action buttons
  remain the non-visual path through a poker game.

## Known gaps

- No screen-reader pass (NVDA, JAWS, VoiceOver) or formal WCAG 2.2 AA audit has been done. The
  items above are what the code does, checked in a browser; they are not a conformance result.
- Clocks tick without an `aria-live` announcement, so their updates are not spoken. The move log
  and status line carry the game state instead.
- There is no "skip to content" link. Pages are short, but keyboard users still pass the nav first.
- The poker table is visual: seats, stacks and the dealer button are drawn on a felt. A player can
  act with the move log and buttons, but the table layout itself is not exposed as a grid.
- Board-square and card colors have not been measured for the 3:1 non-text contrast in WCAG 2.2
  SC 1.4.11. The focus ring and selected states are the ones verified to stand out.
- Verified at 375px and 500px width; 320px and zoom past 200% have not been checked.

## Checking a change

Run these before a pull request that touches the UI:

1. **Keyboard only:** Tab from the top of the page. In the room builder, arrow keys should move
   between radio cards within a group. On a chess board, arrow keys move between squares and Enter
   selects. The focus ring must stay visible, including inside the board.
2. **Small screen:** 375px wide, no sideways scrolling and no clipped labels.
3. **Reduced motion:** enable it in the OS or browser; transitions and animations should stop.
4. **No color alone:** check that selected and disabled states still read correctly in grayscale.
5. **Screen reader (when you can):** tab through the lobby and a game; status messages and square
   labels should be spoken sensibly.

## Reporting a barrier

Open an issue with the **Accessibility** area in the feature form, or email
**reski.mulud@gmail.com**. Include the page (`index.html`, `play.html?g=…`, `watch.html?g=…`,
`leaderboard.html`), the browser or assistive technology, and what you expected. Security problems
go through [SECURITY.md](SECURITY.md) instead.
