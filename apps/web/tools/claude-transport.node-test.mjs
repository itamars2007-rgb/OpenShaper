// SPDX-License-Identifier: GPL-3.0-or-later
// Run: node --test apps/web/tools/claude-transport.node-test.mjs
// Named *.node-test.mjs (not *.test.mjs) so Vitest does not collect it: it uses node:test.
// Starts the relay on a spare port (never 47831) and plays the browser's part.
// Every test leaves no page connected (each page it opens says /bye), so tests stay
// independent of one another.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';

const here = path.dirname(fileURLToPath(import.meta.url));
const ORIGIN = 'http://localhost:5173';
// Short relay timeout so the no-page case does not take 15 s.
const TIMEOUT_MS = 2000;
let child;
let base;

const freePort = () =>
  new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });

const post = (url, body) =>
  fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
    body: JSON.stringify(body),
  });

const poll = async (page, visible = 1) => {
  const q = page ? `?page=${page}&visible=${visible}` : '';
  const r = await fetch(`${base}/next${q}`, { headers: { Origin: ORIGIN } });
  return r.json();
};

const bye = (page) =>
  fetch(`${base}/bye?page=${page}`, { method: 'POST', headers: { Origin: ORIGIN } });

const status = async () => (await fetch(`${base}/status`, { headers: { Origin: ORIGIN } })).json();

async function nextCommand(page) {
  for (let i = 0; i < 50; i++) {
    const cmd = await poll(page);
    if (cmd) return cmd;
    await new Promise((res) => setTimeout(res, 20));
  }
  throw new Error('no command queued');
}

