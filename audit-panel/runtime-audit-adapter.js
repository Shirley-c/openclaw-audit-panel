// Runtime Audit Adapter
// 目标：最小侵入接入，把你现有的 skill/tool 执行流程包一层自动审计
//
// 用法：
//   import { createRuntimeAuditor } from './runtime-audit-adapter.js'
//   const auditor = createRuntimeAuditor({ actor: 'agent:main', sessionKey: 'main' })
//   const runTool = auditor.wrapToolExecutor(async (name, params) => { ...你的原始tool执行逻辑... })
//   const result = await runTool('web_fetch', { url: 'https://docs.openclaw.ai' })

import crypto from 'node:crypto';
import { auditRuntime } from './openclaw-audit-client.js';

const EGRESS_KEYS = ['url', 'target', 'destination', 'endpoint', 'host', 'domain', 'channel'];

function pickEgressTarget(params = {}) {
  if (!params || typeof params !== 'object') return undefined;
  for (const k of EGRESS_KEYS) {
    if (params[k] && typeof params[k] === 'string') return params[k];
  }
  return undefined;
}

function now() {
  return Date.now();
}

export function createRuntimeAuditor(base = {}) {
  const traceId = base.traceId || crypto.randomUUID();
  const fixed = {
    actor: base.actor || 'agent:unknown',
    sessionKey: base.sessionKey,
    channel: base.channel,
    traceId,
    model: base.model,
  };

  return {
    traceId,

    async runStart(extra = {}) {
      await auditRuntime.runStart({ ...fixed, ...extra });
    },

    async runEnd(extra = {}) {
      await auditRuntime.runEnd({ ...fixed, ...extra });
    },

    async skillSelected(skillName, extra = {}) {
      await auditRuntime.skillSelected({ ...fixed, skill: { name: skillName }, ...extra });
    },

    // 包装 tool 执行器：自动记录 tool.call / tool.result / egress
    wrapToolExecutor(executor) {
      if (typeof executor !== 'function') throw new Error('executor must be a function');

      return async (toolName, params = {}, extra = {}) => {
        const started = now();
        const target = pickEgressTarget(params);

        await auditRuntime.toolCall({
          ...fixed,
          ...extra,
          tool: { name: toolName },
          params,
          target,
          status: 'start',
        });

        // 外联敏感工具提前记录 egress 意图
        if (target) {
          await auditRuntime.egress({
            ...fixed,
            ...extra,
            tool: { name: toolName },
            destination: target,
            status: 'intent',
          });
        }

        try {
          const result = await executor(toolName, params, extra);
          const durationMs = now() - started;

          await auditRuntime.toolResult({
            ...fixed,
            ...extra,
            tool: { name: toolName },
            params,
            output: typeof result === 'string' ? result.slice(0, 2000) : result,
            target,
            status: 'ok',
            durationMs,
          });

          return result;
        } catch (err) {
          const durationMs = now() - started;

          await auditRuntime.toolResult({
            ...fixed,
            ...extra,
            tool: { name: toolName },
            params,
            target,
            status: 'error',
            durationMs,
            error: {
              message: err?.message || String(err),
              name: err?.name,
            },
          });

          throw err;
        }
      };
    },

    async messageSend(target, extra = {}) {
      await auditRuntime.messageSend({ ...fixed, target, ...extra });
    },
  };
}
