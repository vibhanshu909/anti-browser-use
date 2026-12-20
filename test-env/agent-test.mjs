// Live agent test: drives demo/index.html with Playwright in two modes —
// a textbook CDP agent (teleporting cursor, dead-center clicks at 0ms hold,
// insertText fill, metronome typing/scrolling) and a human-like control
// (curved paths, overshoot offsets, varied timing).
// Pass = agent breaches the 0.75 threshold, human-like control does not.
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const evidenceDir = join(here, 'evidence');
const PORT = 41739;
const BASE = `http://127.0.0.1:${PORT}/demo/?threshold=0.75&intervalMs=5000`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Small deterministic PRNG so the human-like run is reproducible.
function mulberry(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function launch() {
  const attempts = [
    ['chrome (headful)', { channel: 'chrome', headless: false, ignoreDefaultArgs: ['--enable-automation'] }],
    ['chrome (headless)', { channel: 'chrome', headless: true, ignoreDefaultArgs: ['--enable-automation'] }],
    ['bundled chromium (headless)', { headless: true, ignoreDefaultArgs: ['--enable-automation'] }],
  ];
  for (const [label, opts] of attempts) {
    try {
      const browser = await chromium.launch(opts);
      console.log(`browser: ${label}`);
      return browser;
    } catch (e) {
      console.log(`browser ${label} unavailable (${e.message.split('\n')[0]})`);
    }
  }
  throw new Error('no usable browser: install Google Chrome or run `npx playwright-core install chromium`');
}

async function waitForServer() {
  for (let i = 0; i < 50; i++) {
    try {
      const res = await fetch(BASE);
      if (res.ok) return;
    } catch { /* not up yet */ }
    await sleep(100);
  }
  throw new Error('demo server did not start');
}

async function centerOf(page, selector) {
  const loc = typeof selector === 'string' ? page.locator(selector) : selector;
  const box = await loc.boundingBox();
  if (!box) throw new Error(`no bounding box for ${selector}`);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2, box };
}

async function agentLike(page) {
  // Straight-line travel (10 steps) + dead-center click with ~0ms hold, twice.
  for (const sel of ['#login-btn', '#save-btn', '#login-btn']) {
    const c = await centerOf(page, sel);
    await page.mouse.move(c.x, c.y, { steps: 10 });
    await page.mouse.down();
    await page.mouse.up();
  }
  // Teleport straight into the field and bulk-fill via insertText (no keystrokes).
  const user = await centerOf(page, '#username');
  await page.mouse.move(user.x, user.y);
  await page.mouse.down(); await page.mouse.up();
  await page.keyboard.insertText('agent@example.com');
  // Metronome typing at a fixed 50ms delay.
  const pass = await centerOf(page, '#password');
  await page.mouse.move(pass.x, pass.y);
  await page.mouse.down(); await page.mouse.up();
  await page.keyboard.type('password12345', { delay: 50 });
  // Checkbox: teleport to exact center.
  const remember = await centerOf(page, '#remember');
  await page.mouse.move(remember.x, remember.y);
  await page.mouse.down(); await page.mouse.up();
  // Park on the scroller center, then identical wheel deltas at identical intervals.
  const scroller = await centerOf(page, '#scroller');
  await page.mouse.move(scroller.x, scroller.y);
  for (let i = 0; i < 8; i++) {
    await page.mouse.wheel(0, 500);
    await sleep(90);
  }
}

async function humanLike(page) {
  const rand = mulberry(42);
  let pos = { x: 80, y: 80 };
  const curvedMoveTo = async (to) => {
    const ctrl = {
      x: (pos.x + to.x) / 2 + (rand() - 0.5) * 140,
      y: (pos.y + to.y) / 2 + (rand() - 0.5) * 140,
    };
    const steps = 14;
    for (let i = 1; i <= steps; i++) {
      const f = i / steps;
      const x = (1 - f) ** 2 * pos.x + 2 * (1 - f) * f * ctrl.x + f ** 2 * to.x;
      const y = (1 - f) ** 2 * pos.y + 2 * (1 - f) * f * ctrl.y + f ** 2 * to.y;
      await page.mouse.move(x, y);
      await sleep(18 + rand() * 30);
    }
    pos = to;
  };
  const clickNear = async (sel) => {
    const { box } = await centerOf(page, sel);
    // Aim at varied points inside the element, never dead-center on purpose.
    const to = {
      x: box.x + box.width * (0.25 + rand() * 0.5),
      y: box.y + box.height * (0.25 + rand() * 0.5),
    };
    await curvedMoveTo(to);
    await sleep(120 + rand() * 200);
    await page.mouse.down();
    await sleep(100 + rand() * 90);
    await page.mouse.up();
    await sleep(150 + rand() * 150);
  };

  await clickNear('#username');
  for (const ch of 'human@example.com') {
    await page.keyboard.type(ch);
    await sleep(80 + rand() * 180);
  }
  await clickNear('#password');
  for (const ch of 'correct horse battery') {
    await page.keyboard.type(ch);
    await sleep(70 + rand() * 220);
  }
  await clickNear('#remember');
  await clickNear('#login-btn');
  const scroller = await centerOf(page, '#scroller');
  await curvedMoveTo(scroller);
  for (const d of [140, 420, 90, 260, 510, 170]) {
    await page.mouse.wheel(0, d);
    await sleep(180 + rand() * 350);
  }
}

