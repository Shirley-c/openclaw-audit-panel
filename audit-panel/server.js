import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = process.env.PORT ? Number(process.env.PORT) : 3789;
const DATA_DIR = path.join(__dirname, 'data');
const LOG_FILE = path.join(DATA_DIR, 'events.jsonl');
const PUBLIC_DIR = path.join(__dirname, 'public');

fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(LOG_FILE)) fs.writeFileSync(LOG_FILE, '');

const SENSITIVE_KEYS = ['token', 'authorization', 'cookie', 'password', 'secret', 'apiKey', 'phone', 'email'];

function json(res, code, body) {
  const payload = JSON.stringify(body);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', chunk => {
      raw += chunk;
      if (raw.length > 1024 * 1024) {
        reject(new Error('Body too large'));
        req.destroy();
      }
    });
    req.on('end', () => resolve(raw));
    req.on('error', reject);
  });
}

function sanitizeValue(key, value) {
  if (value == null) return value;
  if (SENSITIVE_KEYS.some(k => key.toLowerCase().includes(k.toLowerCase()))) return '[REDACTED]';
  if (typeof value === 'string' && value.length > 500) return value.slice(0, 500) + '…';
  return value;
}

function deepSanitize(obj) {
  if (Array.isArray(obj)) return obj.map(x => deepSanitize(x));
  if (!obj || typeof obj !== 'object') return obj;
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v && typeof v === 'object') out[k] = deepSanitize(v);
    else out[k] = sanitizeValue(k, v);
  }
  return out;
}

function hostFromTarget(target) {
  if (!target || typeof target !== 'string') return null;
  try {
    return new URL(target).host;
  } catch {
    return target;
  }
}

function eventHash(event) {
  return crypto.createHash('sha256').update(JSON.stringify(event)).digest('hex');
}

function appendEvent(event) {
  const enriched = {
    id: crypto.randomUUID(),
    ts: new Date().toISOString(),
    ...event,
  };

  if (!enriched.egress && enriched.target) {
    enriched.egress = { host: hostFromTarget(enriched.target), target: enriched.target };
  }

  enriched.meta = deepSanitize(enriched.meta || {});
  enriched.hash = eventHash(enriched);
  fs.appendFileSync(LOG_FILE, JSON.stringify(enriched) + '\n', 'utf8');
  return enriched;
}

function loadEvents({ limit = 100, sessionKey, type, since } = {}) {
  const txt = fs.readFileSync(LOG_FILE, 'utf8');
  const lines = txt.split('\n').filter(Boolean);
  let events = lines.map(line => {
    try { return JSON.parse(line); } catch { return null; }
  }).filter(Boolean);

  if (sessionKey) events = events.filter(e => e.sessionKey === sessionKey);
  if (type) events = events.filter(e => e.type === type);
  if (since) events = events.filter(e => e.ts >= since);

  return events.slice(-limit);
}

function aggregate(events) {
  const byTool = {};
  const bySkill = {};
  const byHost = {};
  const byActor = {};

  for (const e of events) {
    if (e.tool) byTool[e.tool] = (byTool[e.tool] || 0) + 1;
    if (e.skill) bySkill[e.skill] = (bySkill[e.skill] || 0) + 1;
    const host = e.egress?.host;
    if (host) byHost[host] = (byHost[host] || 0) + 1;
    if (e.actor) byActor[e.actor] = (byActor[e.actor] || 0) + 1;
  }

  return { byTool, bySkill, byHost, byActor, total: events.length };
}

function serveStatic(req, res) {
  const u = new URL(req.url, `http://${req.headers.host}`);
  let filePath = path.join(PUBLIC_DIR, u.pathname === '/' ? 'index.html' : u.pathname);
  if (!filePath.startsWith(PUBLIC_DIR)) return json(res, 403, { error: 'Forbidden' });

  if (!fs.existsSync(filePath)) return json(res, 404, { error: 'Not found' });
  const ext = path.extname(filePath);
  const mime = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
  }[ext] || 'text/plain; charset=utf-8';

  const data = fs.readFileSync(filePath);
  res.writeHead(200, { 'Content-Type': mime });
  res.end(data);
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, `http://${req.headers.host}`);

  if (req.method === 'POST' && u.pathname === '/api/events') {
    try {
      const raw = await readBody(req);
      const body = JSON.parse(raw || '{}');
      const required = ['type', 'actor'];
      for (const f of required) {
        if (!body[f]) return json(res, 400, { error: `Missing field: ${f}` });
      }
      const saved = appendEvent(body);
      return json(res, 201, { ok: true, event: saved });
    } catch (err) {
      return json(res, 400, { error: err.message });
    }
  }

  if (req.method === 'GET' && u.pathname === '/api/events') {
    const limit = Number(u.searchParams.get('limit') || '200');
    const sessionKey = u.searchParams.get('sessionKey') || undefined;
    const type = u.searchParams.get('type') || undefined;
    const since = u.searchParams.get('since') || undefined;
    const events = loadEvents({ limit, sessionKey, type, since });
    return json(res, 200, { events });
  }

  if (req.method === 'GET' && u.pathname === '/api/summary') {
    const limit = Number(u.searchParams.get('limit') || '1000');
    const events = loadEvents({ limit });
    return json(res, 200, { summary: aggregate(events) });
  }

  if (req.method === 'POST' && u.pathname === '/api/seed') {
    const demo = [
      {
        type: 'run.start', actor: 'user:shirley', sessionKey: 'main', channel: 'webchat',
        meta: { prompt: 'build audit panel' }
      },
      {
        type: 'skill.selected', actor: 'agent:main', sessionKey: 'main', skill: 'coding-agent',
        meta: { reason: 'coding task' }
      },
      {
        type: 'tool.call', actor: 'agent:main', sessionKey: 'main', tool: 'exec',
        meta: { command: 'node server.js', durationMs: 125 }
      },
      {
        type: 'egress', actor: 'agent:main', sessionKey: 'main', target: 'https://docs.openclaw.ai',
        meta: { via: 'web_fetch' }
      },
      {
        type: 'message.send', actor: 'agent:main', sessionKey: 'main', target: 'webchat:direct',
        meta: { chars: 92 }
      }
    ];
    const saved = demo.map(appendEvent);
    return json(res, 201, { ok: true, saved: saved.length });
  }

  return serveStatic(req, res);
});

server.listen(PORT, () => {
  console.log(`Audit panel running at http://localhost:${PORT}`);
});
