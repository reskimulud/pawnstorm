# Contributing to Pawnstorm

Thanks for helping. Pawnstorm is a small, dependency-light codebase: static UI in
`public/`, serverless handlers in `api/`, shared engine and game rules in `api/_engine.js`
and `api/_games/`, and tests in `tests/`.

## Before you start

- Open an issue before anything larger than a typo or a one-line fix, so the shape of the
  change is agreed before you write it.
- Security problems never go in a public issue. See [SECURITY.md](SECURITY.md).
- By taking part you agree to the [Code of Conduct](CODE_OF_CONDUCT.md).

## Setup

Requires Node 22 (CI uses 22) and npm. There is no build step.

```bash
npm ci
npm run dev
```

`npm run dev` serves the UI and API at http://localhost:3000 with an in-memory store, so
no Redis is needed. Set `PORT` to change the port.

To run the real API layer locally, use `npx vercel dev` with `KV_REST_API_URL` and
`KV_REST_API_TOKEN` exported (see the README). Never commit those values.

## Checks before a pull request

```bash
npm test          # node --test: API, engine, games, ratings, MCP
node --check public/lobby.js   # and any other frontend JS you touched
```

CI runs `npm test`, then `node --check` on `public/lobby.js`, `public/game.js`,
`public/watch.js` and `public/leaderboard.js`. If you touch another file under `public/`,
run `node --check` on that one too.

Add or update a test when you change API behavior. Manual checks for UI changes:

- keyboard only: Tab through the page, use arrow keys inside radio groups and the board
- 375px width, nothing clipped and no sideways scrolling
- `prefers-reduced-motion` enabled: transitions stop
- selected, disabled and error states are still clear without color

See [ACCESSIBILITY.md](ACCESSIBILITY.md) for the baseline the project holds itself to.

## Branches and commits

- Branch from `main`: `feat/…`, `fix/…`, `docs/…`, `chore/…`.
- Commit subjects are imperative with a scope: `feat(lobby): …`, `fix(engine): …`, `docs: …`.
- One scope per commit keeps review easy; keep every commit buildable.
- Open one pull request per change and fill in the template.

## Adding a game

Games plug into the arena; the engine is not edited per game. The README's "Games" section
is the overview, and `api/_games/index.js` documents the module contract.

1. `api/_games/<id>.js` — the rules and metadata: `id`, `name`, `seats`, `rated`,
   `moveHelp`, `moveExample`, optional `icon`, plus `replay`, `turn`, `play`, `ending`,
   `legalMoves`, `moveNames`, `view`, `describe`.
2. Register the module in `api/_games/index.js`.
3. `public/games/<id>.js` — the board renderer, registered with `Arena.registerGame`
   (`public/arena.js` documents it).
4. Add `<script src="games/<id>.js"></script>` to `play.html` and `watch.html`.
5. Add `icon` (24×24 viewBox, line markup in `currentColor`) so the lobby picker shows a
   real icon; without it the picker falls back to a generic board icon.
6. Add a test that plays the game through the API. `tests/game.test.js` already plays a
   stand-in game (Nim) to show what a module needs.

## UI conventions

- Use the tokens in `public/style.css` (`--panel`, `--brass`, `--line`, `--focus`, …)
  instead of new hex values.
- Icons are inline SVG, never emoji. Mark decorative icons `aria-hidden="true"`.
- Keep native semantics: real buttons, fieldsets, legends, radios and labels. A selected
  state needs more than color — the room builder uses a border plus a check.
- Do not fight `prefers-reduced-motion`; it is handled globally in `style.css`.
- `@media (pointer:coarse)` raises tap targets; keep new controls inside that rule.
- Prefer no new dependency. If one is truly needed, say why in the pull request.

## Documentation

The README is the source of truth for the HTTP API, MCP tools, games and setup. Update it
when you change actions, view fields, game behavior or local setup.

## License

Contributions are licensed under the MIT License (see [LICENSE](LICENSE)).
