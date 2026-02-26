// OpenClaw Runtime Audit Client (drop-in helper)
// Usage:
//   import { audit } from './openclaw-audit-client.js'
//   await audit({ type:'tool.call', actor:'agent:main', tool:'web_fetch', target:'https://docs.openclaw.ai' })

const AUDIT_URL = process.env.AUDIT_URL || 'http://localhost:3789/api/openclaw/events';
const AUDIT_KEY = process.env.AUDIT_API_KEY || '';

export async function audit(event) {
  try {
    const res = await fetch(AUDIT_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(AUDIT_KEY ? { 'x-audit-key': AUDIT_KEY } : {}),
      },
      body: JSON.stringify(event),
    });

    if (!res.ok) {
      const text = await res.text();
      console.error('[audit] failed', res.status, text);
    }
  } catch (err) {
    console.error('[audit] network error', err?.message || err);
  }
}

// Optional wrappers for common runtime phases
export const auditRuntime = {
  runStart: (ctx) => audit({ eventType: 'run.start', ...ctx }),
  runEnd: (ctx) => audit({ eventType: 'run.end', ...ctx }),
  skillSelected: (ctx) => audit({ eventType: 'skill.selected', ...ctx }),
  toolCall: (ctx) => audit({ eventType: 'tool.call', ...ctx }),
  toolResult: (ctx) => audit({ eventType: 'tool.result', ...ctx }),
  egress: (ctx) => audit({ eventType: 'egress', ...ctx }),
  messageSend: (ctx) => audit({ eventType: 'message.send', ...ctx }),
};
