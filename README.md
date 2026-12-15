# Swift array game

A browser game where you learn Swift by transforming arrays. Each level shows a starting array and a target. You write `transform(_:)`, and your Mac compiles and runs it against the level's tests.

https://github.com/user-attachments/assets/0050ba41-d2e9-4c84-92eb-5eb5e2a7eb40


It's a local tool for one Mac. A small Node server compiles your code with Xcode's `swiftc`, runs it in a macOS sandbox, and the page shows compiler errors or each test's result as coloured tiles.

```swift
func transform(_ array: [Int]) -> [Int] {
    array.filter { $0.isMultiple(of: 2) }
}
```

## Requirements

- macOS with **Xcode** (for `swiftc`, `sourcekit-lsp` and `swift-format`)
- **Node 22** or later. There are no npm dependencies and no build step.
- Optional: **SwiftLint** (`brew install swiftlint`) for extra style hints
- Optional: the **Claude Code** CLI (`claude`), logged in, for the coach and for new levels. No API key is used; it calls `claude -p` with your existing login.

## Run

```sh
npm start            # or PORT=8138 npm start
```

Then open http://localhost:8137.

## What's in it

- **Levels**: seven built-in levels (reverse, map, filter, rotate, dedupe, running total, sort), each with a starting array and hidden edge-case tests such as `[]`. The levels map shows progress, the type of each challenge and your history.
- **Real compiler feedback**: diagnostics from `swiftc`, clickable to jump to the line; crashes and timeouts are reported per test.
- **Editor help**: syntax colours, autocomplete from `sourcekit-lsp`, live style hints from `swift-format` and SwiftLint, and **Format** (Ctrl+I).
- **Methods tab**: a short reference of the array methods each level needs, with examples.
- **Coach**: Claude reviews your code and its test results, gives tips, suggests a fix shown as a diff (checked on your Mac before you see it), and answers follow-up questions.
- **New levels**: Claude designs a level and writes a reference solution; your Mac runs that solution to produce the targets, so they come from real Swift. Claude favours challenge types you've done least.

## Player contract

```swift
func transform(_ array: [Int]) -> [Int]
```

The game calls it on the starting array and on each hidden test. Helper functions and types are fine; top-level statements are not. `print` output is shown with each test. Only the Swift standard library is promised.

## Safety

The server runs the code you type as a normal Mac process, so it is built to stay local:

- It binds `127.0.0.1` only and refuses requests whose `Host` or `Origin` isn't its own (DNS rebinding and CSRF protection).
- Each submission gets its own temp directory, a 30 s compile limit and a 2 s run limit per test, with output and source size caps.
- The compiled program runs under `sandbox-exec` with no network, no `fork`, no writes outside its temp directory and no reads under `/Users`. `sandbox-exec` is deprecated; treat this as defence in depth, not a guarantee.
- The coach and level designer run `claude -p` with no tools and no MCP servers, in an empty temp directory.

Don't expose this server to the internet.

### Optional: other devices on your tailnet

```sh
tailscale serve --bg --https=8137 http://127.0.0.1:8137
npm run start:tailnet
```

`start:tailnet` reads this Mac's Tailscale name and also accepts requests proxied from `https://<name>:8137`. The server still binds `127.0.0.1`; anyone on your tailnet can then run Swift on this Mac, inside the sandbox. To allow other proxy hosts, set `GAME_PROXY_HOSTS=host:port,…`.

## How it fits together

```text
web/index.html      the whole interface (no framework, no build)
web/swiftlet.js     a small in-page Swift subset, used only when no server is reachable
server/index.mjs    HTTP server, host/origin checks, compile queue
server/runner.mjs   swiftc + sandbox-exec, one process per test
server/levels.mjs   built-in levels (also listed in web/index.html; keep them in sync)
server/lsp.mjs      autocomplete via one long-lived sourcekit-lsp
server/lint.mjs     swift-format and SwiftLint hints, Format
server/coach.mjs    tips, suggested code and follow-ups via claude -p
server/designer.mjs new levels from Claude, checked by running its reference
demo/               records the demo video: Claude plays the game in headless Chrome
docs/               the original brief and the plan for this first version
```

Opened without the server (for example as a static file), the page falls back to `web/swiftlet.js`, an interpreter for a subset of Swift whose errors follow `swiftc`'s wording. It is there only so the interface can be tried; the real game compiles with `swiftc`.

Levels made by Claude are saved in `data/generated-levels.json` (gitignored). Progress, code and history live in the browser's `localStorage`.

Settings: `PORT` (default 8137), `GAME_COACH_MODEL` (default `sonnet`), `GAME_PROXY_HOSTS`.

### Recording the demo video

With the game running, `npm run demo` plays it from the title card to a freshly made level and writes `demo/out/swift-array-game-demo.mp4` (1080p, about two and a half minutes). It needs Google Chrome and `ffmpeg`, and nothing from npm: `demo/recorder.mjs` sends real mouse and key events over the DevTools protocol, saves the screencast frames, and joins them with ffmpeg. Nothing is mocked, so the coach's answers and the new level differ in every take. Slow waits are sped up, and the answer to the new level is checked off camera before it is typed. `FROM=<scene>` and `UNTIL=<scene>` record part of it (`mirror`, `double`, `evens`, `running`, `coach`, `newlevel`).

## Not done yet

- The WebAssembly path from the brief: compile to `.wasm` with a swift.org toolchain and run it in the browser, so player code never runs as a native process.
- Rules beyond "match every test": allowed operations, scoring.

## Licence

MIT. See `LICENSE`.
