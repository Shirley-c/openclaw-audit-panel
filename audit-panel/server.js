import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = process.env.PORT ? Number(process.env.PORT) : 3789;
const AUDIT_API_KEY = process.env.AUDIT_API_KEY || '';
const DATA_DIR = path.join(__dirname, 'data');
const LOG_FILE = path.join(DATA_DIR, 'events.jsonl');
const PUBLIC_DIR = path.join(__dirname, 'public');

fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(LOG_FILE)) fs.writeFileSync(LOG_FILE, '');

const SENSITIVE_KEYS = ['token', 'authorization', 'cookie', 'password', 'secret', 'apikey', 'phone', 'email'];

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

function isAuthorized(req) {
  if (!AUDIT_API_KEY) return true;
  const got = req.headers['x-audit-key'];
  return got === AUDIT_API_KEY;
}

function sanitizeValue(key, value) {
  if (value == null) return value;
  if (SENSITIVE_KEYS.some(k => key.toLowerCase().includes(k))) return '[REDACTED]';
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

function normalizeOpenClawEvent(raw) {
  // tolerant adapter from runtime-style envelope -> canonical audit schema
  // accepted keys: phase|eventType, actor, sessionKey, skill, tool{name}|target
  const type = raw.type || raw.eventType || raw.phase || 'runtime.event';
  const actor = raw.actor || raw.agent || 'agent:unknown';
  const tool = raw.tool?.name || raw.tool || undefined;
  const target = raw.target || raw.url || raw.destination || undefined;

  return {
    type,
    actor,
    sessionKey: raw.sessionKey || raw.session || raw.trace?.sessionKey,
    traceId: raw.traceId || raw.trace?.id,
    channel: raw.channel,
    skill: raw.skill?.name || raw.skill,
    tool,
    status: raw.status,
    target,
    egress: raw.egress,
    meta: {
      durationMs: raw.durationMs,
      model: raw.model,
      input: raw.input,
      output: raw.output,
      params: raw.params,
      error: raw.error,
      raw,
    },
  };
}

function appendEvent(event) {
  const enriched = {
    id: crypto.randomUUID(),
    ts: new Date().toISOString(),
    ...event,
  };

  if (!enriched.egress && enriched.target) {
    enriched.egress = { host: hostFromTarget(enriched.target), target: enriched.target };
  } else if (enriched.egress?.target && !enriched.egress.host) {
    enriched.egress.host = hostFromTarget(enriched.egress.target);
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
  const byStatus = {};

  for (const e of events) {
    if (e.tool) byTool[e.tool] = (byTool[e.tool] || 0) + 1;
    if (e.skill) bySkill[e.skill] = (bySkill[e.skill] || 0) + 1;
    const host = e.egress?.host;
    if (host) byHost[host] = (byHost[host] || 0) + 1;
    if (e.actor) byActor[e.actor] = (byActor[e.actor] || 0) + 1;
    if (e.status) byStatus[e.status] = (byStatus[e.status] || 0) + 1;
  }

  return { byTool, bySkill, byHost, byActor, byStatus, total: events.length };
}

function toCsv(events) {
  const headers = ['ts', 'id', 'traceId', 'sessionKey', 'actor', 'type', 'skill', 'tool', 'status', 'target', 'egressHost'];
  const esc = (v) => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  const rows = events.map(e => [
    e.ts, e.id, e.traceId, e.sessionKey, e.actor, e.type, e.skill, e.tool, e.status, e.target, e.egress?.host,
  ].map(esc).join(','));
  return [headers.join(','), ...rows].join('\n');
}

function serveStatic(req, res) {
  const u = new URL(req.url, `http://${req.headers.host}`);
  const filePath = path.join(PUBLIC_DIR, u.pathname === '/' ? 'index.html' : u.pathname);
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

  if (req.method === 'POST' && (u.pathname === '/api/events' || u.pathname === '/api/openclaw/events')) {
    try {
      if (!isAuthorized(req)) return json(res, 401, { error: 'Unauthorized: invalid x-audit-key' });
      const raw = await readBody(req);
      const body = JSON.parse(raw || '{}');
      const event = u.pathname === '/api/openclaw/events' ? normalizeOpenClawEvent(body) : body;

      const required = ['type', 'actor'];
      for (const f of required) {
        if (!event[f]) return json(res, 400, { error: `Missing field: ${f}` });
      }
      const saved = appendEvent(event);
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

  if (req.method === 'GET' && u.pathname === '/api/export.csv') {
    const limit = Number(u.searchParams.get('limit') || '10000');
    const events = loadEvents({ limit });
    const csv = toCsv(events);
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="audit-events.csv"',
    });
    return res.end(csv);
  }

  if (req.method === 'POST' && u.pathname === '/api/seed') {
    const demo = [
      { type: 'run.start', actor: 'user:shirley', sessionKey: 'main', channel: 'webchat', meta: { prompt: 'build audit panel' } },
      { type: 'skill.selected', actor: 'agent:main', sessionKey: 'main', skill: 'coding-agent', meta: { reason: 'coding task' } },
      { type: 'tool.call', actor: 'agent:main', sessionKey: 'main', tool: 'exec', status: 'ok', meta: { command: 'node server.js', durationMs: 125 } },
      { type: 'egress', actor: 'agent:main', sessionKey: 'main', target: 'https://docs.openclaw.ai', meta: { via: 'web_fetch' } },
      { type: 'message.send', actor: 'agent:main', sessionKey: 'main', target: 'webchat:direct', meta: { chars: 92 } },
    ];
    demo.forEach(appendEvent);
    return json(res, 201, { ok: true, saved: demo.length });
  }

  return serveStatic(req, res);
});

server.listen(PORT, () => {
  console.log(`Audit panel running at http://localhost:${PORT}`);
});
