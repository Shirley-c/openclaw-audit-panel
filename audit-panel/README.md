# OpenClaw 审计面板（MVP+接入）

覆盖你关心的 5 件事：
- 谁（actor/session/channel）
- 什么时候（ts）
- 用了什么 skill（`skill.selected`）
- 调用了哪些工具（`tool.call/tool.result`）
- 外联到哪里（`egress host/target`）

## 启动

```bash
cd audit-panel
npm start
# 打开 http://localhost:3789
```

可选：启用写入鉴权

```bash
AUDIT_API_KEY='your-secret' npm start
```

> 启用后，写入接口需要请求头 `x-audit-key: your-secret`

---

## API

### 1) 通用事件写入

`POST /api/events`

```json
{
  "type": "tool.call",
  "actor": "agent:main",
  "sessionKey": "main",
  "tool": "web_fetch",
  "target": "https://docs.openclaw.ai",
  "status": "ok",
  "meta": { "durationMs": 220 }
}
```

### 2) OpenClaw Runtime 兼容写入（推荐）

`POST /api/openclaw/events`

这个端点会自动把 runtime 风格字段（如 `eventType`, `tool.name`, `destination`）归一化为统一审计字段。

### 3) 查询
- `GET /api/events?limit=200`
- `GET /api/summary?limit=5000`
- `GET /api/export.csv?limit=10000`

### 4) 示例数据
- `POST /api/seed`

---

## 日志文件

- `data/events.jsonl`（append-only JSONL）
- 每条记录有 `hash`（SHA-256）

---

## 真实接入（现在可用）

已提供两个层级：

1) `openclaw-audit-client.js`：底层发事件
2) `runtime-audit-adapter.js`：上层自动埋点（推荐，侵入最小）

### A. 底层接入示例（手动）

```js
import { auditRuntime } from './openclaw-audit-client.js';

await auditRuntime.runStart({
  actor: 'agent:main',
  sessionKey: 'main',
  channel: 'webchat',
  traceId: 'trace-123'
});

await auditRuntime.skillSelected({
  actor: 'agent:main',
  sessionKey: 'main',
  skill: { name: 'coding-agent' }
});

await auditRuntime.toolCall({
  actor: 'agent:main',
  sessionKey: 'main',
  tool: { name: 'web_fetch' },
  target: 'https://docs.openclaw.ai',
  durationMs: 120,
  status: 'ok'
});

await auditRuntime.egress({
  actor: 'agent:main',
  sessionKey: 'main',
  destination: 'https://api.openai.com/v1/responses'
});

await auditRuntime.runEnd({
  actor: 'agent:main',
  sessionKey: 'main',
  status: 'ok',
  durationMs: 820
});
```

### B. 自动埋点接入（推荐）

```js
import { createRuntimeAuditor } from './runtime-audit-adapter.js';

// 你每次处理一条用户请求时创建一个 auditor
const auditor = createRuntimeAuditor({
  actor: 'agent:main',
  sessionKey: 'main',
  channel: 'webchat',
  model: 'openai-codex/gpt-5.3-codex',
});

await auditor.runStart();
await auditor.skillSelected('coding-agent');

// 把你的工具执行器包一层
const originalExecuteTool = async (toolName, params) => {
  // 这里是你原本的 dispatch 逻辑
  // return await tools[toolName](params)
};

const executeTool = auditor.wrapToolExecutor(originalExecuteTool);

await executeTool('web_fetch', { url: 'https://docs.openclaw.ai' });
await executeTool('message', { channel: 'telegram', target: 'xxx', message: 'done' });

await auditor.runEnd({ status: 'ok' });
```

这层会自动记录：
- `tool.call`
- `tool.result`（ok/error + 耗时）
- `egress`（从 params 中自动提取 url/target/destination/channel 等）

运行时环境变量：

```bash
export AUDIT_URL='http://localhost:3789/api/openclaw/events'
export AUDIT_API_KEY='your-secret' # 如果服务端启用
```

---

## 隐私与安全

- `meta` 默认按 key 脱敏（token/cookie/password/email/phone 等）
- 建议把面板只暴露到内网
- 建议后续加：哈希链（prev_hash）、签名、RBAC、多租户隔离
