import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBotDetector, SCORE_EVENT, BREACH_EVENT } from '../src/index.js';

class FakeTarget {
  constructor() {
    this.listeners = new Map();
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) {
    this.listeners.get(type)?.delete(fn);
  }
  dispatchEvent(event) {
    for (const fn of [...(this.listeners.get(event.type) ?? [])]) fn(event);
    return true;
  }
}

function fakeEvent(type, props = {}) {
  return { type, bubbles: true, ...props };
}

function botTarget(rect) {
  return {
    getBoundingClientRect: () => rect,
  };
}

function setup(opts = {}) {
  let nowMs = 0;
  const target = new FakeTarget();
  const scores = [];
  const breaches = [];
  const domScores = [];
  const domBreaches = [];
  target.addEventListener(SCORE_EVENT, (e) => domScores.push(e.detail));
  target.addEventListener(BREACH_EVENT, (e) => domBreaches.push(e.detail));
  const detector = createBotDetector({
    target,
    now: () => nowMs,
    intervalMs: 0, // manual flush in tests
    threshold: 0.75,
    onScore: (score, details) => scores.push({ score, details }),
    onBreach: (score, details) => breaches.push({ score, details }),
    ...opts,
  });
  const advance = (ms) => {
    nowMs += ms;
  };
  const fire = (type, props) => target.dispatchEvent(fakeEvent(type, props));
  return { detector, target, scores, breaches, domScores, domBreaches, advance, fire };
}

test('empty window emits score 0', () => {
  const { detector, scores, domScores } = setup();
  const details = detector.flush();
  assert.equal(details.score, 0);
  assert.equal(details.eventCount, 0);
  assert.equal(scores.length, 1);
  assert.equal(scores[0].score, 0);
  assert.equal(domScores.length, 1);
  assert.equal(domScores[0].score, 0);
  detector.stop();
});

test('agent-like session crosses threshold and breaches once per window', () => {
  const { detector, breaches, domBreaches, advance, fire } = setup();
  const rect = { left: 400, top: 100, width: 200, height: 80 }; // center = (500,140)

  for (let round = 0; round < 4; round++) {
    // straight-line travel in 16ms steps (efficiency 1.0)
    for (let i = 0; i <= 4; i++) {
      fire('pointermove', { clientX: 100 + i * 100, clientY: 140 });
      advance(16);
    }
    // click dead-center on the target, held exactly 8ms, every round
    fire('pointerdown', { clientX: 500, clientY: 140, target: botTarget(rect) });
    advance(8);
    fire('pointerup', { clientX: 500, clientY: 140 });
    advance(16);
    // teleport: press at a far corner with no preceding pointer stream at all
    fire('pointerdown', { clientX: 900, clientY: 600, target: botTarget(rect) });
    advance(8);
    fire('pointerup', { clientX: 900, clientY: 600 });
    advance(16);
  }

  // metronome typing: exactly 50ms between every key
  for (let i = 0; i < 12; i++) {
    fire('keydown', { key: 'a' });
    advance(50);
  }
  // paste with no Ctrl+V and no context menu
  fire('paste', {});
  fire('paste', {});
  // metronome scrolling: identical delta, identical interval
  for (let i = 0; i < 8; i++) {
    fire('wheel', { deltaY: 500 });
    advance(100);
  }

  const details = detector.getDetails();
  assert.ok(details.score >= 0.75, `expected >=0.75, got ${details.score} signals=${JSON.stringify(details.signals)}`);
  assert.ok(details.signals.teleportClicks.score >= 0.5, `teleport clicks: ${JSON.stringify(details.signals.teleportClicks)}`);
  assert.equal(breaches.length, 1, 'onBreach must fire exactly once per window');
  assert.equal(domBreaches.length, 1, 'breach DOM event must fire exactly once per window');

  const flushed = detector.flush();
  assert.ok(flushed.score >= 0.75);
  // window reset: next flush with no events is 0, and a new window may breach again
  assert.equal(detector.flush().score, 0);
  detector.stop();
});

test('human-like session stays below threshold', () => {
  const { detector, breaches, advance, fire } = setup();
  const rect = { left: 400, top: 100, width: 200, height: 80 };

  const clicks = [
    { x: 470, y: 128 },
    { x: 512, y: 152 },
    { x: 438, y: 118 },
    { x: 545, y: 133 },
  ];
  const holds = [110, 145, 95, 170];
  const gaps = [180, 260, 140, 320];

  clicks.forEach((c, idx) => {
    // wandering curved approach: many small moves, varied timing
    let x = 120 + idx * 60;
    let y = 300 - idx * 40;
    for (let i = 0; i < 9; i++) {
      const f = (i + 1) / 10;
      fire('pointermove', {
        clientX: Math.round(x + (c.x - x) * f + Math.sin(i * 1.7 + idx) * 14),
        clientY: Math.round(y + (c.y - y) * f + Math.cos(i * 1.3 + idx) * 10),
      });
      advance(24 + ((i * 37 + idx * 11) % 41));
    }
    fire('pointermove', { clientX: c.x, clientY: c.y });
    advance(gaps[idx]); // dwell before clicking
    fire('pointerdown', { clientX: c.x, clientY: c.y, target: botTarget(rect) });
    advance(holds[idx]);
    fire('pointerup', { clientX: c.x, clientY: c.y });
    advance(200);
  });

  // irregular typing with pauses
  const intervals = [110, 210, 75, 340, 95, 180, 260, 85, 150, 420, 105, 175];
  fire('keydown', { key: 'h' });
  for (let i = 0; i < intervals.length; i++) {
    advance(intervals[i]);
    fire('keydown', { key: 'x' });
  }

  // legitimate paste via Ctrl+V must not count as fill-without-keys
  fire('keydown', { key: 'v', ctrlKey: true });
  advance(30);
  fire('paste', {});

  // irregular scrolling
  const deltas = [120, 340, 90, 520, 210, 150, 430, 80];
  const gapsMs = [300, 140, 620, 210, 480, 170, 390];
  fire('wheel', { deltaY: deltas[0] });
  gapsMs.forEach((g, i) => {
    advance(g);
    fire('wheel', { deltaY: deltas[i + 1] });
  });

  const details = detector.getDetails();
  assert.ok(details.score < 0.75, `expected <0.75, got ${details.score} signals=${JSON.stringify(details.signals)}`);
  assert.equal(breaches.length, 0);
  detector.stop();
});

