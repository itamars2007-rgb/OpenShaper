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
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const ORIGINAL_TOOLS = [
  'add_cross_section',
  'apply_rail',
  'create_board',
  'delete_cross_section',
  'get_board',
  'get_cross_sections',
  'get_curve',
  'get_fins',
  'get_geometry',
  'get_rail_presets',
  'get_templates',
  'move_cross_section',
  'redo',
  'replace_curve',
  'resize_board',
  'set_fin_setup',
  'set_fin_symmetry',
  'set_fin_system',
  'set_target_volume',
  'undo',
  'update_fin',
];

let tmp;
let client;

before(async () => {
  tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'ps-mcp-'));
  for (const r of ['Board-Library', 'Validation', 'Projects', 'Exports'])
    await fsp.mkdir(path.join(tmp, r));
  await fsp.writeFile(
    path.join(tmp, 'Projects', 'a.board'),
    JSON.stringify({
      format: 'openshaper',
      version: 2,
      outline: [],
      bottom: [],
      deck: [],
      crossSections: [],
      metadata: { model: 'A' },
    }),
  );
  client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [path.join(here, 'openshaper-mcp.mjs')],
      // Point the bridge at a closed port: this test must never reach a live app.
      env: { ...process.env, PS_BASE_DIR: tmp, OPENSHAPER_TRANSPORT_URL: 'http://127.0.0.1:9' },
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
  for (const n of [
    'list_saved_boards',
    'save_board',
    'load_board',
    'get_board_metrics',
    'validate_board',
    'edit_board_curves',
    'get_bridge_status',
    'get_rocker_profile',
  ])
    assert.ok(names.includes(n), `missing ${n}`);
  assert.equal(names.length, 29);
  assert.equal(new Set(names).size, names.length, 'no duplicate tool names');
});

test('list_saved_boards works without the app running', async () => {
  const r = await client.callTool({ name: 'list_saved_boards', arguments: {} });
  assert.ok(!r.isError, r.content?.[0]?.text);
  const body = JSON.parse(r.content[0].text);
  assert.deepEqual(
    body.files.map((f) => f.path),
    ['Projects/a.board'],
  );
  assert.equal(body.files[0].model, 'A');
});

test('list_saved_boards refuses a folder outside the allowed roots', async () => {
  const r = await client.callTool({
    name: 'list_saved_boards',
    arguments: { folder: 'Knowledge' },
  });
  assert.ok(r.isError);
  assert.equal(JSON.parse(r.content[0].text).error, 'ROOT_NOT_ALLOWED');
});

test('get_bridge_status reports a relay that is not running, without a page', async () => {
  const r = await client.callTool({ name: 'get_bridge_status', arguments: {} });
  assert.ok(r.isError);
  assert.match(r.content[0].text, /^TRANSPORT_DOWN: /);
});

test('resize_board: optional rocker scale/keep/relative, others refused before the app', async () => {
  const { tools } = await client.listTools();
  const def = tools.find((t) => t.name === 'resize_board');
  assert.deepEqual(def.inputSchema.required, ['length', 'width', 'thickness']);
  assert.deepEqual(def.inputSchema.properties.rocker.enum, ['scale', 'keep', 'relative']);
  assert.match(def.description, /keep/);
  const r = await client.callTool({
    name: 'resize_board',
    arguments: { length: 180, width: 50, thickness: 6, rocker: 'stretch' },
  });
  assert.ok(r.isError);
  assert.match(r.content[0].text, /Invalid rocker/);
});

test('unknown tools are still rejected', async () => {
  const r = await client.callTool({ name: 'delete_everything', arguments: {} });
  assert.ok(r.isError);
  assert.match(r.content[0].text, /Unknown tool/);
});

test('save_board and load_board fail cleanly when the app is not reachable, writing nothing', async () => {
  const s = await client.callTool({
    name: 'save_board',
    arguments: { path: 'Projects/new.board' },
  });
  assert.ok(s.isError);
  assert.equal(JSON.parse(s.content[0].text).error, 'NO_RESPONSE');
  await assert.rejects(fsp.stat(path.join(tmp, 'Projects', 'new.board')), { code: 'ENOENT' });
  const l = await client.callTool({ name: 'load_board', arguments: { path: 'Projects/a.board' } });
  assert.ok(l.isError);
  assert.equal(JSON.parse(l.content[0].text).error, 'NO_RESPONSE');
});

test('save_board refuses a bad path before contacting the app', async () => {
  const r = await client.callTool({ name: 'save_board', arguments: { path: 'Knowledge/x.board' } });
  assert.ok(r.isError);
  assert.equal(JSON.parse(r.content[0].text).error, 'ROOT_NOT_ALLOWED');
});

test('get_board_metrics is read-only, takes no arguments, and fails cleanly without the app', async () => {
  const { tools } = await client.listTools();
  const def = tools.find((t) => t.name === 'get_board_metrics');
  assert.deepEqual(def.inputSchema.properties, {});
  assert.equal(def.inputSchema.additionalProperties, false);
  const r = await client.callTool({ name: 'get_board_metrics', arguments: {} });
  assert.ok(r.isError);
});

