# 余额与费用（Balance & cost）

在 Web 界面**底部状态栏**展示账户余额与当前会话累计费用。底部栏由 DSH 核心的根级 `shell.bottom` 槽位提供，横跨三栏下方。

Adds a **bottom status bar** with the DeepSeek account balance and the current conversation's accumulated cost.

## 功能

- **底部状态栏**：单行显示「余额」与「本会话」，跟随宿主主题与字号。
- **账户余额**：DeepSeek 官方 API 余额（总余额 / 充值余额 / 赠送余额 / 币种 / 最近更新时间），支持手动刷新。
- **当前对话**：按会话累计的费用，含输入 / 输出 / 缓存 Token、最近使用的模型、API 调用次数。
- **费用明细**：最近 50 次模型调用的时间（`年-月-日 时:分:秒`）、模型、Token 与费用。
- 按模型区分计费；未知模型显示“价格未配置”。
- 切换会话时自动更新；余额在启动时、每 60 秒及手动刷新时请求。

## 数据来源

- **费用**：宿主端 `tokenCost` 会话投影，对每次 `assistant/message` 返回的真实 `usage` 折叠（不读聊天文本、不估算）。底部栏读取当前主视图会话已完成的投影值，不自行折叠事件。
- **余额**：宿主端 `GET /token-cost-monitor/balance` 路由，解析现有 `DEEPSEEK_API_KEY` 凭据后调用官方 `GET https://api.deepseek.com/user/balance`。API Key 始终留在宿主端，不进入前端。

## 界面位置

- 主入口：根级 `shell.bottom` 槽位，注册 id `wallet-status`。只读当前主视图持有的会话（Session 列表的 `retainedBy.mainView`）；没有活动会话时费用一栏隐藏。
- 降级入口：宿主未声明 `shell.bottom` 时，回退到 `conversation.view` 会话视图（`id: wallet`, `order: 20`）。两个入口不会同时展示同一组数字。

## 价格配置

默认价格表在插件代码中（`deepseek-v4-pro` / `deepseek-flash`），仅为示例。要覆盖，在 profile 层的 `cordis.patch.yml` 中为该行配置 `config.prices`（会替换整个 `config`）：

```yaml
- id: token-cost-monitor
  name: '@local/dsh-token-cost-monitor'
  config:
    prices:
      deepseek-v4-pro: { input: 0.000002, output: 0.000008, cacheRead: 0.0000005, cacheWrite: 0 }
      deepseek-flash: { input: 0.000001, output: 0.000004, cacheRead: 0.0000002, cacheWrite: 0 }
```

单位是「每 Token 的金额」，币种为 CNY。未列出的模型在视图中显示“价格未配置”，不会伪造费用。

## 限制

- 第一阶段仅支持 DeepSeek 官方 API 余额接口。
- 余额路由绑定在宿主 web server 上（默认仅本机回环），且不返回 CORS 头，跨源页面无法读取；它只返回投影后的余额字段，不返回 API Key。
- 出站请求显式 `redirect: 'error'`，拒绝重定向，避免 `Authorization` 头被带到其它源。
- 余额路由本身不带鉴权（DSH web server 没有全局鉴权）；若把 `webServer.host` 改成非回环地址，该网络内的其他机器也能读余额。请保持默认回环绑定。
- 费用明细保留最近 50 次调用；累计费用与 Token 总量覆盖整个会话。
- 投影状态是纯 JSON，价格不写入状态，改价格不需要迁移历史。
