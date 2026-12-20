# Contributing to anti-browser-use

Thanks for helping make the web's human/agent boundary measurable — from the page itself.

## What this project is

`anti-browser-use` is a dependency-free, framework-agnostic in-page detector that estimates, on a **0–1 scale**, how confident we are that a session is being driven by an automated browser agent rather than a human. Score `1` = strongest evidence; `0` = no evidence in the current window (including no activity at all).

Traditional bot detection looks for headless browsers, datacenter IPs, and fake fingerprints. Modern browser agents defeat all three: they run **real browsers with real profiles and real IPs**, often inside the user's own Chrome (e.g. Playwright/Puppeteer over the Chrome DevTools Protocol, or a `chrome.debugger` extension). What they cannot easily fake is *how a hand moves*.

## Why this exists: the agents we're fighting

Every browser agent, whatever the brand, runs the same discrete loop:

```
observe (screenshot / DOM / accessibility tree) → pick a target → move → act → verify → repeat
```

That loop produces measurable tells a continuous human sensorimotor loop doesn't:

- **Skydive** (cloud agents, each with its own computer and real browser; also OpenAI's computer-use interface of the same name): agents log into web tools and operate them at UI level. They observe via screenshots/DOM and act via CDP or OS-level clicks at machine speed — reaction times, dwell times, and cadences no hand produces.
- **Freedive** (Android agent "Pip"): executes tasks one tap at a time from a model's chosen tap point. Coordinate-targeted taps share the same structure — no approach path, no hover, no correction — transplanted to touch.
- **Browser-use class tools** (Browser Use, Skyvern, Stagehand, Claude/OpenAI computer-use, Playwright-MCP-driven coding agents): read page structure/accessibility tree, resolve an element, and dispatch click/fill/scroll operations against it. The operation targets the element's bounding box — hence dead-center clicks, `scrollIntoView` jumps, and keyless fills.

`anti-browser-use` doesn't try to fingerprint any one vendor (they all change fast). It scores the **agent action loop itself**, so new tools inherit the same tells. See [Parameters we capture](#parameters-we-capture) for the full list and [Roadmap](#roadmap--parameter-proposals) for signals we'd like to add with evidence.

## Parameters we capture

### Configuration parameters (set by the integrating app)

| Parameter | Default | Meaning |
|---|---|---|
| `threshold` | `0.75` | Score at/above which the session is "breached" (0.8 is stricter) |
| `intervalMs` | `5000` | Emission window length (5s/10s typical); window counters reset each emission; `0` disables the timer |
| `target` | `window` | `EventTarget` listened to / emitted on |
| `onScore` | — | Callback on every emission, including `0` for empty windows |
| `onBreach` | — | Callback the first time the score crosses `threshold` in a window |
| `autoStart` | `true` | Start listening on creation |

### Runtime parameters captured per event stream

Only timings, coordinates, and metadata are captured — **never key values, typed text, or clipboard contents**.

| Stream | Parameters captured | Used to derive |
|---|---|---|
| `pointermove` | `clientX/Y`, timestamp | inter-move `dt`, distance, path length, movement efficiency (displacement ÷ path length), >250px-in-<50ms teleport jumps, move timestamps in last 1s |
| `pointerdown` / `pointerup` | position, timestamp, target rect (`left/top/width/height`) | click count, suspicious-click flags, down→up duration, movement-start→click dwell, click offset ratios `rx=(x-left)/width`, `ry=(y-top)/height` (center ≈ 0.5/0.5) |
| `click` | timestamp, position, target rect | clicks with no `pointerdown` in prior 250ms (synthetic-click signature); center sampling fallback when pointerdown is absent |
| `keydown` | timestamp, key *length* only, modifier flags, `repeat` | inter-key intervals (mean, stddev, coefficient of variation), Ctrl/Cmd+V timing for paste provenance |
| `paste` | timestamp | paste provenance: within 1s of Ctrl/Cmd+V or a context-menu event = legitimate; otherwise suspicious |
| `input` | `inputType`, `data` *length* only | bulk `insertText` (>2 chars) with no keydown in the prior 300ms = keyless fill |
| `wheel` | `|deltaY|`, timestamp | delta magnitudes + inter-wheel intervals (mean/CV) |
| `contextmenu` | timestamp | legitimate paste provenance (right-click → Paste) |
| Environment (read once per score) | `navigator.webdriver`, UA string | deterministic automation flags |

### Derived signals, weights, and sample requirements

Score = `1 − exp(−Σ weightᵢ · signalᵢ · saturationᵢ)`, where `saturationᵢ` ramps 0→1 with sample count so thin evidence can't produce high confidence.

| Signal | Weight | Needs | Human pattern | Agent pattern |
|---|---:|---|---|---|
| `environment` | 2.2 | 1 | `webdriver=false` | `webdriver=true` / HeadlessChrome UA (Playwright/Puppeteer-launched browsers) |
| `teleportClicks` | 1.5 | 3 clicks | continuous pointer stream before every click | clicks with <3 moves in the prior second, or a >250px jump landing <300ms before the press |
| `syntheticClicks` | 1.3 | 1–2 clicks | every click preceded by `pointerdown` within 250ms | `click` with no preceding `pointerdown` (`element.click()`, JS-dispatched clicks); also samples the click target's center when pointerdown is absent |
| `fillWithoutKeys` | 1.2 | 1–2 events | typing, Ctrl+V paste, autofill-with-keys, menu paste | `insertText`/programmatic fill, bare `paste` with no key/menu provenance |
| `clickDuration` | 1.1 | 4 clicks | ~100ms holds, high variance | ~0–10ms holds, near-zero variance |
| `typingRhythm` | 0.9 | 9 key intervals | bursty, word-boundary pauses, CV ≳ 0.35 | fixed-delay `keyboard.type`, CV < 0.15 |
| `scrollRhythm` | 0.6 | 6 wheel events | varied deltas/intervals, momentum | identical `wheel(0, 500)` steps at identical intervals |
| `centerClicks` | 0.5 | 4 clicks w/ rect | aim at affordances (word, icon, thumb) | bounding-box center (`|rx−0.5|<0.08` and `|ry−0.5|<0.08`) every time |
| `trajectory` | 0.45 | 3 movements | curved, overshoot + correction, efficiency ≲ 0.9 | CDP straight lines / identical bézier, efficiency ≈ 1.0 |
| `clickDwell` | 0.35 | 3 clicks | settle/aim time before pressing | press <80ms after movement starts |

### Emission parameters

| Parameter | Meaning |
|---|---|
| `details.score` | 0–1 confidence for the current window |
| `details.threshold`, `details.breached` | configured threshold; whether crossed |
| `details.eventCount` | qualifying events seen this window |
| `details.signals[name]` | `{score, weight, samples, saturation}` per signal — attach this to bug reports |
| DOM events | `agent-behavior:score` every emission, `agent-behavior:breach` on threshold crossing (exported as `SCORE_EVENT` / `BREACH_EVENT`) |

## How it helps fight browser-use agents

1. **It scores the loop, not the tool.** Skydive-class cloud agents, Freedive-class touch agents, and CDP frameworks (Playwright/Puppeteer/Skyvern/Browser Use) all observe→target→act. `teleportClicks`, `clickDwell`, and `fillWithoutKeys` fire regardless of which brand dispatched the events.
2. **It works where the agent works.** Extension-driven agents (real Chrome, real account) pass network/fingerprint checks but still emit pointer/keyboard streams *in the page*. This library sits exactly there — no server round-trip, no browser-launch assumptions.
3. **It's explainable.** Unlike opaque bot scores, every emission carries per-signal sub-scores. A flagged Skydive session shows *why* (e.g. `fillWithoutKeys=1.0, typingRhythm=1.0`), which is what you need to tune friction: step-up auth, CAPTCHA, rate limits, or human review — not blanket blocks.
4. **Low friction by design.** Empty or quiet windows emit `0`. Saturation ramps mean a human's one straight-line move or one Ctrl+V paste can't tank a session.

**Honest limits:** humanized agents (recorded-trajectory replay, bézier + random-point clicking like ghost-cursor, Muse-style `natural` pointer profiles) erode the trajectory/teleport/center signals first. The structural tells — keyless fills, metronome cadence, sub-reaction-time dwells, zero purposeless movement — are the hard core and the focus of the roadmap below. This library is a signal for adaptive friction, not a standalone auth boundary.

## Development setup

Requirements: Node ≥ 18. No runtime dependencies; `playwright-core` is a devDependency for the live agent test.

```bash
npm install
npm test            # unit tests (synthetic event streams, node:test)
npm run demo        # live demo: http://127.0.0.1:4173/demo/
npm run test:agent  # Playwright drives the demo: agent must breach, human-like control must not
```

For `test:agent`, either have Google Chrome installed (`channel: 'chrome'`, tried headful then headless) or install the bundled Chromium:

```bash
npx playwright-core install chromium
```

### Code map

| File | What lives there |
|---|---|
| `src/index.js` | the whole detector: event handlers, per-window state, signal computation, scoring, timer/emissions |
| `src/index.d.ts` | public TypeScript types (`createBotDetector`, options, `BotScoreDetails`) |
| `test/detector.test.js` | unit tests with a fake `EventTarget` + injected clock: empty-window 0, agent-like breach-once-per-window, human-like below threshold, paste provenance, bulk-insert detection |
| `demo/index.html`, `demo/server.mjs`, `demo/app.js`, `demo/style.css` | zero-dependency static demo + server; shared score panel/breach banner (`app.js` also persists breaches to `sessionStorage` across multi-page navigations, as a real app would report them server-side) |
| `demo/shop.html`, `demo/feed.html`, `demo/social.html`, `demo/detail.html` | simulated big-site layouts: Amazon-style shop (search/filter/pagination), Pinterest-style masonry feed with infinite scroll, Meta/Instagram-style social feed (stories, posts, like/comment, infinite scroll) |
| `test-env/agent-test.mjs` | Playwright scenarios: textbook CDP agent vs human-like control (curved paths, varied timing), plus multi-page agent/human journeys across shop → detail → feed → social; screenshots land in `test-env/evidence/` (gitignored) |

## Adding or tuning a signal

1. Capture the raw parameter in the relevant handler in `src/index.js` (add fields to `freshState()`; keep the window-reset semantics).
2. Add the sub-score in `computeSignals()` with a `samples`-based saturation ramp. Prefer ratios/CVs over absolute thresholds where possible.
3. Assign a weight in `WEIGHTS` — justify it: deterministic signals (like `environment`) earn >2; single weak signals (like `trajectory`) stay ≤0.5.
4. Add a unit test in `test/detector.test.js`: one agent-like stream that fires it, one human-like stream that doesn't.
5. Extend `test-env/agent-test.mjs` if the signal needs a real browser to validate, and run the full rig.
6. Document the parameter in the tables above in the same PR.

Please don't tune weights against a single synthetic stream — include the `getDetails()` dump for both streams in the PR description.

## Pull requests

- Keep the zero-runtime-dependency rule; vanilla `EventTarget` code only.
- Never store key values, typed text, clipboard content, or anything beyond timing/position/length metadata (privacy is a feature — see README).
- New signals need unit tests *and* a false-positive discussion (assistive input, trackpads, switch devices, screen readers are first-class citizens here).
- Update `README.md` signal table + this file's parameter tables when behavior changes.
- Conventional-ish commit subjects (`feat:`, `fix:`, `docs:`, `test:`) help enormously.

## Reporting false positives / missed agents

Open an issue with:

1. `detector.getDetails()` JSON captured around the incident (per-signal scores + sample counts),
2. whether input came from a trackpad/mouse/assistive device,
3. if it's a missed agent: which tool (Skydive, Freedive, Playwright, …) and what it was doing.

## Roadmap & parameter proposals

Not yet captured — proposals welcome, with evidence:

- `getCoalescedEvents()` emptiness + `PointerEvent` pressure/tilt defaults (hardware-stream absence signature)
- Trajectory entropy / overshoot-and-correction detection (vs. merely straightness)
- Pre-click hover stream richness (incidental hovers, `mouseenter` provenance, dwell distribution)
- Scroll provenance: cursor parked in container center before wheel, `scrollIntoView` jump detection, momentum absence
- Visibility/focus/occlusion parameters (`document.hidden`, `hasFocus`) for background-tab agents
- Reaction-time-after-render distributions (clicks landing before first paint settles)
- Cross-window session features (cadence regularity over minutes, not just 5s windows)

## Code of conduct & ethics

Be kind, be precise, assume good faith. This is defensive tooling: use it to add proportionate friction for automation, never to discriminate against users of assistive technology — if a change would flag switch/screen-reader input, it needs a mitigation plan in the PR.