test('get_rocker_profile is read-only with an optional stepCm, and fails cleanly without the app', async () => {
  const { tools } = await client.listTools();
  const def = tools.find((t) => t.name === 'get_rocker_profile');
  assert.equal(def.inputSchema.additionalProperties, false);
  assert.equal(def.inputSchema.required, undefined);
  assert.deepEqual(Object.keys(def.inputSchema.properties), ['stepCm']);
  assert.equal(def.inputSchema.properties.stepCm.minimum, 0.5);
  assert.equal(def.inputSchema.properties.stepCm.maximum, 20);
  const r = await client.callTool({ name: 'get_rocker_profile', arguments: {} });
  assert.ok(r.isError);
});

test('validate_board is declared read-only with optional targets, and fails cleanly without the app', async () => {
  const { tools } = await client.listTools();
  const def = tools.find((t) => t.name === 'validate_board');
  assert.equal(def.inputSchema.additionalProperties, false);
  assert.equal(def.inputSchema.required, undefined);
  assert.deepEqual(Object.keys(def.inputSchema.properties.targets.properties).sort(), [
    'centerThicknessCm',
    'lengthCm',
    'maxWidthCm',
    'sections',
    'volumeL',
    'volumeToleranceL',
  ]);
  const sections = def.inputSchema.properties.targets.properties.sections;
  assert.deepEqual(sections.items.required, ['x', 'type']);
  assert.deepEqual(sections.items.properties.type.enum, [
    'Flat',
    'Single',
    'Double',
    'Vee',
    'Rolled',
  ]);
  assert.match(def.description, /read-only/);
  assert.match(def.description, /NOT_RUN/);
  const r = await client.callTool({ name: 'validate_board', arguments: {} });
  assert.ok(r.isError);
});

test('edit_board_curves: operations required (1..50), replace_curve schema reused exactly, no $ref', async () => {
  const { tools } = await client.listTools();
  const def = tools.find((t) => t.name === 'edit_board_curves');
  const rc = tools.find((t) => t.name === 'replace_curve');
  assert.deepEqual(def.inputSchema.required, ['operations']);
  assert.equal(def.inputSchema.additionalProperties, false);
  const ops = def.inputSchema.properties.operations;
  assert.equal(ops.minItems, 1);
  assert.equal(ops.maxItems, 50);
  assert.deepEqual(ops.items.properties.op.enum, [
    'replace_curve',
    'replace_bottom_keep_foil',
    'add_cross_section',
    'move_cross_section',
    'delete_cross_section',
  ]);
  assert.deepEqual(ops.items.properties.target, rc.inputSchema.properties.target);
  assert.deepEqual(ops.items.properties.spline, rc.inputSchema.properties.spline);
  for (const f of ['expectedRevisions', 'dryRun', 'targets'])
    assert.ok(def.inputSchema.properties[f], f);
  assert.doesNotMatch(JSON.stringify(def.inputSchema), /\$ref|\$defs/);
  assert.match(def.description, /FINAL_STATE_INVALID/);
  assert.match(def.description, /replace_bottom_keep_foil/);
});

test('edit_board_curves fails cleanly without the app', async () => {
  const r = await client.callTool({
    name: 'edit_board_curves',
    arguments: { operations: [{ op: 'add_cross_section', position: 50 }] },
  });
  assert.ok(r.isError);
});

test('replace_curve: the original call shape is still valid, and the new fields are declared', async () => {
  const { tools } = await client.listTools();
  const def = tools.find((t) => t.name === 'replace_curve');
  assert.deepEqual(def.inputSchema.required, ['target', 'spline']);
  const item = def.inputSchema.properties.spline.properties.knots.items;
  // Nothing per knot is required any more: the original four fields are optional, not removed.
  assert.equal(item.required, undefined);
  for (const f of [
    'end',
    'tangentToPrev',
    'tangentToNext',
    'continuous',
    'source',
    'other',
    'lock',
  ])
    assert.ok(item.properties[f], `knot field ${f}`);
  for (const f of ['expectedRevision', 'dryRun', 'allowInvalidResult'])
    assert.ok(def.inputSchema.properties[f], f);
  assert.doesNotMatch(JSON.stringify(def.inputSchema), /\$ref|\$defs/);
  const get = tools.find((t) => t.name === 'get_curve');
  assert.match(get.description, /revision/);
});

test('replace_curve fails cleanly without the app', async () => {
  const r = await client.callTool({
    name: 'replace_curve',
    arguments: { target: { kind: 'deck' }, spline: { knots: [{ source: 0 }, { source: 1 }] } },
  });
  assert.ok(r.isError);
});

test('create_board asks the relay for 120 s; other commands keep the default', async () => {
  const bodies = [];
  const relay = createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    bodies.push(JSON.parse(body));
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ result: { status: 'loaded' } }));
  });
  await new Promise((r) => relay.listen(0, '127.0.0.1', r));
  const c2 = new Client({ name: 'test-relay', version: '0.0.0' });
  await c2.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [path.join(here, 'openshaper-mcp.mjs')],
      env: {
        ...process.env,
        PS_BASE_DIR: tmp,
        OPENSHAPER_TRANSPORT_URL: `http://127.0.0.1:${relay.address().port}`,
      },
    }),
  );
  try {
    const r = await c2.callTool({ name: 'create_board', arguments: { template: 'Shortboard' } });
    assert.ok(!r.isError, r.content?.[0]?.text);
    await c2.callTool({ name: 'get_board', arguments: {} });
    assert.equal(bodies[0].action, 'create_board');
    assert.equal(bodies[0].timeoutMs, 120000);
    assert.equal(bodies[1].action, 'get_board');
    assert.equal(bodies[1].timeoutMs, undefined);
  } finally {
    await c2.close();
    relay.close();
  }
});
