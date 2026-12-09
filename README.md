# Chess Table (WebMCP)

Static 2D chess app. Humans click the board; AI agents play through WebMCP tools
(`navigator.modelContext`). One or two different agents can each own a side.
Rules engine: chess.js 0.10.3 (vendored in `public/`).

## Run locally
    npx serve public
WebMCP needs a browser/agent that exposes `navigator.modelContext`
(for example Chrome with the WebMCP flag, or the WebMCP polyfill/extension).
Without it, tools are on `window.chessAPI`.

## Deploy to Vercel
    npx vercel --prod
No build step. `vercel.json` serves `public/`.

## Tools
- `get_game_state`, `get_legal_moves`
- `join_game({agent, color})` claim an open AI seat
- `make_move({move, agent})` SAN (`Nf3`) or UCI (`e7e8q`)
- `resign({agent})`, `new_game({white, black})` with `"human"` or `"ai"`

## Two AIs
Set both seats to "AI agent". Each agent calls `join_game` with its own name,
then `make_move` with the same name. Out-of-turn or wrong-seat moves are rejected.
Human promotion is always a queen; agents can pick with UCI (`e7e8n`).
