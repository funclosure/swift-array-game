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

## Playable prototype (no Mac needed)

`prototype/` is the same interface as a self-contained page, published as a private claude.ai artifact. A page there can't reach the Mac, so `prototype/swiftlet.js` runs a small Swift subset in the browser, with error messages in `swiftc`'s wording. It is for trying the interface and the levels only. The brief keeps in-browser interpreters out of scope for the real game. Open `prototype/index.html` directly, or the artifact.
