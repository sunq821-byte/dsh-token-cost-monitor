# 余额与费用（Balance & cost）

在会话视图标签栏（「对话 / 轨迹 / …」）新增一个 **「余额」会话视图**。点进去在主内容区展示账户余额、当前对话累计费用与费用明细。

Adds a **Balance session view** beside Chat and Trajectory in the view tab bar.

## 功能

- **账户余额**：DeepSeek 官方 API 余额（总余额 / 充值余额 / 赠送余额 / 币种 / 最近更新时间），支持手动刷新。
- **当前对话**：按会话累计的费用，含输入 / 输出 / 缓存 Token、最近使用的模型、API 调用次数。
- **费用明细**：最近 50 次模型调用的时间（`年-月-日 时:分:秒`）、模型、Token 与费用。
- 按模型区分计费；未知模型显示“价格未配置”。
- 切换会话时自动更新；余额只在打开页面或手动刷新时请求。

## 数据来源

- **费用**：宿主端 `tokenCost` 会话投影，对每次 `assistant/message` 返回的真实 `usage` 折叠（不读聊天文本、不估算）。
- **余额**：宿主端 `GET /token-cost-monitor/balance` 路由，解析现有 `DEEPSEEK_API_KEY` 凭据后调用官方 `GET https://api.deepseek.com/user/balance`。API Key 始终留在宿主端，不进入前端。

## 界面位置

这是一个 `conversation.view` 会话视图（`id: wallet`, `order: 20`），排在「对话」(0) 与「轨迹」(10) 之后。它不再占用底部状态栏。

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
