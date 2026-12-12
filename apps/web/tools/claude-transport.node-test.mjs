// SPDX-License-Identifier: GPL-3.0-or-later
// Run: node --test apps/web/tools/claude-transport.node-test.mjs
// Named *.node-test.mjs (not *.test.mjs) so Vitest does not collect it: it uses node:test.
// Starts the relay on a spare port (never 47831) and plays the browser's part.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';

const here = path.dirname(fileURLToPath(import.meta.url));
const ORIGIN = 'http://localhost:5173';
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

async function nextCommand() {
  for (let i = 0; i < 50; i++) {
    const r = await fetch(`${base}/next`, { headers: { Origin: ORIGIN } });
    const cmd = await r.json();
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
    env: { ...process.env, OPENSHAPER_TRANSPORT_PORT: String(port) },
    stdio: 'ignore',
  });
  for (let i = 0; i < 100; i++) {
    try {
      await fetch(`${base}/next`, { headers: { Origin: ORIGIN } });
      return;
    } catch {
      await new Promise((res) => setTimeout(res, 50));
    }
  }
  throw new Error('transport did not start');
});

after(() => child?.kill());

test('commands carry a deadline well before the relay timeout', async () => {
  const t0 = Date.now();
  const pending = post(`${base}/command`, { action: 'get_board', args: {} });
  const cmd = await nextCommand();
  assert.equal(cmd.action, 'get_board');
  assert.equal(typeof cmd.expiresAt, 'number');
  // 15 s timeout minus a 3 s margin.
  assert.ok(
    cmd.expiresAt >= t0 + 11000 && cmd.expiresAt <= Date.now() + 12000,
    `expiresAt ${cmd.expiresAt - t0} ms`,
  );
  await post(`${base}/result`, { id: cmd.id, result: { ok: 1 } });
  const res = await pending;
  assert.deepEqual(await res.json(), { result: { ok: 1 } });
});

test('a board-sized command body (over 1 MB) is accepted', async () => {
  const text = 'x'.repeat(3 * 1024 * 1024);
  const pending = post(`${base}/command`, { action: 'load_board_document', args: { text } });
  const cmd = await nextCommand();
  assert.equal(cmd.args.text.length, text.length);
  await post(`${base}/result`, { id: cmd.id, error: 'EXPIRED: test' });
  const res = await pending;
  assert.equal(res.status, 500);
  assert.deepEqual(await res.json(), { error: 'EXPIRED: test' });
});

test('requests from other origins are refused', async () => {
  const r = await fetch(`${base}/next`, { headers: { Origin: 'http://evil.example' } });
  assert.equal(r.status, 403);
});
