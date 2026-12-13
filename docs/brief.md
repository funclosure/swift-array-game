# Project brief: array manipulation game

Local development setup. The repository lives on a Mac. The UI runs in the browser. The player types Swift. The Mac compiles it.

## Goal

Build a browser game in which the player writes Swift to manipulate arrays. During local development, the page does not compile Swift itself. A local server on the Mac receives the player's source, compiles it with the Mac's Swift toolchain, and returns the result to the browser.

## Decided

- The stack for the UI is web technology.
- The repo is local on the Mac, and the app is run locally.
- The UI is shown in the browser.
- Compilation happens on the Mac, not in the browser.
- The player types Swift, and that Swift is compiled and run. Swift has no `eval`, so this is a compile step, not an interpreter call.

## Recommended execution path

Compile the player's Swift to WebAssembly on the Mac, then run that module in the browser. This keeps the game in the browser, and the player's compiled code runs inside the browser sandbox.

A simpler first spike is allowed: compile and run the player's Swift natively on the Mac, and show only the output in the browser. That skips the WebAssembly SDK. Do not expose that native runner beyond the local machine, because it runs the player's code as a normal Mac process.

## Architecture

```text
Browser UI
  player types Swift
  shows compile errors, program output, and game state
        |
        |  HTTP on localhost
        v
Local server on the Mac
  receives source
  writes a temporary Swift package or file
  invokes the Swift toolchain
  returns diagnostics, or the built artifact
        |
        v
Swift toolchain on the Mac
  WebAssembly path: swift build --swift-sdk <wasm sdk id>
  native spike: swift build, then run, and return stdout/stderr
```

The browser talks only to `localhost`. The local server is the only process that calls `swift`.

## Components

1. **Browser UI.** An editor for the player's Swift, a way to submit it, a display for compiler diagnostics, and a display for program output and the array state. On the WebAssembly path, the page loads the returned `.wasm` and runs it.
2. **Local server.** Started from the repo, listening on localhost only. It accepts the player's source, compiles it, returns diagnostics or the result, and cleans up temporary build files.
3. **Compiler invocation.** Uses the Swift toolchain on the Mac. The WebAssembly path also needs the matching Swift SDK for WebAssembly from swift.org. Each submission gets its own temporary directory, and a timeout so a bad program cannot hang the server.
4. **Game.** The game shell can be ordinary web UI, or Swift compiled ahead of time to WebAssembly and shipped with the page. The shell is built once. Each player submission is compiled on demand.

## Player-code contract

Define this before building the editor flow:

- What the player is allowed to write: a full program, or a function the game calls.
- How the player's code receives the starting array.
- How the result comes back: printed output, a returned array, or both.
- Which Swift is in scope. For an array game, arrays, loops, and functions are the core. Do not promise UIKit, SwiftUI, or Apple-only APIs inside player code compiled for WebAssembly.

Until the game rules are written down, treat the contract as: the player submits Swift that transforms an array, and the page shows whether the result matches the level.

## Local setup

- macOS with a Swift toolchain from swift.org if the WebAssembly SDK is used. The Xcode toolchain is not the one the Swift.org WebAssembly getting-started guide uses.
- For the WebAssembly path, install the Swift SDK for WebAssembly that matches the toolchain version.
- Start the local server from the repo.
- Open the UI at the localhost URL the server prints.

## Out of scope for this local version

- Compiling Swift inside the browser.
- A public hosted compiler.
- Shipping an in-browser Swift compiler or a subset interpreter.

Those stay later options if the game is published. A public site cannot assume the visitor has a Mac Swift toolchain. If it is published later, either host a compiler service or download a compiler or interpreter into the browser.

## Acceptance criteria

- The repo runs on the Mac with one local start command.
- The UI opens in a browser on that Mac.
- The player can type Swift and submit it.
- The Mac compiles that submission.
- A successful compile shows the program's result in the browser.
- A failed compile shows the compiler diagnostics in the browser, without crashing the server.
- On the recommended path, the successful build is WebAssembly and it runs in the browser.
- The server is bound to localhost.

## Open points

- The rules of the array manipulation game are not specified yet: levels, allowed operations, and win condition.
- Choose the WebAssembly path or the native spike before wiring the result display.
- Choose the player-code contract: full program versus a function the game calls.

## The Mac, as found on 2026-12-13

- `swift` is Xcode's: Apple Swift 6.4.2, arm64-apple-macosx27.0.0.
- No swift.org toolchain in ~/Library/Developer/Toolchains, and no Swift SDKs installed (`swift sdk list`), so the WebAssembly path needs a swift.org toolchain and its matching WebAssembly SDK installed first. Installing them is the owner's call.