test('paste after Ctrl+V or context menu is not suspicious; bare paste is', () => {
  const { detector, advance, fire } = setup();

  fire('keydown', { key: 'v', ctrlKey: true });
  advance(40);
  fire('paste', {});
  advance(40);
  fire('contextmenu', {});
  advance(40);
  fire('paste', {});
  assert.equal(detector.getDetails().signals.fillWithoutKeys.samples, 0);

  advance(1100); // past the Ctrl+V / context-menu grace window
  fire('paste', {});
  assert.equal(detector.getDetails().signals.fillWithoutKeys.samples, 1);
  detector.stop();
});

test('bulk insertText with no recent keydown counts as fill-without-keys', () => {
  const { detector, advance, fire } = setup();
  fire('input', { inputType: 'insertText', data: '4111111111111111' });
  assert.equal(detector.getDetails().signals.fillWithoutKeys.samples, 1);

  // normal per-character typing: keydown just before each insert
  advance(120);
  fire('keydown', { key: 'a' });
  advance(10);
  fire('input', { inputType: 'insertText', data: 'a' });
  assert.equal(detector.getDetails().signals.fillWithoutKeys.samples, 1);
  detector.stop();
});

test('click without pointerdown (element.click()) counts as synthetic; real clicks do not', () => {
  const { detector, advance, fire } = setup();
  const rect = { left: 400, top: 100, width: 200, height: 80 };
  // real click: pointerdown stream present -> not synthetic
  fire('pointermove', { clientX: 500, clientY: 140 });
  fire('pointerdown', { clientX: 500, clientY: 140, target: botTarget(rect) });
  advance(100);
  fire('pointerup', { clientX: 500, clientY: 140 });
  fire('click', { clientX: 500, clientY: 140, target: botTarget(rect) });
  assert.equal(detector.getDetails().signals.syntheticClicks.samples, 0);
  // JS click: no pointer stream at all -> synthetic, and center-sampled
  advance(400);
  fire('click', { clientX: 500, clientY: 140, target: botTarget(rect) });
  const sig = detector.getDetails().signals;
  assert.equal(sig.syntheticClicks.samples, 1);
  assert.equal(sig.centerClicks.samples, 2); // pointerdown sample + click fallback sample
  assert.equal(sig.centerClicks.score, 1);
  detector.stop();
});

test('JS-dispatched input (no inputType/data) with no recent key counts as fill-without-keys', () => {
  const { detector, advance, fire } = setup();
  fire('input', {}); // new Event('input')-style: no inputType, no data
  assert.equal(detector.getDetails().signals.fillWithoutKeys.samples, 1);
  // same event right after a real keystroke is just framework echo of typing
  advance(120);
  fire('keydown', { key: 'a' });
  advance(10);
  fire('input', {});
  assert.equal(detector.getDetails().signals.fillWithoutKeys.samples, 1);
  detector.stop();
});

test('typing rhythm scores the most-regular burst, ignoring >1s pauses between fields', () => {
  const { detector, advance, fire } = setup();
  // metronome burst 1 (field 1), long action pause, irregular burst 2 (field 2)
  for (let i = 0; i < 12; i++) { fire('keydown', { key: 'a' }); advance(50); }
  advance(1600);
  for (const gap of [90, 240, 120, 400, 80, 200, 150, 320, 110, 260]) {
    fire('keydown', { key: 'b' });
    advance(gap);
  }
  const sig = detector.getDetails().signals.typingRhythm;
  assert.equal(sig.score, 1);
  assert.ok(sig.samples >= 9);
  detector.stop();
});

test('threshold is configurable and getScore matches flush score', () => {
  const scores = [];
  const { detector, advance, fire } = setup({ threshold: 0.2, onScore: (s) => scores.push(s) });
  assert.equal(detector.getScore(), 0);
  fire('paste', {}); // fill signal alone, half-saturated
  advance(10);
  fire('paste', {}); // fully saturated fill signal
  assert.ok(detector.getScore() > 0.05);
  const flushed = detector.flush();
  assert.equal(flushed.score, scores[0]);
  detector.stop();
});
