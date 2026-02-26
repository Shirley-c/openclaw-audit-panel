# OpenClaw 审计面板（MVP）

一个最小可运行的运行审计面板，覆盖：
- 谁（actor/session/channel）
- 什么时候（ts）
- 用了什么 skill（skill.selected）
- 调用了哪些工具（tool.call）
- 外联到哪里（egress host/target）

## 启动

```bash
cd audit-panel
npm start
# 打开 http://localhost:3789
```

## API

### 写入事件

`POST /api/events`

```json
{
  "type": "tool.call",
  "actor": "agent:main",
  "sessionKey": "main",
  "tool": "web_fetch",
  "target": "https://docs.openclaw.ai",
  "meta": { "durationMs": 220 }
}
```

### 查询
- `GET /api/events?limit=200`
- `GET /api/summary?limit=5000`

### 示例数据
- `POST /api/seed`

## 日志文件

- `data/events.jsonl`（append-only JSONL）
- 每条记录有 `hash` 字段（SHA-256）用于后续做防篡改链。

## 建议接入点

在你的 OpenClaw 运行层，把以下事件写入 `/api/events`：
- `run.start` / `run.end`
- `skill.selected`
- `tool.call` / `tool.result`
- `egress`
- `message.send`

并在 `meta` 中打码敏感字段（本服务已做基础 key-based 脱敏）。
