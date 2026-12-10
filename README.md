# 余额与费用（Balance & Cost）

一个 [DeepSeek Harness（DSH）](https://github.com/deepseek-ai/deepseek-harness) 插件：在 Web 界面**底部状态栏**展示 **DeepSeek 官方 API 账户余额** 与 **当前会话的累计费用**。

## 功能

- **底部状态栏**：单行显示账户余额与当前会话费用，跟随 DSH 浅色/深色主题与宿主字号。
- **账户余额**：总余额 / 充值余额 / 赠送余额 / 币种 / 最近更新时间，支持手动刷新。
- **当前对话**：按会话累计的费用，输入 / 输出 / 缓存 Token，最近使用的模型，API 调用次数。
- **费用明细**：最近 50 次模型调用的时间（`年-月-日 时:分:秒`）、模型、Token 与费用。
- 按模型区分计费；未知模型显示「价格未配置」，不伪造费用。
- 切换会话时统计自动更新。

## 界面位置

底部状态栏，即 DSH 核心的根级 `shell.bottom` 槽位（横跨三栏下方，占位会压缩三栏高度）：

- 插槽：`shell.bottom`（`single` / `root`）
- 注册 id：`wallet-status`
- 示例格式：`余额 ¥12.80`、`本会话 ¥0.036`（金额来自真实数据，不写死）
- 只读**当前主视图持有的会话**（Session 列表的 `retainedBy.mainView`），没有活动会话时费用一栏隐藏，不会复用其它会话的数字。
- 兼容降级：宿主未声明 `shell.bottom` 时，自动回退到原来的 `conversation.view`「余额」视图（id `wallet`，order 20）。两个入口不会同时展示同一组数字。

> 旧版本文档中的「会话视图标签栏」入口现在是**降级入口**，仅在底部栏不可用时出现。

## 主题与配色

底部栏不写死颜色，全部使用 DSH 主题语义变量，随客户端的浅色/深色模式自动切换。DSH 通过 `body[data-ds-dark-theme]` 切换 alias token，主题服务写在 `body` 上的 token 覆盖层同样会生效。

| 用途 | Token | 依据 |
|---|---|---|
| 底栏表面 | `--dsw-alias-bg-base` | 与宿主 `shell.bottom` 包装层（AppFrame `.bottomRow`）使用同一表面 |
| 顶部分隔线 | `--dsw-alias-border-l2`（回退 `--dsw-alias-border-l1`） | 宿主卡片 / composer 边界 |
| 主文字 | `--dsw-alias-label-primary` | 视图标题与金额 |
| 次文字 | `--dsw-alias-label-secondary` | 底栏数值、正文 |
| 三级文字 | `--dsw-alias-label-tertiary` | 品牌、旧数据提示、注释 |
| 错误提示 | `--dsw-alias-state-error-primary` | 回退到 `--dsw-alias-label-secondary` |
| 卡片表面 | `--dsw-alias-card-fill` | 降级视图卡片 |

- 旧数据 `*` 沿用所在项的语义文字色，不单独引入低对比状态色；`*` 与 tooltip 共同提示。
- 不使用 `--dsw-alias-bg-overlay`：它面向 popover / overlay，深色下会把底栏变成中灰条。

## 安装与启用

本插件以 **DSH bundle** 形式分发：

1. 打开 DSH 的「插件」页面；
2. 选择「添加插件」，指向本目录（或安装打包后的目录）；
3. 启用后刷新页面，底部出现状态栏。

开发时也可以使用 `plugin_manager` 的 `install_bundle` / `set_bundle` 进行安装与重载。

> 需要 DSH 版本 `0.2.2-rc.3` 或兼容版本。

## 数据来源

| 数据 | 来源 | 说明 |
|---|---|---|
| 费用 | 宿主端 `tokenCost` 会话投影 | 对每次 `assistant/message` 的真实 `usage` 折叠，不读聊天文本、不估算；底部栏读取当前主视图会话已完成的投影值，不自行折叠事件 |
| 余额 | 宿主端 `GET /token-cost-monitor/balance` 路由 | 解析现有 `DEEPSEEK_API_KEY` 凭据后调用官方 `GET https://api.deepseek.com/user/balance` |

- 费用按会话隔离，切换会话自动更新。
- 同一 attempt 的重复 usage 只替换不累加；重试记为独立调用，避免重复计费。
- 余额在插件启动时请求一次，之后每 60 秒刷新，并支持视图内手动刷新；失败时保留最后一次有效数据并标注为旧数据。
- 前端只请求相对路径 `/token-cost-monitor/balance`，API Key 始终留在宿主端。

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
- 底部栏是根级插槽，没有会话绑定；当前会话由「主视图持有」这一公开事实判定，没有活动会话时费用一栏隐藏。这是为了避免把上一个会话或全部会话的费用误显示为当前会话。

## 开发与测试

```bash
# 语法检查
node --check index.js
node --check client.js

# 宿主纯逻辑验收（重复计费 / 会话隔离 / 价格 / 凭据防护）
node test/verify.mjs

# 客户端验收（会话切换 / 未知价格 / 余额失败保留 / 注册与降级）
node test/client.test.mjs
```

## 目录结构

```
.
├── package.json          # bundle 清单（dsh.bundle.patch + dsh.client）
├── cordis.patch.yml      # 宿主插件行插入
├── index.js              # 宿主端：tokenCost 投影 + 余额路由
├── client.js             # 客户端：shell.bottom 底部栏 + conversation.view 降级视图
├── icon.svg              # 图标
├── locale/               # 插件元数据（标题/描述）
├── docs/DETAIL.md        # 插件详情页
└── test/
    ├── verify.mjs        # 宿主纯逻辑验收
    └── client.test.mjs   # 客户端与插槽注册验收
```

## License

未指定（请按需补充）。
