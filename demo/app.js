// Shared demo bootstrap: builds the score panel (if the page didn't provide
// one), starts anti-browser-use, and persists breaches to sessionStorage so
// they survive multi-page navigations — the way a real app would report them.
import { createBotDetector } from '../src/index.js';

const params = new URLSearchParams(location.search);
const threshold = Number(params.get('threshold') ?? 0.75);
const intervalMs = Number(params.get('intervalMs') ?? 5000);

let panel = document.getElementById('panel');
if (!panel) {
  panel = document.createElement('aside');
  panel.id = 'panel';
  document.body.appendChild(panel);
}
panel.innerHTML = `
  <div>Bot confidence</div>
  <div id="score-value">0.000</div>
  <div id="bar-wrap"><div id="bar"></div></div>
  <div id="meta"></div>
  <div id="breach">⚠ THRESHOLD BREACHED — likely automated agent</div>
  <table><thead><tr><th>Signal</th><th>Score</th><th>Samples</th></tr></thead><tbody id="signals"></tbody></table>
  <div id="log"></div>`;

const scoreEl = panel.querySelector('#score-value');
const barEl = panel.querySelector('#bar');
const metaEl = panel.querySelector('#meta');
const breachEl = panel.querySelector('#breach');
const signalsEl = panel.querySelector('#signals');
const logEl = panel.querySelector('#log');

window.__breaches = [];

function render(details) {
  // Banner reflects the *current* window; the log below keeps breach history.
  breachEl.style.display = details.score >= threshold ? 'block' : 'none';
  scoreEl.textContent = details.score.toFixed(3);
  barEl.style.width = `${Math.round(details.score * 100)}%`;
  // Session peak survives page navigations (-score windows themselves reset).
  let peak = Number(sessionStorage.getItem('abu-peak') ?? 0);
  if (details.score > peak) {
    peak = details.score;
    sessionStorage.setItem('abu-peak', String(peak));
  }
  metaEl.textContent = `events=${details.eventCount} threshold=${threshold} interval=${intervalMs}ms page=${location.pathname.split('/').pop()} sessionPeak=${peak.toFixed(3)}`;
  signalsEl.innerHTML = Object.entries(details.signals)
    .map(([name, s]) => `<tr><td>${name}</td><td>${s.score.toFixed(2)}</td><td>${s.samples}</td></tr>`)
    .join('');
}

function persistBreach(details) {
  try {
    const key = 'abu-breaches';
    const all = JSON.parse(sessionStorage.getItem(key) ?? '[]');
    all.push({ at: new Date().toISOString(), page: location.pathname, score: details.score, signals: details.signals });
    sessionStorage.setItem(key, JSON.stringify(all));
  } catch { /* private mode etc. — window.__breaches still works per-page */ }
}

const detector = createBotDetector({
  threshold,
  intervalMs,
  onScore: (score, details) => render(details),
  onBreach: (score, details) => {
    window.__breaches.push(details);
    persistBreach(details);
    breachEl.style.display = 'block';
    const line = document.createElement('div');
    line.textContent = `${new Date().toLocaleTimeString()} breach score=${score.toFixed(3)}`;
    logEl.prepend(line);
  },
});
window.__antiBrowserUse = detector;
render(detector.getDetails());
