# anti-browser-use

**Detect AI browsing agents and browser automation on your website — in the browser, with a 0–1 confidence score.**

`anti-browser-use` is a lightweight, dependency-free JavaScript library that watches how a visitor moves the mouse, clicks, types, pastes, and scrolls, then scores how likely that behavior was produced by an automated agent (Playwright, Puppeteer, CDP-driven agents, computer-use agents) instead of a human. It emits the score on a timer **and** instantly when it breaches a threshold you set — perfect for triggering extra verification, step-up challenges, rate limiting, logging, or support review.

> Agents like **Skydive** agents (each with its own cloud computer and real browser), **Browser Use**, **Skyvern**, **Stagehand**, and computer-use agents such as **Freedive** don't look like classic bots: they run real browsers, from real IPs, with real accounts. What gives them away is *how* they act — teleporting cursors, dead-center clicks, metronome typing, pastes with no keystrokes. That's exactly what this library measures.

<details>
<summary>Table of contents</summary>

- [Why](#why-agents-slip-past-classic-bot-detection)
- [Quick start](#quick-start)
- [What it detects](#what-it-detects)
- [How scoring works](#how-scoring-works)
- [Live demo & Playwright agent test](#live-demo--playwright-agent-test)
- [API](#api)
- [Privacy & limitations](#privacy--limitations)
- [Contributing](#contributing)

</details>

## Why agents slip past classic bot detection

| Classic bot checks | AI browser agents |
|---|---|
| Headless browser, datacenter IP, fake fingerprint | Real browser (Playwright/Puppeteer/CDP), residential IP, your user's own logged-in profile |
| `navigator.webdriver`, missing plugins, SwiftShader WebGL | Often absent — agents drive *your* browser via CDP or an extension |
| Rate / IP velocity heuristics | Human-paced at the network layer |

The remaining tell is **behavior**: an agent runs a discrete *observe → pick a target → move → act → verify* loop, while a human runs a continuous, noisy sensorimotor loop. `anti-browser-use` scores that difference, per session, in-page.

## Quick start

```bash
npm install anti-browser-use
```

```js
import { createBotDetector } from 'anti-browser-use';

const detector = createBotDetector({
  threshold: 0.75,      // breach when bot confidence >= 0.75 (try 0.8)
  intervalMs: 5000,     // emit a score every 5s (or 10000 for 10s)
  onScore(score, details) {
    // Every emission, including 0 when the window had no activity.
    console.log('bot confidence', score.toFixed(2), details.signals);
  },
  onBreach(score, details) {
    // Fires immediately, once per window, the first time the threshold is crossed.
    stepUpVerification(score);
  },
});
```

In React:

```jsx
useEffect(() => {
  const detector = createBotDetector({
    threshold: 0.8,
    intervalMs: 10000,
    onBreach: (score) => reportToServer(score),
  });
  return () => detector.stop();
}, []);
```

Prefer DOM events over callbacks? Both are emitted:

```js
import { SCORE_EVENT, BREACH_EVENT } from 'anti-browser-use';

window.addEventListener(SCORE_EVENT, (e) => console.log(e.detail.score));
window.addEventListener(BREACH_EVENT, (e) => console.log('agent likely', e.detail));
```

## What it detects

Ten explainable signals — `details.signals` in every emission shows each sub-score and its sample count, so you can see *why* a session was flagged:

| Signal | Agent tell it catches |
|---|---|
| `teleportClicks` | Clicks with no preceding pointer stream, or >250px cursor jumps in <50ms straight into a click |
| `syntheticClicks` | `click` events with no preceding `pointerdown` — the `element.click()` / JS-dispatched-click signature real input never has |
| `trajectory` | Perfectly straight-line cursor travel (movement efficiency ≈ 1.0) |
| `clickDwell` | Clicking <80ms after movement starts, repeatedly — no aim/settle time |
| `centerClicks` | Clicks landing on the exact center of the target element's bounding box |
| `clickDuration` | Mouse down→up in near-zero time with near-zero variance (humans: ~100ms, variable) |
| `typingRhythm` | Metronome inter-key intervals (low coefficient of variation) |
| `fillWithoutKeys` | Paste or bulk fill with no Ctrl/Cmd+V, no context-menu paste, no keystrokes |
| `scrollRhythm` | Identical wheel deltas at identical intervals |
| `environment` | `navigator.webdriver`, HeadlessChrome UA |

## How scoring works

- **Score ∈ [0, 1]** per emission window: `0` = no evidence of automation, `1` = every signal maxed. Silence emits `0` — no activity is never treated as evidence.
- **Windowed**: counters reset every `intervalMs` (default 5s). Breach callbacks fire *immediately* on crossing, once per window — you don't wait for the next tick.
- **Saturating evidence sum**: `score = 1 − exp(−Σ weightᵢ · signalᵢ · saturationᵢ)`. Each signal needs a minimum sample count before it earns full weight, so two odd events can't max the score — but co-occurring strong signals (teleport clicks + metronome typing + keyless paste) compound toward 1 fast.
- **Tune it**: `threshold: 0.75` catches obvious agents; `0.8`+ reduces false positives on unusual-but-human input. Log `details.signals` and tune against your own traffic.

### Options

| Option | Default | Meaning |
|---|---|---|
| `threshold` | `0.75` | Breach when score ≥ threshold |
| `intervalMs` | `5000` | Emission period; `0` disables the timer (use `flush()`) |
| `onScore` | — | `(score, details)` on every emission |
| `onBreach` | — | `(score, details)` on first threshold crossing per window |
| `target` | `window` | `EventTarget` to listen/emit on |
| `autoStart` | `true` | Start listening immediately |

Methods: `start()`, `stop()`/`destroy()`, `reset()`, `flush()`/`emitNow()`, `getScore()`, `getDetails()`.

## Live demo & Playwright agent test

See it catch a real agent, and spare a human-like control:

```bash
npm install
npm run demo          # http://127.0.0.1:4173/demo/ — move/type/scroll and watch the score
npm run test:agent    # Playwright drives the demo: textbook CDP agent vs human-like control
```

`npm run test:agent` launches Chrome via Playwright (`channel: 'chrome'`, or install a bundled Chromium with `npx playwright-core install chromium`) and runs four scenarios: a CDP-style agent (teleporting cursor, dead-center clicks with ~0ms hold, `insertText` fill, fixed-delay typing, metronome scrolling) and a **multi-page journey** across simulated big-site layouts — an Amazon-style shop (search → product → add-to-cart), a Pinterest-style masonry feed with infinite scroll, and a Meta/Instagram-style social feed (scroll, double-click like, keyless comment) — each with a human-like control (curved paths, varied aim points/timing, per-character typing). Breaches persist across page navigations (via `sessionStorage`, as a real app would report them to its server). It asserts agents breach `0.75` and human-like runs don't, prints every signal, and saves screenshots to `test-env/evidence/`.

Last verified locally: **agent scored 0.987 and breached; human-like control scored 0.36 and was not flagged** — and in the multi-page journey the agent breached on the shop, detail, and social pages (3 cross-page breaches) while the human-like run stayed clean (0 breaches). (`navigator.webdriver` is masked in the rig so results reflect behavior, not the launch flag.)

## Privacy & limitations

- **Privacy:** records only timings, coordinates, and event metadata — never key values, typed text, or clipboard contents.
- **Not a security boundary:** use the score to trigger friction (challenge, review, rate-limit), not as a sole block/allow decision. Pair with server-side checks.
- **False positives:** switch devices, screen readers/assistive input, some trackpads, and very short windows can look agent-like. Saturation ramps and a `0.75`–`0.8` threshold mitigate this; please report false positives with a `getDetails()` dump (see [CONTRIBUTOR.md](CONTRIBUTOR.md)).
- **Arms race:** humanized agents (bézier/curved paths, randomized click points, recorded-trajectory replay) erode the trajectory/teleport signals first. The structural tells — no purposeless movement, keyless fills, metronome cadence, instant reactions — are harder to fake.

## Contributing

Parameters, scoring internals, threat model (Skydive, Freedive, and other browser-use agents), dev setup, and PR guidelines: **[CONTRIBUTOR.md](CONTRIBUTOR.md)**.

## License

MIT — see [LICENSE](LICENSE).