// --- Multi-page helpers -------------------------------------------------
const MP = (p) => `http://127.0.0.1:${PORT}/demo/${p}?threshold=0.75&intervalMs=5000`;

async function botClick(page, target, { steps } = {}) {
  const c = await centerOf(page, target);
  if (steps) await page.mouse.move(c.x, c.y, { steps });
  else await page.mouse.move(c.x, c.y);
  await page.mouse.down();
  await page.mouse.up();
  return c;
}

function makeHuman(page, seed) {
  const rand = mulberry(seed);
  let pos = { x: 80, y: 80 };
  const curvedMoveTo = async (to) => {
    const ctrl = {
      x: (pos.x + to.x) / 2 + (rand() - 0.5) * 140,
      y: (pos.y + to.y) / 2 + (rand() - 0.5) * 140,
    };
    for (let i = 1; i <= 14; i++) {
      const f = i / 14;
      await page.mouse.move(
        (1 - f) ** 2 * pos.x + 2 * (1 - f) * f * ctrl.x + f ** 2 * to.x,
        (1 - f) ** 2 * pos.y + 2 * (1 - f) * f * ctrl.y + f ** 2 * to.y,
      );
      await sleep(18 + rand() * 30);
    }
    pos = to;
  };
  const clickNear = async (target) => {
    const loc = typeof target === 'string' ? page.locator(target) : target;
    const box = await loc.boundingBox();
    const to = {
      x: box.x + box.width * (0.25 + rand() * 0.5),
      y: box.y + box.height * (0.25 + rand() * 0.5),
    };
    await curvedMoveTo(to);
    await sleep(120 + rand() * 200);
    await page.mouse.down();
    await sleep(100 + rand() * 90);
    await page.mouse.up();
    await sleep(150 + rand() * 150);
  };
  const typeHuman = async (text) => {
    let i = 0;
    for (const ch of text) {
      await page.keyboard.type(ch);
      let pause = 70 + rand() * 190;
      if (ch === ' ') pause += 250 + rand() * 300; // word-boundary planning pause
      if (++i % 6 === 0) pause += 200 + rand() * 300; // occasional hesitation
      await sleep(pause);
    }
  };
  const scrollVaried = async (deltas) => {
    for (const d of deltas) {
      await page.mouse.wheel(0, d);
      await sleep(200 + rand() * 400);
    }
  };
  return { curvedMoveTo, clickNear, typeHuman, scrollVaried, rand };
}

// First feed card whose center is in the viewport and clear of the fixed panel.
async function pickCardIndex(page) {
  const idx = await page.evaluate(() => {
    const panel = document.getElementById('panel')?.getBoundingClientRect();
    const cards = [...document.querySelectorAll('.card')];
    return cards.findIndex((c) => {
      const r = c.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const underPanel =
        panel && cx > panel.left - 5 && cx < panel.right + 5 && cy > panel.top - 5 && cy < panel.bottom + 5;
      return !underPanel && cy > 0 && cy < innerHeight && r.width > 0;
    });
  });
  if (idx < 0) throw new Error('no clickable feed card found');
  return idx;
}

async function sessionBreaches(page) {
  return page.evaluate(() => JSON.parse(sessionStorage.getItem('abu-breaches') ?? '[]'));
}