before(async () => {
  const port = await freePort();
  assert.notEqual(port, 47831);
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, [path.join(here, 'claude-transport.mjs')], {
    env: {
      ...process.env,
      OPENSHAPER_TRANSPORT_PORT: String(port),
      OPENSHAPER_TRANSPORT_TIMEOUT_MS: String(TIMEOUT_MS),
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 100; i++) {
    try {
      await fetch(`${base}/status`, { headers: { Origin: ORIGIN } });
      return;
    } catch {
      await new Promise((res) => setTimeout(res, 50));
    }
  }
  throw new Error('transport did not start');
});

after(() => child?.kill());

test('commands carry a deadline well before the relay timeout', async () => {
  await poll('page-a');
  const t0 = Date.now();
  const pending = post(`${base}/command`, { action: 'get_board', args: {} });
  const cmd = await nextCommand('page-a');
  assert.equal(cmd.action, 'get_board');
  assert.equal(typeof cmd.expiresAt, 'number');
  // Timeout minus a margin (a fifth of a short test timeout).
  assert.ok(
    cmd.expiresAt >= t0 + TIMEOUT_MS * 0.8 - 100 && cmd.expiresAt <= Date.now() + TIMEOUT_MS,
    `expiresAt ${cmd.expiresAt - t0} ms`,
  );
  await post(`${base}/result`, { id: cmd.id, result: { ok: 1 } });
  const res = await pending;
  assert.deepEqual(await res.json(), { result: { ok: 1 } });
  await bye('page-a');
});

test('a board-sized command body (over 1 MB) is accepted', async () => {
  await poll('page-a');
  const text = 'x'.repeat(3 * 1024 * 1024);
  const pending = post(`${base}/command`, { action: 'load_board_document', args: { text } });
  const cmd = await nextCommand('page-a');
  assert.equal(cmd.args.text.length, text.length);
  await post(`${base}/result`, { id: cmd.id, error: 'EXPIRED: test' });
  const res = await pending;
  assert.equal(res.status, 500);
  assert.deepEqual(await res.json(), { error: 'EXPIRED: test' });
  await bye('page-a');
});

test('requests from other origins are refused', async () => {
  const r = await fetch(`${base}/next?page=x`, { headers: { Origin: 'http://evil.example' } });
  assert.equal(r.status, 403);
  const s = await fetch(`${base}/status`, { headers: { Origin: 'http://evil.example' } });
  assert.equal(s.status, 403);
  const b = await fetch(`${base}/bye?page=x`, {
    method: 'POST',
    headers: { Origin: 'http://evil.example' },
  });
  assert.equal(b.status, 403);
});

test('two connected pages: a command is refused at once and no page receives it', async () => {
  await poll('page-a');
  await poll('page-b', 0);
  const res = await post(`${base}/command`, { action: 'replace_curve', args: {} });
  assert.equal(res.status, 500);
  const { error } = await res.json();
  assert.match(error, /^MULTIPLE_PAGES: 2 OpenShaper pages are connected/);
  assert.match(error, /visible/);
  assert.match(error, /hidden/);
  assert.equal(await poll('page-a'), null);
  assert.equal(await poll('page-b', 0), null);
  await bye('page-a');
  await bye('page-b');
});

test('a second page appearing while a command waits: it is refused, never handed out', async () => {
  await poll('page-a');
  const pending = post(`${base}/command`, { action: 'create_board', args: {} });
  await new Promise((res) => setTimeout(res, 50));
  // page-b polls before page-a picks the command up.
  assert.equal(await poll('page-b'), null);
  assert.equal(await poll('page-a'), null);
  const res = await pending;
  assert.equal(res.status, 500);
  assert.match((await res.json()).error, /^MULTIPLE_PAGES: /);
  await bye('page-a');
  await bye('page-b');
});

test('/bye removes a page: with one of two closed, commands reach the one left', async () => {
  await poll('page-a');
  await poll('page-b');
  assert.equal((await status()).pages.length, 2);
  await bye('page-b');
  const s = await status();
  assert.equal(s.pages.length, 1);
  assert.equal(s.pages[0].id, 'page-a');
  const pending = post(`${base}/command`, { action: 'get_board', args: {} });
  const cmd = await nextCommand('page-a');
  await post(`${base}/result`, { id: cmd.id, result: { ok: 2 } });
  assert.deepEqual(await (await pending).json(), { result: { ok: 2 } });
  await bye('page-a');
});

test('a page without an id (code from before page tracking) never gets a command', async () => {
  const pending = post(`${base}/command`, { action: 'get_board', args: {} });
  await new Promise((res) => setTimeout(res, 50));
  assert.equal(await poll(null), null);
  assert.equal((await status()).pages.length, 0);
  const res = await pending;
  assert.equal(res.status, 500);
  assert.match((await res.json()).error, /^NO_PAGE: /);
});

test('no page connected: NO_PAGE after the relay timeout', async () => {
  const t0 = Date.now();
  const res = await post(`${base}/command`, { action: 'get_board', args: {} });
  assert.equal(res.status, 500);
  assert.match((await res.json()).error, /^NO_PAGE: /);
  assert.ok(Date.now() - t0 >= TIMEOUT_MS - 100);
});

test('/status lists connected pages with visibility and age', async () => {
  assert.deepEqual(await status(), { pages: [] });
  await poll('0123456789abcdef', 0);
  const { pages } = await status();
  assert.equal(pages.length, 1);
  assert.equal(pages[0].id, '01234567');
  assert.equal(pages[0].visible, false);
  assert.equal(typeof pages[0].lastSeenSecondsAgo, 'number');
  await bye('0123456789abcdef');
});

test('a caller may ask for a longer timeout (create_board waits on a confirm dialog)', async () => {
  await poll('page-a');
  const t0 = Date.now();
  const pending = post(`${base}/command`, { action: 'create_board', args: {}, timeoutMs: 5000 });
  const cmd = await nextCommand('page-a');
  // Deadline follows the requested timeout, not the 2 s default.
  assert.ok(cmd.expiresAt >= t0 + 3900, `expiresAt ${cmd.expiresAt - t0} ms`);
  // Answer after the default timeout has passed: the caller is still waiting.
  await new Promise((res) => setTimeout(res, TIMEOUT_MS + 500));
  await post(`${base}/result`, { id: cmd.id, result: { status: 'loaded' } });
  assert.deepEqual(await (await pending).json(), { result: { status: 'loaded' } });
  await bye('page-a');
});

test('a requested timeout is capped at 120 s', async () => {
  await poll('page-a');
  const t0 = Date.now();
  const pending = post(`${base}/command`, {
    action: 'create_board',
    args: {},
    timeoutMs: 10_000_000,
  });
  const cmd = await nextCommand('page-a');
  assert.ok(cmd.expiresAt <= t0 + 120000 + 100, `expiresAt ${cmd.expiresAt - t0} ms`);
  assert.ok(cmd.expiresAt >= t0 + 110000);
  await post(`${base}/result`, { id: cmd.id, result: { ok: 1 } });
  await pending;
  await bye('page-a');
});
