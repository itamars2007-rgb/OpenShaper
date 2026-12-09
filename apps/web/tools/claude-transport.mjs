import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';

const pending = new Map();
const queue = [];

function sendCommand(action, args = {}) {
  return new Promise((resolve, reject) => {
    const id = randomUUID();

    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('OpenShaper did not respond'));
    }, 15000);

    pending.set(id, { resolve, reject, timer });
    queue.push({ id, action, args });
  });
}

const server = createServer(async (req, res) => {
  const origin = req.headers.origin;

  if (origin !== 'http://localhost:5173' &&
      origin !== 'http://127.0.0.1:5173') {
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

  if (req.method === 'POST' && req.url === '/command') {
    try {
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 1048576) {
          res.writeHead(413);
          return res.end();
        }
      }
      const { action, args } = JSON.parse(body);
      const result = await sendCommand(action, args);
      return res.end(JSON.stringify({ result }));
    } catch (error) {
      res.writeHead(500);
      return res.end(JSON.stringify({
        error: String(error.message)
      }));
    }
  }

  if (req.method === 'GET' && req.url === '/next') {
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

  if (req.method === 'POST' && req.url === '/result') {
    try {
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 1048576) {
          res.writeHead(413);
          return res.end();
        }
      }

      const data = JSON.parse(body);
      const item = pending.get(data.id);

      if (item) {
        clearTimeout(item.timer);
        pending.delete(data.id);
        if (data.error) item.reject(new Error(data.error));
        else item.resolve(data.result);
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

server.listen(47831, '127.0.0.1');