async function agentMultipage(page) {
  await page.goto(MP('shop.html'));
  await page.evaluate(() => sessionStorage.removeItem('abu-breaches'));

  // Amazon-style search: teleport into the box, metronome typing, Enter.
  await botClick(page, '#search');
  await page.keyboard.type('headphones', { delay: 45 });
  await page.keyboard.press('Enter');
  await page.waitForURL(/q=headphones/);
  await page.locator('.product').first().waitFor();

  // Straight-line travel into a product, dead-center click, add-to-cart x2.
  await botClick(page, page.locator('.product a').nth(0), { steps: 12 });
  await page.waitForURL(/detail\.html.*product/);
  await botClick(page, '#add-cart');
  await botClick(page, '#add-cart');
  await page.goBack();
  await page.waitForURL(/shop\.html/);

  // Pinterest-style feed: fixed wheel steps load more cards, click a late card.
  await botClick(page, 'nav a[href*="feed"]');
  await page.waitForURL(/feed\.html/);
  const before = await page.locator('.card').count();
  const feedCenter = await centerOf(page, '#feed');
  await page.mouse.move(feedCenter.x, feedCenter.y);
  for (let i = 0; i < 12; i++) { await page.mouse.wheel(0, 500); await sleep(90); }
  const after = await page.locator('.card').count();
  console.log(`feed infinite scroll: ${before} -> ${after} cards`);
  await botClick(page, page.locator('.card').nth(await pickCardIndex(page)));
  await page.waitForURL(/detail\.html.*pin/);
  await page.goBack();
  await page.keyboard.press('Home'); // back-nav restores deep scroll; return to top nav
  await page.waitForTimeout(300);

  // Meta/Instagram-style social: fixed scroll, double-click like, keyless comment.
  await botClick(page, 'nav a[href*="social"]');
  await page.waitForURL(/social\.html/);
  await botClick(page, '.story[data-user="ben"]');
  await page.waitForTimeout(500);
  const postCenter = await centerOf(page, page.locator('.post .photo').first());
  await page.mouse.move(postCenter.x, postCenter.y);
  for (let i = 0; i < 8; i++) { await page.mouse.wheel(0, 500); await sleep(90); }
  const photo = await centerOf(page, page.locator('.post .photo').first());
  await page.mouse.dblclick(photo.x, photo.y);
  await botClick(page, page.locator('.post .comment-input').first());
  await page.keyboard.insertText('Great shot!');
  await botClick(page, page.locator('.post form button').first());
  await page.waitForTimeout(400);
}

async function humanMultipage(page) {
  const h = makeHuman(page, 7);
  await page.goto(MP('shop.html'));
  await page.evaluate(() => sessionStorage.removeItem('abu-breaches'));

  await h.clickNear('#search');
  await h.typeHuman('headphones');
  await page.keyboard.press('Enter');
  await page.waitForURL(/q=headphones/);
  await page.locator('.product').first().waitFor();
  await page.waitForTimeout(900);

  await h.clickNear(page.locator('.product a').nth(0));
  await page.waitForURL(/detail\.html.*product/);
  await page.waitForTimeout(1100);
  await h.clickNear('#add-cart');
  await page.goBack();
  await page.waitForURL(/shop\.html/);

  await h.clickNear('nav a[href*="feed"]');
  await page.waitForURL(/feed\.html/);
  const before = await page.locator('.card').count();
  await h.curvedMoveTo(await centerOf(page, '#feed'));
  await h.scrollVaried([160, 420, 90, 610, 230, 470, 120, 350]);
  const after = await page.locator('.card').count();
  console.log(`feed infinite scroll: ${before} -> ${after} cards`);
  await page.waitForTimeout(700);
  await h.clickNear(page.locator('.card').nth(await pickCardIndex(page)));
  await page.waitForURL(/detail\.html.*pin/);
  await page.goBack();
  await page.keyboard.press('Home');
  await page.waitForTimeout(400);

  await h.clickNear('nav a[href*="social"]');
  await page.waitForURL(/social\.html/);
  await h.clickNear('.story[data-user="ben"]');
  await page.waitForTimeout(600);
  await h.scrollVaried([200, 540, 130, 380, 90, 460]);
  await page.keyboard.press('Home'); // first post is above the fold after scrolling
  await page.waitForTimeout(500);
  await h.clickNear(page.locator('.post .like-btn').first());
  await h.clickNear(page.locator('.post .comment-input').first());
  await h.typeHuman('Great shot!');
  await h.clickNear(page.locator('.post form button').first());
  await page.waitForTimeout(400);
}

async function report(page, label) {
  const data = await page.evaluate(() => ({
    breaches: window.__breaches.length,
    details: window.__antiBrowserUse.getDetails(),
    webdriver: navigator.webdriver,
    ua: navigator.userAgent,
  }));
  console.log(`\n--- ${label} ---`);
  console.log(`breaches=${data.breaches} liveScore=${data.details.score.toFixed(3)} events=${data.details.eventCount} webdriver=${data.webdriver}`);
  console.log(`ua: ${data.ua}`);
  for (const [name, s] of Object.entries(data.details.signals)) {
    console.log(`  ${name.padEnd(18)} score=${s.score.toFixed(2)} weight=${s.weight} samples=${s.samples}`);
  }
  const breachDetails = await page.evaluate(() => window.__breaches[0]?.signals);
  if (breachDetails) {
    console.log('  first-breach signals:', Object.entries(breachDetails).filter(([, s]) => s.score > 0).map(([n, s]) => `${n}=${s.score.toFixed(2)}(n=${s.samples})`).join(' '));
  }
  return data;
}

