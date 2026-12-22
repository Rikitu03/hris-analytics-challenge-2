// Node 22, a running synthetic app/API and Chromium remote debugging are required.
// This separate browser runner is documented in docs/goals-frontend.md.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const web = process.env.GOALS_WEB_ORIGIN ?? 'http://127.0.0.1:3000';
const api = process.env.GOALS_API_ORIGIN ?? 'http://127.0.0.1:4000';
const browser = process.env.GOALS_BROWSER_ORIGIN ?? 'http://127.0.0.1:9224';
assert.ok(process.env.GOALS_TEST_PASSWORD, 'Set GOALS_TEST_PASSWORD for the original synthetic accounts.');
let socket;
let sequence = 0;
let passed = 0;
const calls = new Map();
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
function cdp(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { calls.delete(id); reject(new Error(method + ' timed out')); }, 30000);
    calls.set(id, { resolve, reject, timer });
    socket.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const result = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error('Browser expression failed: ' + expression);
  return result.result.value;
}
async function wait(expression) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (await evaluate(expression)) return;
    await delay(100);
  }
  throw new Error('Timed out: ' + expression);
}
async function authenticate(account) {
  const response = await fetch(api + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: account + '@kalinaw.test', password: process.env.GOALS_TEST_PASSWORD }) });
  assert.equal(response.status, 200, 'Synthetic account sign-in failed');
  return (await response.json()).token;
}
async function open(token, route) {
  await cdp('Network.setCookie', { name: 'hris_session', value: token, url: web, httpOnly: true, sameSite: 'Lax' });
  await cdp('Page.navigate', { url: web + route });
  await wait(`location.pathname === '/goals' && document.readyState === 'complete' && !!document.querySelector('section[aria-label] [data-label="Actual"]')`);
  await delay(200);
}
const team = 'section[aria-label="Team goals"]';
const self = 'section[aria-label="My monthly goals"]';
const actuals = selector => `Array.from(document.querySelectorAll(${JSON.stringify(selector + ' [data-label="Actual"]')})).map(node => node.textContent)`;
const stable = selector => `(() => { const section = document.querySelector(${JSON.stringify(selector)}); return { targets: [...section.querySelectorAll('[data-label="Target"]')].map(node => node.textContent), statuses: [...section.querySelectorAll('td[class*=status-cell]')].map(node => node.textContent), contexts: [...section.querySelectorAll('th[scope=row]')].map(node => node.textContent), attendance: section.querySelector('tr[class*=attendance-row]')?.textContent, overview: document.querySelector('[aria-labelledby="goal-summary-heading"]')?.textContent, url: location.href }; })()`;
async function toggle(selector, keyboard = false) {
  const expression = `Array.from(document.querySelectorAll(${JSON.stringify(selector + ' input[role="switch"]')})).find(input => input.closest('label').getClientRects().length > 0)`;
  if (!keyboard) await evaluate(expression + '.click()');
  else {
    await evaluate(expression + '.focus()');
    for (const type of ['keyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', { type, key: ' ', code: 'Space', windowsVirtualKeyCode: 32, ...(type === 'keyDown' ? { text: ' ' } : {}) });
  }
  await delay(100);
}
async function screenshot(selector, filename) {
  if (!process.env.GOALS_SCREENSHOT_DIR) return;
  const folder = path.resolve(process.env.GOALS_SCREENSHOT_DIR);
  await mkdir(folder, { recursive: true });
  const rect = await evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x + scrollX, y: r.y + scrollY, width: r.width, height: r.height }; })()`);
  const result = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { ...rect, scale: 1 } });
  await writeFile(path.join(folder, filename), Buffer.from(result.data, 'base64'));
}
function pass(description) { console.log('PASS ' + description); passed++; }

try {
  const hr = await authenticate('ferdinand.lim');
  const response = await fetch(api + '/goals?month=2026-11', { headers: { Authorization: 'Bearer ' + hr } });
  assert.equal(response.status, 200);
  const data = await response.json();
  const billing = data.teams.find(item => item.goals.some(goal => goal.metric === 'attendance_rate' && goal.attendance?.workedDays === 174 && goal.attendance?.expectedDays === 161));
  assert.ok(billing, 'Expected the original synthetic November Billing Team fixture');
  const tab = await fetch(browser + '/json/new?about:blank', { method: 'PUT' }).then(result => result.json());
  socket = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    const call = calls.get(message.id);
    if (!call) return;
    clearTimeout(call.timer); calls.delete(message.id);
    if (message.error) call.reject(new Error(message.error.message)); else call.resolve(message.result);
  });
  await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Network.enable');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1080, deviceScaleFactor: 1, mobile: false });
  const route = `/goals?month=2026-11&view=team&team=${billing.id}`;
  await open(hr, route);
  const readable = ['108.07%', '1d', '3m 12s', '6h 20m', '30 messages', '28m', '4h 13m'];
  const original = ['108.07%', '1.11 days', '191.98 sec', '6.34 hrs / day', '30.22 messages', '27.83 min', '4.22 hrs'];
  assert.deepEqual(await evaluate(actuals(team)), readable);
  await screenshot(team, 'goals-actual-readable.png');
  pass('HR team table uses the approved compact formats');

  const before = await evaluate(stable(team));
  await toggle(team, true);
  assert.deepEqual(await evaluate(actuals(team)), original);
  assert.deepEqual(await evaluate(stable(team)), before);
  assert.equal(await evaluate(`document.activeElement.getAttribute('aria-label')`), 'Precise actual values');
  await screenshot(team, 'goals-actual-precise.png');
  await toggle(team, true);
  assert.deepEqual(await evaluate(actuals(team)), readable);
  assert.deepEqual(await evaluate(stable(team)), before);
  pass('keyboard Precise restores original Actuals only and toggles back without navigation');

  await evaluate(`document.querySelector('details[class*=member-item] > summary').click()`);
  await wait(`document.querySelector('details[class*=member-item]')?.open === true`);
  const member = 'details[class*=member-item] section[aria-label]';
  const memberReadable = await evaluate(actuals(member));
  const memberBefore = await evaluate(stable(member));
  await toggle(member);
  assert.notDeepEqual(await evaluate(actuals(member)), memberReadable);
  assert.deepEqual(await evaluate(stable(member)), memberBefore);
  assert.deepEqual(await evaluate(actuals(team)), readable);
  await toggle(member);
  assert.deepEqual(await evaluate(actuals(member)), memberReadable);
  pass('expanded member tables have independent Precise controls');

  await evaluate(`(() => { const input = document.querySelector('#goal-month-dropdown'); input.value = '2026-10'; input.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await wait(`new URL(location.href).searchParams.get('month') === '2026-10' && document.body.innerText.includes('October 2026') && document.querySelectorAll(${JSON.stringify(team + ' [data-label="Actual"]')}).length === 7`);
  await delay(300);
  const octoberBefore = await evaluate(stable(team));
  await toggle(team);
  assert.deepEqual(await evaluate(stable(team)), octoberBefore);
  pass('month navigation supplies fresh results without coupling the toggle to filters');

  for (const [role, account] of [['employee', 'lea.bautista'], ['team_lead', 'juan.flores'], ['admin', 'joanna.espiritu']]) {
    const token = await authenticate(account);
    await open(token, '/goals?month=2026-11');
    const personalBefore = await evaluate(stable(self));
    const personalReadable = await evaluate(actuals(self));
    await toggle(self);
    assert.deepEqual(await evaluate(stable(self)), personalBefore);
    await toggle(self);
    assert.deepEqual(await evaluate(actuals(self)), personalReadable);
    if (role === 'employee') assert.equal(await evaluate(`!!document.querySelector('#goal-team-view')`), false);
    else {
      await evaluate(`document.querySelector('#goal-team-view').click()`);
      await delay(200);
      if (role === 'admin') {
        await evaluate(`document.querySelector('button[aria-label^="View "]').click()`);
        await wait(`!!document.querySelector(${JSON.stringify(team + ' [data-label="Actual"]')})`);
        assert.equal(await evaluate(`!!document.querySelector('[aria-labelledby="goal-members-heading"]')`), false);
        await toggle(team);
      } else assert.equal(await evaluate(`!!document.querySelector('[aria-labelledby="goal-members-heading"]')`), true);
    }
    pass(role + ' personal toggle preserves the existing role scope');
  }

  await open(hr, route);
  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  assert.equal(await evaluate('document.documentElement.scrollWidth > innerWidth'), false);
  await toggle(team, true);
  assert.deepEqual(await evaluate(actuals(team)), original);
  assert.equal(await evaluate(`document.activeElement.getBoundingClientRect().top >= 0 && document.activeElement.getBoundingClientRect().left >= 0`), true);
  await screenshot(team, 'goals-actual-mobile.png');
  pass('mobile has a visible keyboard-operable Precise toggle and no page overflow');

  await cdp('Page.navigate', { url: web + '/goals?month=2026-12' });
  await wait(`document.readyState === 'complete' && document.body.innerText.includes('No goals for December 2026')`);
  assert.equal(await evaluate(`document.querySelectorAll('input[aria-label="Precise actual values"]').length`), 0);
  pass('an empty month does not expose a nonfunctional mode control');
  console.log(`${passed} Goals Actual browser scenarios passed.`);
} finally {
  if (socket?.readyState === WebSocket.OPEN) { await cdp('Page.close').catch(() => {}); socket.close(); }
  for (const call of calls.values()) clearTimeout(call.timer);
}
