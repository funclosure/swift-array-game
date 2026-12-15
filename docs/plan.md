# Plan: native spike

The brief allows a first spike that compiles and runs the player's Swift natively on the Mac and shows the result in the browser. This is that spike. The WebAssembly path waits for a decision on installing a swift.org toolchain and its WebAssembly SDK.

## What gets built

- **One start command:** `npm start` (plain Node 24, no dependencies, so nothing to install). It prints the URL.
- **Local server** (`server/`): Node's built-in `http`, bound to `127.0.0.1` only. It serves the page and one API:
  - `GET /api/levels` gives the levels (inputs and expected outputs).
  - `POST /api/run` with `{ levelId, source }` compiles and runs the code. It returns either compiler diagnostics or one result per test case.
- **Browser page** (`web/`): plain HTML, CSS and JS, no build step. It has a level list, the goal, the starting and target arrays, a code editor (a textarea with line numbers, Tab indent and ⌘/Ctrl+Enter to run), diagnostics you can click to jump to the line, and a pass/fail result for each case with the array the player's code produced and anything it printed.

## Player-code contract (first version)

The player writes a function that the game calls:

```swift
func transform(_ array: [Int]) -> [Int] {
    // return the transformed array
}
```

- Elements are `Int`.
- The player may add helper functions, structs and extensions. Top-level statements are a compile error, because the player's file is not `main.swift`.
- `print` is allowed. Its output is shown with each case but does not count toward the result.
- Only the Swift standard library is promised. The harness doesn't import Foundation. That keeps the contract valid for a later WebAssembly build.
- The server writes `player.swift` (the player's text) and a generated `main.swift` harness. The harness calls `transform` on one case, chosen by a command-line argument, and prints the result on a marker line. The marker carries a random nonce for each submission.

## Game rules (defaults until real rules are written)

- A level has a goal, a starting array, and a few more hidden test inputs, including edge cases such as an empty array. The code runs on every case.
- A level is solved when every case returns the expected array. The UI shows which cases failed and why.
- There are no restrictions on operations yet. For example, `sorted()` is allowed on the sort level. "Allowed operations" is a later rule.
- Levels live in `server/levels.mjs`. Each one has a JS reference function, so expected outputs are computed rather than typed by hand.
- Progress (solved levels, code for each level) is kept in the browser's `localStorage`.

## Safety (the native runner runs the player's code as a Mac process)

- The server listens on `127.0.0.1` only.
- Requests whose `Host` isn't `localhost`/`127.0.0.1` on our port are refused. That blocks DNS rebinding.
- Opt-in exception (this departs from the brief's "local machine only"): `npm run start:tailnet` also accepts this Mac's own Tailscale name and its `https` origin, reached through `tailscale serve`. Only devices on the owner's tailnet can reach it.
- `POST /api/run` needs `Content-Type: application/json` and a same-origin `Origin`. That stops another website open in the browser from making the Mac run code (CSRF).
- Each submission gets its own temp dir under the system temp folder. The dir is deleted afterwards.
- Compile timeout is 30 s. Each run is capped at 2 s. On timeout the whole process group is killed.
- Output is capped at 64 KB for each stream. Source is capped at 64 KB.
- The compiled program runs under `sandbox-exec` (macOS Seatbelt) with no network, no fork, no file writes outside its temp dir, and no reads under `/Users`. `sandbox-exec` is deprecated but works on macOS 27. This is defence in depth, not a promise.
- One compile at a time. Later submissions queue, at most 4 waiting.

What was built after this plan (coach, autocomplete, lint, new levels from Claude, the levels map) is described in the README.

## Later (not in this spike)

- The WebAssembly path: a swift.org toolchain plus a matching Swift SDK for WebAssembly, then `swift build --swift-sdk …` on the server and the `.wasm` run in the page. It needs a go-ahead to install them.
- Real game rules: levels, allowed operations, scoring.
- A real editor (CodeMirror or Monaco), with diagnostics shown inline.
