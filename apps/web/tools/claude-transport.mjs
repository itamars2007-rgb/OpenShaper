import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';

const pending = new Map();
const queue = [];

const TIMEOUT_MS = Number(process.env.OPENSHAPER_TRANSPORT_TIMEOUT_MS) || 15000;
// A caller may ask for longer, e.g. create_board waits for the user to answer the app's
// confirm dialog (finding 4.7). Never longer than this.
const MAX_TIMEOUT_MS = 120000;
// The browser must not start a command this close to the timeout: anything it does
// after the deadline would happen after the caller has been told it failed.
const deadlineMargin = (timeoutMs) => Math.min(3000, Math.floor(timeoutMs / 5));
// Large enough for a board document (the file layer caps boards at 5 MB) as JSON.
const MAX_BODY_BYTES = 12 * 1024 * 1024;
// A page counts as connected while it has polled within this window. Chrome slows the
// timers of a hidden tab to about one a minute, so anything shorter would lose a
// hidden tab between polls and hand the next command to it unseen. A page that closes
// or reloads says goodbye at once (/bye), so the window only matters after a crash.
const PAGE_TTL_MS = Number(process.env.OPENSHAPER_TRANSPORT_PAGE_TTL_MS) || 75000;

// page id -> { visible, lastSeen }
const pages = new Map();

function livePages(now = Date.now()) {
  for (const [id, page] of pages) {
    if (now - page.lastSeen > PAGE_TTL_MS) pages.delete(id);
  }
  return [...pages.entries()].map(([id, page]) => ({
    id: id.slice(0, 8),
    visible: page.visible,
    lastSeenSecondsAgo: Math.round((now - page.lastSeen) / 1000),
  }));
}

function multiplePagesError(list) {
  const described = list
    .map((p) => `${p.id} (${p.visible ? 'visible' : 'hidden'}, ${p.lastSeenSecondsAgo}s ago)`)
    .join(', ');
  return new Error(
    `MULTIPLE_PAGES: ${list.length} OpenShaper pages are connected (${described}); ` +
      'nothing ran. Close all but one tab and retry.',
  );
}

function settle(id, error, result) {
  const item = pending.get(id);
  if (!item) return;
  clearTimeout(item.timer);
  pending.delete(id);
  if (error) item.reject(error);
  else item.resolve(result);
}

function sendCommand(action, args = {}, requestedTimeoutMs) {
  const timeoutMs =
    Number.isFinite(requestedTimeoutMs) && requestedTimeoutMs > 0
      ? Math.min(requestedTimeoutMs, MAX_TIMEOUT_MS)
      : TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    const list = livePages();
    // Refuse before queueing: with two pages there is no telling which one would run it.
    if (list.length > 1) return reject(multiplePagesError(list));

    const id = randomUUID();

    const timer = setTimeout(() => {
      pending.delete(id);
      reject(
        new Error(
          livePages().length === 0
            ? 'NO_PAGE: no OpenShaper page is connected. Open http://localhost:5173 in one tab.'
            : 'OpenShaper did not respond',
        ),
      );
    }, timeoutMs);

    pending.set(id, { resolve, reject, timer });
    queue.push({ id, action, args, expiresAt: Date.now() + timeoutMs - deadlineMargin(timeoutMs) });
  });
}

async function readBody(req, res) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > MAX_BODY_BYTES) {
      res.writeHead(413);
      res.end();
      return null;
    }
  }
  return body;
}

const server = createServer(async (req, res) => {
  const origin = req.headers.origin;

  if (origin !== 'http://localhost:5173' && origin !== 'http://127.0.0.1:5173') {
    res.writeHead(403);
    return res.end();
  }

  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Content-Type', 'application/json');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    return res.end();
  }

  const url = new URL(req.url, 'http://127.0.0.1');

  if (req.method === 'POST' && url.pathname === '/command') {
    try {
      const body = await readBody(req, res);
      if (body === null) return;
      const { action, args, timeoutMs } = JSON.parse(body);
      const result = await sendCommand(action, args, timeoutMs);
      return res.end(JSON.stringify({ result }));
    } catch (error) {
      res.writeHead(500);
      return res.end(
        JSON.stringify({
          error: String(error.message),
        }),
      );
    }
  }

  if (req.method === 'GET' && url.pathname === '/status') {
    return res.end(JSON.stringify({ pages: livePages() }));
  }

  if (req.method === 'GET' && url.pathname === '/next') {
    const pageId = url.searchParams.get('page');
    // A page without an id runs code from before page tracking: it cannot be told
    // apart from another such page, so it never gets a command.
    if (!pageId) return res.end(JSON.stringify(null));

    pages.set(pageId, { visible: url.searchParams.get('visible') !== '0', lastSeen: Date.now() });
    const list = livePages();

    if (list.length > 1) {
      // A second page appeared while commands were waiting: run none of them.
      const error = multiplePagesError(list);
      while (queue.length) settle(queue.shift().id, error);
      return res.end(JSON.stringify(null));
    }

    let command = null;
    while (queue.length) {
      const candidate = queue.shift();
      if (pending.has(candidate.id)) {
        command = candidate;
        break;
      }
    }
    return res.end(JSON.stringify(command));
  }

  if (req.method === 'POST' && url.pathname === '/bye') {
    // Sent with navigator.sendBeacon when a page is closed or reloaded.
    const pageId = url.searchParams.get('page');
    if (pageId) pages.delete(pageId);
    return res.end(JSON.stringify({ ok: true }));
  }

  if (req.method === 'POST' && url.pathname === '/result') {
    try {
      const body = await readBody(req, res);
      if (body === null) return;

      const data = JSON.parse(body);
      if (pending.has(data.id)) {
        settle(data.id, data.error ? new Error(data.error) : null, data.result);
      }

      return res.end(JSON.stringify({ ok: true }));
    } catch {
      res.writeHead(400);
      return res.end();
    }
  }

  res.writeHead(404);
  res.end();
});

// The port is overridable for tests; the browser bridge always uses 47831.
server.listen(Number(process.env.OPENSHAPER_TRANSPORT_PORT) || 47831, '127.0.0.1');
