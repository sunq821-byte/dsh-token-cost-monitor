# 余额与费用（Balance & Cost）

一个 [DeepSeek Harness（DSH）](https://github.com/deepseek-ai/deepseek-harness) 插件：在会话视图标签栏新增「余额」视图，展示 **DeepSeek 官方 API 账户余额** 与 **当前对话的累计费用**。

## 功能

- **账户余额**：总余额 / 充值余额 / 赠送余额 / 币种 / 最近更新时间，支持手动刷新。
- **当前对话**：按会话累计的费用，输入 / 输出 / 缓存 Token，最近使用的模型，API 调用次数。
- **费用明细**：最近 50 次模型调用的时间（`年-月-日 时:分:秒`）、模型、Token 与费用。
- 按模型区分计费；未知模型显示「价格未配置」，不伪造费用。
- 切换会话时统计自动更新。

## 界面位置

会话视图标签栏（「对话 / 轨迹 / …」）中的 **「余额」** 标签。

- 插槽：`conversation.view`
- 注册 id：`wallet`
- 排序：`order: 20`（「对话」0、「轨迹」10 之后）

## 安装与启用

本插件以 **DSH bundle** 形式分发：

1. 打开 DSH 的「插件」页面；
2. 选择「添加插件」，指向本目录（或安装打包后的目录）；
3. 启用后刷新页面，顶部标签栏出现「余额」。

开发时也可以使用 `plugin_manager` 的 `install_bundle` / `set_bundle` 进行安装与重载。

> 需要 DSH 版本 `0.2.2-rc.3` 或兼容版本。

## 数据来源

| 数据 | 来源 | 说明 |
|---|---|---|
| 费用 | 宿主端 `tokenCost` 会话投影 | 对每次 `assistant/message` 的真实 `usage` 折叠，不读聊天文本、不估算 |
| 余额 | 宿主端 `GET /token-cost-monitor/balance` 路由 | 解析现有 `DEEPSEEK_API_KEY` 凭据后调用官方 `GET https://api.deepseek.com/user/balance` |

- 费用按会话隔离，切换会话自动更新。
- 同一 attempt 的重复 usage 只替换不累加；重试记为独立调用，避免重复计费。
- 余额只在打开页面或手动刷新时请求，不会随每次渲染发起。

## 价格配置

默认价格表在 `index.js` 的 `DEFAULT_PRICES`（`deepseek-v4-pro` / `deepseek-flash`），仅为示例。要覆盖，在 profile 层的 `cordis.patch.yml` 中为该行配置 `config.prices`（会替换整个 `config`）：

```yaml
- id: token-cost-monitor
  name: '@local/dsh-token-cost-monitor'
  config:
    prices:
      deepseek-v4-pro: { input: 0.000002, output: 0.000008, cacheRead: 0.0000005, cacheWrite: 0 }
      deepseek-flash: { input: 0.000001, output: 0.000004, cacheRead: 0.0000002, cacheWrite: 0 }
```

单位是「每 Token 的金额」，币种为 CNY。未列出的模型显示「价格未配置」。

## 安全说明

- **API Key 不进入前端**：Key 只在宿主端通过 `ctx.credentials` 解析，路由只返回余额字段。
- **拒绝重定向**：出站请求显式 `redirect: 'error'`，避免 `Authorization` 头被转发到其它源。
- **响应最小化**：只投影 `is_available` 与 `balance_infos` 的必要字段。
- **无日志泄漏**：插件没有 `console.*` 输出，错误只回静态错误码。
- 余额路由绑定在宿主 web server（默认仅本机回环），不返回 CORS 头，跨源页面无法读取。

## 已知限制

- 第一阶段仅支持 DeepSeek 官方 API 余额接口。
- 余额路由本身不带鉴权（DSH web server 没有全局鉴权）；若把 `webServer.host` 改成非回环地址，该网络内的其他机器也能读到余额。请保持默认回环绑定。
- 费用明细保留最近 50 次调用；累计费用与 Token 总量覆盖整个会话。
- 投影状态是纯 JSON，价格不写入状态，改价格不需要迁移历史。

## 开发与测试

```bash
# 语法检查
node --check index.js
node --check client.js

# 宿主纯逻辑验收（重复计费 / 会话隔离 / 价格 / 凭据防护）
node test/verify.mjs
```

## 目录结构

```
.
├── package.json          # bundle 清单（dsh.bundle.patch + dsh.client）
├── cordis.patch.yml      # 宿主插件行插入
├── index.js              # 宿主端：tokenCost 投影 + 余额路由
├── client.js             # 客户端：conversation.view 会话视图
├── icon.svg              # 图标
├── locale/               # 插件元数据（标题/描述）
├── docs/DETAIL.md        # 插件详情页
└── test/verify.mjs       # 验收脚本
```

## License

未指定（请按需补充）。
