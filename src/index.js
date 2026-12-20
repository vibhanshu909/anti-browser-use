// anti-browser-use
// Scores, per emission window, how likely pointer/keyboard/scroll activity
// was produced by an automated agent rather than a human hand.
// Score semantics: 0 = no evidence of automation in this window,
//                  1 = strongest possible evidence (every signal maxed).

export const SCORE_EVENT = 'agent-behavior:score';
export const BREACH_EVENT = 'agent-behavior:breach';

// Evidence weights for a saturating sum: score = 1 - exp(-sum(weight*signal*saturation)).
// A single strong signal yields moderate confidence; co-occurring signals compound toward 1.
const WEIGHTS = {
  environment: 2.2, // navigator.webdriver / HeadlessChrome -> deterministic
  teleportClicks: 1.5, // clicks with ~no preceding pointer stream (CDP/Playwright signature)
  syntheticClicks: 1.3, // click events with no preceding pointerdown (element.click() / dispatchEvent)
  trajectory: 0.45, // straight-line movement efficiency (weak alone, humans move straight too)
  clickDuration: 1.1, // near-zero-variance, near-zero-duration clicks
  clickDwell: 0.35, // movement-start -> click in <80ms, repeatedly
  centerClicks: 0.5, // clicks landing on the exact center of the target rect
  typingRhythm: 0.9, // metronome inter-key intervals
  fillWithoutKeys: 1.2, // paste / bulk insert with no Ctrl+V, menu, or keystrokes
  scrollRhythm: 0.6, // metronome wheel deltas/intervals
};

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const std = (xs) => {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length);
};
const cv = (xs) => {
  const m = mean(xs);
  return m > 0 ? std(xs) / m : 0;
};
const frac = (n, d) => (d > 0 ? n / d : 0);
const clamp01 = (x) => Math.min(1, Math.max(0, x));

function freshState() {
  return {
    // pointer movement
    lastTeleportT: null, // last >250px jump in <50ms (mouse.move(target) signature)
    lastMove: null, // {x,y,t}
    moveTimes: [], // recent pointermove timestamps (<1s kept)
    path: null, // {startX,startY,firstT,pathLen,points,lastX,lastY}
    efficiencies: [], // completed movement efficiencies (1 = perfectly straight)
    // clicks
    totalClicks: 0,
    suspiciousClicks: 0,
    clickDurations: [],
    dwellValues: [],
    centerClicks: 0,
    centerTotal: 0,
    downT: null,
    lastPointerDownT: null,
    syntheticClicks: 0,
    // keyboard / fill
    lastPrintableKeyT: null,
    keyTimes: [],
    lastPasteComboT: null,
    lastContextMenuT: null,
    suspiciousFills: 0,
    // wheel scrolling
    lastWheelT: null,
    wheelDeltas: [],
    wheelIntervals: [],
    eventCount: 0,
    breached: false,
  };
}

/**
 * Create a detector.
 * @param {object} [options]
 * @param {number} [options.threshold=0.75] breach at or above this score
 * @param {number} [options.intervalMs=5000] emission period; score resets each window
 * @param {(score:number, details:object)=>void} [options.onScore] called every emission (incl. 0)
 * @param {(score:number, details:object)=>void} [options.onBreach] called once per window when threshold first crossed
 * @param {object} [options.target=globalThis] EventTarget to listen on (window/document/element)
 * @param {()=>number} [options.now] clock injection (tests)
 * @param {boolean} [options.autoStart=true]
 */
