// SPDX-License-Identifier: GPL-3.0-or-later
// Run: node --test apps/web/tools/openshaper-mcp.node-test.mjs
// Named *.node-test.mjs (not *.test.mjs) so Vitest does not collect it: it uses node:test.
// Starts the real MCP server over stdio against a temporary library folder and
// checks the tool list (21 original tools unchanged + new file tools) and the
// file tools end to end. The browser relay is not needed: file tools run in Node.
import assert from 'node:assert/strict';
import { promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const ORIGINAL_TOOLS = [
  'add_cross_section', 'apply_rail', 'create_board', 'delete_cross_section', 'get_board',
  'get_cross_sections', 'get_curve', 'get_fins', 'get_geometry', 'get_rail_presets',
  'get_templates', 'move_cross_section', 'redo', 'replace_curve', 'resize_board',
  'set_fin_setup', 'set_fin_symmetry', 'set_fin_system', 'set_target_volume', 'undo', 'update_fin',
];

let tmp;
let client;

before(async () => {
  tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'ps-mcp-'));
  for (const r of ['Board-Library', 'Validation', 'Projects', 'Exports']) await fsp.mkdir(path.join(tmp, r));
  await fsp.writeFile(
    path.join(tmp, 'Projects', 'a.board'),
    JSON.stringify({ format: 'openshaper', version: 2, outline: [], bottom: [], deck: [], crossSections: [], metadata: { model: 'A' } }),
  );
  client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [path.join(here, 'openshaper-mcp.mjs')],
      env: { ...process.env, PS_BASE_DIR: tmp },
    }),
  );
});

after(async () => {
  await client?.close();
  if (tmp) await fsp.rm(tmp, { recursive: true, force: true });
});

test('all 21 original tools are still listed, unchanged in name', async () => {
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name);
  for (const n of ORIGINAL_TOOLS) assert.ok(names.includes(n), `missing ${n}`);
  assert.equal(ORIGINAL_TOOLS.length, 21);
  assert.ok(names.includes('list_saved_boards'));
  assert.equal(new Set(names).size, names.length, 'no duplicate tool names');
});

test('list_saved_boards works without the app running', async () => {
  const r = await client.callTool({ name: 'list_saved_boards', arguments: {} });
  assert.ok(!r.isError, r.content?.[0]?.text);
  const body = JSON.parse(r.content[0].text);
  assert.deepEqual(body.files.map((f) => f.path), ['Projects/a.board']);
  assert.equal(body.files[0].model, 'A');
});

test('list_saved_boards refuses a folder outside the allowed roots', async () => {
  const r = await client.callTool({ name: 'list_saved_boards', arguments: { folder: 'Knowledge' } });
  assert.ok(r.isError);
  assert.equal(JSON.parse(r.content[0].text).error, 'ROOT_NOT_ALLOWED');
});

test('unknown tools are still rejected', async () => {
  const r = await client.callTool({ name: 'delete_everything', arguments: {} });
  assert.ok(r.isError);
  assert.match(r.content[0].text, /Unknown tool/);
});