async function main() {
  await mkdir(evidenceDir, { recursive: true });
  const server = spawn(process.execPath, [join(root, 'demo/server.mjs')], {
    env: { ...process.env, PORT: String(PORT) },
    stdio: 'ignore',
  });
  let browser;
  let exitCode = 0;
  try {
    await waitForServer();
    browser = await launch();

    // Playwright-launched browsers expose navigator.webdriver=true, which the
    // detector flags deterministically. Mask it here so this test isolates
    // *behavioral* detection (teleports, cadence, fills) from the launch flag.
    const maskWebdriver = (page) =>
      page.addInitScript(() => {
        Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false });
      });

    // Scenario 1: textbook agent
    const agentPage = await browser.newPage();
    await maskWebdriver(agentPage);
    await agentPage.goto(BASE);
    await agentLike(agentPage);
    await agentPage.waitForTimeout(600);
    const agent = await report(agentPage, 'agent-like (Playwright CDP)');
    await agentPage.screenshot({ path: join(evidenceDir, 'agent.png') });
    const agentDetected = agent.breaches > 0;
    console.log(agentDetected ? 'AGENT: detected ✓' : 'AGENT: NOT detected ✗');
    if (!agentDetected) exitCode = 1;
    await agentPage.close();

    // Scenario 2: human-like control
    const humanPage = await browser.newPage();
    await maskWebdriver(humanPage);
    await humanPage.goto(BASE);
    await humanLike(humanPage);
    await humanPage.waitForTimeout(300);
    const human = await report(humanPage, 'human-like control');
    await humanPage.screenshot({ path: join(evidenceDir, 'human.png') });
    const humanClean = human.breaches === 0 && human.details.score < 0.75;
    console.log(humanClean ? 'HUMAN: not flagged ✓' : 'HUMAN: flagged ✗ (false positive)');
    if (!humanClean) exitCode = 1;
    await humanPage.close();

    // Scenario 3: multi-page agent journey (shop -> detail -> feed -> social)
    const mpAgent = await browser.newPage();
    await maskWebdriver(mpAgent);
    await agentMultipage(mpAgent);
    const mpAgentBreaches = await sessionBreaches(mpAgent);
    const mpAgentLast = await report(mpAgent, 'agent multi-page (shop/feed/social)');
    console.log(`cross-page breaches=${mpAgentBreaches.length} pages=${[...new Set(mpAgentBreaches.map((b) => b.page))].join(',')}`);
    await mpAgent.screenshot({ path: join(evidenceDir, 'multipage-agent.png') });
    const mpAgentDetected = mpAgentBreaches.length > 0;
    console.log(mpAgentDetected ? 'AGENT MULTI-PAGE: detected ✓' : 'AGENT MULTI-PAGE: NOT detected ✗');
    if (!mpAgentDetected) exitCode = 1;
    await mpAgent.close();

    // Scenario 4: human-like multi-page journey
    const mpHuman = await browser.newPage();
    await maskWebdriver(mpHuman);
    await humanMultipage(mpHuman);
    const mpHumanBreaches = await sessionBreaches(mpHuman);
    await report(mpHuman, 'human multi-page (shop/feed/social)');
    console.log(`cross-page breaches=${mpHumanBreaches.length} pages=${[...new Set(mpHumanBreaches.map((b) => b.page))].join(',')}`);
    for (const b of mpHumanBreaches) {
      console.log(`  breach@${b.page} score=${b.score.toFixed(3)}`, Object.entries(b.signals).filter(([, s]) => s.score > 0).map(([n, s]) => `${n}=${s.score.toFixed(2)}(n=${s.samples})`).join(' '));
    }
    await mpHuman.screenshot({ path: join(evidenceDir, 'multipage-human.png') });
    const mpHumanClean = mpHumanBreaches.length === 0;
    console.log(mpHumanClean ? 'HUMAN MULTI-PAGE: not flagged ✓' : 'HUMAN MULTI-PAGE: flagged ✗ (false positive)');
    if (!mpHumanClean) exitCode = 1;
    await mpHuman.close();
  } finally {
    await browser?.close().catch(() => {});
    server.kill();
  }
  console.log(exitCode === 0 ? '\nRESULT: PASS — agent detected, human not flagged' : '\nRESULT: FAIL — see report above');
  process.exit(exitCode);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