export function createBotDetector(options = {}) {
  const {
    threshold = 0.75,
    intervalMs = 5000,
    onScore = null,
    onBreach = null,
    target = globalThis,
    now = () => (globalThis.performance?.now ? globalThis.performance.now() : Date.now()),
    autoStart = true,
  } = options;

  if (!target || typeof target.addEventListener !== 'function') {
    throw new TypeError('anti-browser-use: options.target must be an EventTarget');
  }

  let s = freshState();
  let timer = null;
  let running = false;

  const t = () => now();

  function environmentScore() {
    const nav = globalThis.navigator;
    if (!nav) return 0;
    if (nav.webdriver === true) return 1;
    if (/HeadlessChrome/.test(nav.userAgent || '')) return 0.8;
    return 0;
  }

  function finalizePath() {
    const p = s.path;
    if (p && p.points >= 4 && p.pathLen > 30) {
      const disp = Math.hypot(p.lastX - p.startX, p.lastY - p.startY);
      s.efficiencies.push(disp / p.pathLen);
    }
    s.path = null;
  }

  function currentEfficiencySamples() {
    const samples = [...s.efficiencies];
    const p = s.path;
    if (p && p.points >= 4 && p.pathLen > 30) {
      const disp = Math.hypot(p.lastX - p.startX, p.lastY - p.startY);
      samples.push(disp / p.pathLen);
    }
    return samples;
  }

  function computeSignals() {
    const signals = {};

    const env = environmentScore();
    signals.environment = { score: env, weight: WEIGHTS.environment, samples: env ? 1 : 0 };

    const teleFrac = frac(s.suspiciousClicks, s.totalClicks);
    signals.teleportClicks = {
      score: teleFrac,
      weight: WEIGHTS.teleportClicks,
      samples: s.totalClicks,
      saturation: Math.min(1, s.totalClicks / 3),
    };

    signals.syntheticClicks = {
      score: s.syntheticClicks > 0 ? 1 : 0,
      weight: WEIGHTS.syntheticClicks,
      samples: s.syntheticClicks,
      saturation: Math.min(1, s.syntheticClicks / 2),
    };

    const effs = currentEfficiencySamples();
    const avgEff = mean(effs);
    signals.trajectory = {
      score: effs.length ? clamp01((avgEff - 0.88) / 0.12) : 0,
      weight: WEIGHTS.trajectory,
      samples: effs.length,
      saturation: Math.min(1, effs.length / 3),
    };

    const durs = s.clickDurations;
    let durScore = 0;
    if (durs.length >= 4) {
      const m = mean(durs);
      const c = cv(durs);
      durScore = clamp01((m < 30 ? 0.6 : 0) + (c < 0.2 ? 0.6 : c < 0.35 ? 0.3 : 0) - (m >= 80 ? 0.3 : 0));
    }
    signals.clickDuration = {
      score: durScore,
      weight: WEIGHTS.clickDuration,
      samples: durs.length,
      saturation: Math.min(1, durs.length / 4),
    };

    const shortDwell = s.dwellValues.filter((d) => d < 80).length;
    signals.clickDwell = {
      score: frac(shortDwell, s.dwellValues.length),
      weight: WEIGHTS.clickDwell,
      samples: s.dwellValues.length,
      saturation: Math.min(1, s.dwellValues.length / 3),
    };

    signals.centerClicks = {
      score: frac(s.centerClicks, s.centerTotal),
      weight: WEIGHTS.centerClicks,
      samples: s.centerTotal,
      saturation: Math.min(1, s.centerTotal / 4),
    };

    // Burst-aware: agents type field-by-field with action pauses between
    // fields. Pooling those >1s pauses into the CV would mask a metronome
    // burst — so score the most-regular burst (min CV) of >=9 intervals.
    let typeScore = 0;
    let bestBurst = 0;
    {
      const bursts = [];
      let cur = [];
      for (let i = 0; i < s.keyTimes.length; i++) {
        if (i > 0 && s.keyTimes[i] - s.keyTimes[i - 1] > 1000) {
          bursts.push(cur);
          cur = [];
        }
        cur.push(s.keyTimes[i]);
      }
      if (cur.length) bursts.push(cur);
      let bestCv = Infinity;
      for (const b of bursts) {
        const iv = b.slice(1).map((t, i) => t - b[i]).filter((g) => g > 0);
        if (iv.length < 9) continue;
        const c = cv(iv);
        if (c < bestCv) {
          bestCv = c;
          bestBurst = iv.length;
          const m = mean(iv);
          typeScore = c < 0.12 ? 1 : c < 0.2 ? 0.6 : c < 0.3 ? 0.3 : 0;
          if (m < 12) typeScore = Math.max(typeScore, 0.8); // sustained <12ms/key is not fingers
        }
      }
    }
    signals.typingRhythm = {
      score: typeScore,
      weight: WEIGHTS.typingRhythm,
      samples: bestBurst,
      saturation: Math.min(1, bestBurst / 12),
    };

    signals.fillWithoutKeys = {
      score: s.suspiciousFills > 0 ? 1 : 0,
      weight: WEIGHTS.fillWithoutKeys,
      samples: s.suspiciousFills,
      saturation: Math.min(1, s.suspiciousFills / 2),
    };

    let scrollScore = 0;
    if (s.wheelDeltas.length >= 6) {
      const cDelta = cv(s.wheelDeltas);
      const cInt = cv(s.wheelIntervals);
      scrollScore = clamp01(
        (cDelta < 0.2 ? 0.6 : cDelta < 0.4 ? 0.3 : 0) + (cInt < 0.2 ? 0.6 : cInt < 0.4 ? 0.3 : 0),
      );
    }
    signals.scrollRhythm = {
      score: scrollScore,
      weight: WEIGHTS.scrollRhythm,
      samples: s.wheelDeltas.length,
      saturation: Math.min(1, s.wheelDeltas.length / 6),
    };

    return signals;
  }

  function computeScore() {
    const signals = computeSignals();
    let evidence = 0;
    for (const sig of Object.values(signals)) {
      evidence += sig.weight * sig.score * (sig.saturation ?? 1);
    }
    return { score: clamp01(1 - Math.exp(-evidence)), signals };
  }

  function makeDetails(score, signals) {
    return {
      score,
      threshold,
      breached: score >= threshold,
      eventCount: s.eventCount,
      signals,
      at: Date.now(),
    };
  }

  function dispatchDom(name, details) {
    if (typeof target.dispatchEvent !== 'function' || typeof globalThis.CustomEvent !== 'function') return;
    try {
      target.dispatchEvent(new globalThis.CustomEvent(name, { detail: details, bubbles: true }));
    } catch {
      /* non-window targets in odd environments: callbacks still fire */
    }
  }

  function maybeBreach() {
    if (s.breached) return;
    const { score, signals } = computeScore();
    if (score >= threshold) {
      s.breached = true;
      const details = makeDetails(score, signals);
      onBreach?.(score, details);
      dispatchDom(BREACH_EVENT, details);
    }
  }

  const handlers = {
    pointermove(e) {
      const x = e.clientX ?? e.pageX ?? 0;
      const y = e.clientY ?? e.pageY ?? 0;
      const time = t();
      s.eventCount++;
      s.moveTimes.push(time);
      s.moveTimes = s.moveTimes.filter((mt) => time - mt < 1000);

      if (!s.path) {
        s.path = { startX: x, startY: y, firstT: time, pathLen: 0, points: 1, lastX: x, lastY: y };
      } else if (s.lastMove && time - s.lastMove.t > 800) {
        finalizePath();
        s.path = { startX: x, startY: y, firstT: time, pathLen: 0, points: 1, lastX: x, lastY: y };
      } else if (s.lastMove) {
        const dt = time - s.lastMove.t;
        const dist = Math.hypot(x - s.lastMove.x, y - s.lastMove.y);
        if (dist > 250 && dt < 50) {
          // teleport: break the path, start fresh; remembered for click-time checks
          s.lastTeleportT = time;
          finalizePath();
          s.path = { startX: x, startY: y, firstT: time, pathLen: 0, points: 1, lastX: x, lastY: y };
        } else {
          s.path.pathLen += dist;
          s.path.points++;
          s.path.lastX = x;
          s.path.lastY = y;
        }
      }
      s.lastMove = { x, y, t: time };
      maybeBreach();
    },

    pointerdown(e) {
      const x = e.clientX ?? e.pageX ?? 0;
      const y = e.clientY ?? e.pageY ?? 0;
      const time = t();
      s.eventCount++;
      s.totalClicks++;

      const dwell = s.path ? time - s.path.firstT : 0;
      s.dwellValues.push(dwell);

      s.moveTimes = s.moveTimes.filter((mt) => time - mt < 1000);
      const jumpDist = s.lastMove ? Math.hypot(x - s.lastMove.x, y - s.lastMove.y) : Infinity;
      const jumpDt = s.lastMove ? time - s.lastMove.t : Infinity;
      const afterTeleport =
        s.lastTeleportT != null && time - s.lastTeleportT < 300;
      if (s.moveTimes.length < 3 || (jumpDist > 250 && jumpDt < 80) || afterTeleport) {
        s.suspiciousClicks++;
      }

      try {
        const rect = e.target?.getBoundingClientRect?.();
        if (rect && rect.width > 0 && rect.height > 0) {
          s.centerTotal++;
          const rx = (x - rect.left) / rect.width;
          const ry = (y - rect.top) / rect.height;
          if (Math.abs(rx - 0.5) < 0.08 && Math.abs(ry - 0.5) < 0.08) s.centerClicks++;
        }
      } catch {
        /* target without geometry (e.g. window) */
      }

      s.downT = time;
      s.lastPointerDownT = time;
      finalizePath();
      maybeBreach();
    },

    pointerup() {
      const time = t();
      s.eventCount++;
      if (s.downT != null) {
        s.clickDurations.push(time - s.downT);
        s.downT = null;
      }
      maybeBreach();
    },

    // element.click() and dispatchEvent(new Event('click')) produce a click
    // with NO preceding pointerdown — a signature real input never has.
    // When pointerdown is missing we also sample the click target's center
    // here, since pointerdown-based center detection can't see these clicks.
    click(e) {
      const time = t();
      s.eventCount++;
      const hasPointer = s.lastPointerDownT != null && time - s.lastPointerDownT < 250;
      if (!hasPointer) {
        s.syntheticClicks++;
        try {
          const rect = e.target?.getBoundingClientRect?.();
          const x = e.clientX ?? e.pageX;
          const y = e.clientY ?? e.pageY;
          if (rect && rect.width > 0 && rect.height > 0 && typeof x === 'number' && typeof y === 'number') {
            s.centerTotal++;
            const rx = (x - rect.left) / rect.width;
            const ry = (y - rect.top) / rect.height;
            if (Math.abs(rx - 0.5) < 0.08 && Math.abs(ry - 0.5) < 0.08) s.centerClicks++;
          }
        } catch {
          /* target without geometry */
        }
      }
      maybeBreach();
    },

    keydown(e) {
      const time = t();
      s.eventCount++;
      const key = e.key || '';
      if ((e.ctrlKey || e.metaKey) && key.toLowerCase() === 'v') {
        s.lastPasteComboT = time;
        return;
      }
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      if (key.length !== 1) return;
      s.keyTimes.push(time);
      s.lastPrintableKeyT = time;
      maybeBreach();
    },

    contextmenu() {
      s.lastContextMenuT = t();
      s.eventCount++;
    },

    paste() {
      const time = t();
      s.eventCount++;
      const viaKeys = s.lastPasteComboT != null && time - s.lastPasteComboT < 1000;
      const viaMenu = s.lastContextMenuT != null && time - s.lastContextMenuT < 1000;
      if (!viaKeys && !viaMenu) s.suspiciousFills++;
      maybeBreach();
    },

    input(e) {
      const time = t();
      s.eventCount++;
      const data = e.data;
      // Bulk insertText with no recent keystroke...
      const bulkInsert =
        typeof e.inputType === 'string' &&
        e.inputType.startsWith('insert') &&
        typeof data === 'string' &&
        data.length > 2;
      // ...or a JS-dispatched input event (new Event('input') / native-setter
      // fills have no inputType and no data) with no recent keystroke.
      const jsDispatched = e.inputType == null;
      const recentKey = s.lastPrintableKeyT != null && time - s.lastPrintableKeyT <= 300;
      if ((bulkInsert || jsDispatched) && !recentKey) s.suspiciousFills++;
      maybeBreach();
    },

    wheel(e) {
      const time = t();
      s.eventCount++;
      const d = Math.abs(e.deltaY || 0);
      if (d > 0) {
        if (s.lastWheelT != null) s.wheelIntervals.push(time - s.lastWheelT);
        s.wheelDeltas.push(d);
        s.lastWheelT = time;
      }
      maybeBreach();
    },
  };

  const LISTENERS = {
    pointermove: { passive: true },
    pointerdown: { passive: true },
    pointerup: { passive: true },
    click: {},
    keydown: {},
    contextmenu: {},
    paste: {},
    input: {},
    wheel: { passive: true },
  };

  function start() {
    if (running) return api;
    running = true;
    for (const [type, opts] of Object.entries(LISTENERS)) {
      target.addEventListener(type, handlers[type], opts);
    }
    if (intervalMs > 0) {
      timer = setInterval(() => flushRef(), intervalMs);
      timer.unref?.();
    }
    return api;
  }

  function stop() {
    if (!running) return api;
    running = false;
    for (const type of Object.keys(LISTENERS)) {
      target.removeEventListener(type, handlers[type]);
    }
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    return api;
  }

  function reset() {
    // Window counters reset, but physical-stream provenance carries over:
    // a pointerdown just before the tick still explains its click just after,
    // and moves just before the tick still precede the next click.
    const prev = s;
    s = freshState();
    s.lastPointerDownT = prev.lastPointerDownT;
    s.lastPasteComboT = prev.lastPasteComboT;
    s.lastContextMenuT = prev.lastContextMenuT;
    s.lastPrintableKeyT = prev.lastPrintableKeyT;
    s.lastMove = prev.lastMove;
    s.moveTimes = prev.moveTimes;
    s.lastTeleportT = prev.lastTeleportT;
    return api;
  }

  /** Emit the current window's score now (same path as the interval tick), then reset the window. */
  function flush() {
    const { score, signals } = computeScore();
    const details = makeDetails(score, signals);
    if (score >= threshold && !s.breached) {
      s.breached = true;
      onBreach?.(score, details);
      dispatchDom(BREACH_EVENT, details);
    }
    onScore?.(score, details);
    dispatchDom(SCORE_EVENT, details);
    reset();
    return details;
  }
  const flushRef = flush;

  const api = {
    start,
    stop,
    destroy: stop,
    reset,
    flush,
    emitNow: flush,
    /** Live score for the current (not yet emitted) window. */
    getScore() {
      return computeScore().score;
    },
    getDetails() {
      const { score, signals } = computeScore();
      return makeDetails(score, signals);
    },
    get isRunning() {
      return running;
    },
  };

  if (autoStart) start();
  return api;
}

export default createBotDetector;
