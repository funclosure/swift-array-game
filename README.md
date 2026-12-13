# Swift array game

A browser game where you write Swift to transform arrays. The Mac compiles it.

This is the **native spike** from `docs/brief.md`. A local server compiles the player's Swift with the Mac's `swiftc` and runs it as a sandboxed local process. The browser shows compiler diagnostics, or each test case's result. The plan and the defaults chosen are in `docs/plan.md`.

## Run

```sh
npm start            # PORT=8138 npm start for another port
```

Then open http://localhost:8137. Needs Node ≥ 22 and Xcode's Swift; there are no npm dependencies. The server listens on 127.0.0.1 only. 
From the owner's other tailnet devices (his choice, made 2026-12-13): run `npm run start:tailnet`, with `tailscale serve --bg --https=8137 http://127.0.0.1:8137` set up on this Mac. Then open https://<your-mac>.<tailnet>.ts.net:8137. The server still binds 127.0.0.1. It also accepts that one proxied host, and its `https` origin. That lets any device on the tailnet run Swift on this Mac, inside the sandbox. Plain `npm start` stays local-only.

## Player contract

```swift
func transform(_ array: [Int]) -> [Int]
```

The game calls it on the starting array and on a few hidden test arrays. A level is solved when every result matches.

## One page, two engines

`web/index.html` is the whole interface: a Swift editor with syntax colours, plus coloured tiles. When the local server serves it, it detects `/api/levels` and every Run compiles with `swiftc` on the Mac. Opened anywhere else, for example as the private claude.ai artifact, it can't reach the Mac. There it falls back to `web/swiftlet.js`, a small in-page Swift subset whose error messages use `swiftc`'s wording. That fallback is only for trying the interface; the brief keeps in-browser interpreters out of scope for the real game.

The level list is in both `server/levels.mjs` and the page, so keep the two in sync.

## Coach (tips from Claude)

On the local server, **Get tips** sends your code to `POST /api/tips`. The server compiles and runs the code again, then asks a headless Claude Code session for at most 3 tips (`claude -p`, `server/coach.mjs`). That session runs with no tools and no MCP servers, in an empty temp dir, and uses the `claude` CLI's existing login, so no API key is needed. If some tests fail, the coach gives a nudge, not the answer; if all pass, it suggests more idiomatic or faster Swift. **Suggest code** asks the same session for a complete updated file instead: the smallest fix if tests fail, a more idiomatic version if they pass. The server compiles and runs the suggestion on the level before returning it, retrying once if it fails. The page shows it as a diff against your code, with Apply and Undo. The Coach panel is a conversation: type a follow-up and the server sends Claude the earlier messages, plus your current code and fresh test results. Each call is still a stateless `claude -p`, with the last 12 messages included. If a reply contains a complete file defining `transform`, it is checked and shown as a diff too. The conversation resets when you change level or press Clear. The model defaults to `sonnet`; set `GAME_COACH_MODEL` to change it. For streaming or follow-up questions, switch to `@anthropic-ai/claude-agent-sdk`, as other Claude Code apps do.

## Training wheels: Methods and autocomplete

- **Methods** (tab next to Result): a short reference of the array methods, loops and collections these puzzles need, each with a one-line example. The ones useful for the current level are listed first and starred. It is a curated list in `web/index.html` (`METHODS`, `TOOLS`), the same in both engines.
- **Autocomplete**: type `.` after a name, or two letters of a name, or press Ctrl+Space. ↑↓ choose, Enter or Tab inserts, Esc closes. On the Mac the suggestions come from `sourcekit-lsp` (Xcode's language server), via `POST /api/complete`. The server keeps one sourcekit-lsp process and one in-memory document per tab, in an empty temp workspace; it only analyses code, never runs it (`server/lsp.mjs`). Closure arguments are inserted the way a beginner writes them, as `filter { $0 }`, with the part to replace selected. In the browser preview the same curated list stands in.

## New levels from Claude

On the Mac, **✦ New** in the level bar asks Claude for a new level: easier, same or harder than what you've solved, with an optional theme ("something with Set"). The server (`server/designer.mjs`) sends Claude the existing levels and your solved code, and Claude replies with a title, goal, hint, Methods-tab tools, 4–6 inputs and a reference solution in Swift. The Mac compiles and runs that reference to produce the expected outputs, so targets come from real Swift. A level whose reference doesn't compile, crashes, or leaves the first array unchanged is rejected, and Claude gets one retry with the reason. It takes about 7 s.

Made levels are saved in `data/generated-levels.json` (gitignored), with the reference kept on the server only. The page lists them after the built-in levels, marked ✦, with a **Remove level** button.

## Lint and Format

On the Mac the editor checks style while you type (half a second after you stop). `POST /api/lint` runs two tools on the code, in a temp dir, without running it:
- **swift-format** (ships with Xcode): indentation and spacing at 4 spaces, plus syntax errors before you press Run.
- **SwiftLint** (Homebrew, optional): a curated list of about 30 beginner-friendly rules (`for … where`, `isEmpty`, `contains`, `min()` over `sorted().first`, trailing closures, `+=`, avoiding `!`…), with friendlier wording in `server/lint.mjs`.

Hints show as dotted underlines and purple line numbers, and in a bar under the editor (click a hint to jump to it). **Format** (or Ctrl+I) runs `swift-format format` and keeps Undo working.

## Levels map

The header shows one bar per level (green solved, white current, violet made by Claude), the current level, and ‹ › to step through. Clicking it opens **Your levels**: progress, a breakdown by challenge type (Reorder, Map, Filter, Accumulate, Sets, Pairs, Count), and every level on a path with its type and history: when you solved it and how many runs it took, how many tries so far, or "Up next". History is kept in the browser (`sag:history`). **A new level from Claude** lives at the bottom of the panel; Claude is told which types you've solved least and prefers those.
