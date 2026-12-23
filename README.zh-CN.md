<p align="center">
  <a href="./README.md"><img src="https://img.shields.io/badge/English-0052CC?style=for-the-badge" alt="English"></a>
  <a href="./README.zh-CN.md"><img src="https://img.shields.io/badge/%E4%B8%AD%E6%96%87-495057?style=for-the-badge" alt="中文"></a>
</p>

# 💰 DSH 多厂商余额 —— 一条余额，永远对着当前厂商

一个 [DeepSeek Harness](https://github.com/deepseek-ai) 插件：在输入框下方放**一条**余额，
并始终跟随你**当前对话**实际使用的厂商 —— 切模型，余额条跟着换。点一下展开各家明细。

![输入框下方的余额条](https://raw.githubusercontent.com/666su/dsh-multi-balance/main/docs/images/bar.png)

_示意图，数字为占位值。_

## 为什么做这个

同时用几家的模型时，要么装了好几个余额小组件抢同一行，要么装了也只认识 DeepSeek。这个插件先问
DSH "这个会话用的是哪个 provider"（`modelSelection` 投影 → 最近一次请求 → 会话请求头 → 全局默认），
再映射到厂商，只显示那一家的余额。

## 支持的厂商

| 厂商 | 需要填写 | 接口 |
| --- | --- | --- |
| **DeepSeek 官方** | 不用填（账号登录） | `remote.account.getBalance` |
| **火山方舟** | AccessKey / SecretKey | Billing `QueryBalanceAcct`（HMAC-SHA256） |
| **阿里云** | AccessKeyId / AccessKeySecret | BSS `QueryAccountBalance`（RPC HMAC-SHA1） |
| **腾讯云** | SecretId / SecretKey | Billing `DescribeAccountBalance`（TC3-HMAC-SHA256） |
| **百度智能云** | AccessKeyId / SecretAccessKey | `/v1/finance/cash/balance`（bce-auth-v1） |
| **Kimi (Moonshot)** | API Key | `/v1/users/me/balance`（国内站，401 自动回退国际站） |
| **智谱 GLM** | API Key | Coding 套餐用量（百分比，不是现金） |

DeepSeek 的余额在浏览器半区直接走账号接口，**不需要 API Key**，登录着就有数。

## 安装

```sh
dsh plugin --profile desktop add dsh-multi-balance
# 或者直接从仓库装：
dsh plugin --profile desktop add github:666su/dsh-multi-balance
```

需要 DSH ≥ 0.2.0（客户端插件支持）。装完重启 DSH。

## 配置

**设置 → 插件 → dsh-multi-balance**，把各家的**只读**凭证粘进去，点「保存并刷新」。
凭证只会发往对应厂商的计费接口，不会经过任何中转。

- 已配置的厂商排在最前；未配置 / 不支持的收在"显示其余 N 家"里，页面不吵。
- 已保存的密钥只显示后四位，输入框留空就保持原值。

### 显示方式

| 模式 | 行为 |
| --- | --- |
| **自动**（默认） | 跟随当前会话所用的厂商；识别不出来时显示所有已配置厂商 |
| **固定某一家** | 永远显示那一家（比如用 DeepSeek 时也想看火山余额） |
| **全部** | 所有已配置厂商一起显示 |
| **关闭** | 隐藏这条 |

### 自定义厂商

自己声明的 provider（比如 `huoshan` 指向 `https://ark.cn-beijing.volces.com/api/v3`）通过
"provider id / 模型名关键字"匹配，**每家厂商各有一组可编辑的关键字**：火山
（`volcengine`、`volces`、`ark`、`doubao`、`huoshan`、`ep-`）、阿里云
（`aliyun`、`dashscope`、`bailian`、`qwen`、`tongyi`）、腾讯云（`tencent`、`hunyuan`）、
百度智能云（`baidu`、`qianfan`、`ernie`）、Kimi（`moonshot`、`kimi`）、智谱（`zhipu`、`bigmodel`、`glm`）。
留空表示沿用默认值。

### 明细面板

点一下余额条，会弹出（跟随主题的半透明）面板：列出**所有已配置厂商**（含 DeepSeek 的
充值 / 赠送拆分），以及接口能拿到的现金 / 信控 / 冻结，右上角可刷新。
点面板左上角的「⠿ 拖动」按钮按住即可把面板移到任意位置；点击面板外的任何地方或按 Esc 关闭。

## 定价

会话花费是**按模型逐个计价**的，价目取各厂商官网的公开价格（元 / 百万 token），并且先按
厂商再按模型找价 —— 同一个模型在不同平台价格不同。

1. 内置官方价目：火山方舟、DeepSeek 官方、阿里云百炼、腾讯云 TokenHub、百度千帆、智谱 GLM、Kimi；
2. 表里没有的走 [models.dev](https://models.dev) 目录价（美元，按 7.2 折算）；
3. 都没有就只显示 token 数，不瞎估。

火山方舟与 DeepSeek 官方在北京时间工作日 09:00–12:00、14:00–18:00 按高峰价翻倍。
模型名带平台追加的版本/日期后缀（如 `-1214-261214`）时会回退匹配基础价目。
价格单位是「元 / 百万 token」，其中 `input` 指缓存未命中输入价，`cacheRead` 指缓存命中价。

## 路由鉴权

每个路由先过 DSH 宿主的准入层：处理函数开头调用 `connection.requestRejection(req)`
（旧版本走 `connection.admit(req)`），未通过直接返回 401/403，不会碰到任何数据。宿主的
Host/Origin 围栏与已认证 Peer 校验因此对每个请求生效；插件自己的回环检查只作为第二层，
不再单独承担鉴权。

## 权限

都用只读凭证。建议策略：

- 阿里云：RAM 用户 + `AliyunBSSReadOnlyAccess`
- 腾讯云：CAM 子用户 + `QcloudFinanceBillReadOnlyAccess`（或只给 `DescribeAccountBalance`）
- 火山：`BillingCenterReadOnlyAccess`（或 `billing:QueryBalanceAcct`）
- 百度智能云：财务只读
- Kimi / 智谱：普通 API Key

## 安全

- 凭证存在 `~/.dsh/multi-balance/config.json`，权限 `0600`，不写入 DSH 配置。
- 插件路由只监听本机回环。读接口（余额、脱敏尾号、诊断）本机进程可读；
  **写接口**（保存凭证）额外要求浏览器发出的写标记，本机裸 `curl` 写不进去。
- 没有遥测、没有代理、没有后台上传，请求直连厂商域名。

## 实现

```
client.js  ── 读 modelSelection 投影 ──► /status?sessionId&provider&model
            ◄── 当前厂商 + 映射结果 + 各家余额 ──
index.js   ── 解析厂商（关键字 / baseURL / 会话 / 默认）
            ── 调用各厂商计费接口（5 分钟缓存，?refresh=1 强制刷新）
```

- `index.js` —— 宿主半区：凭证、厂商识别、签名、`/status`、`/config`、`/debug`。
- `client.js` —— 浏览器半区：底部余额条、明细面板、插件页。
- `cordis.patch.yml` —— 插入宿主插件行。

## 开发

零依赖：宿主半区只用 `node:` 内置模块，浏览器半区只 `require('react')`。调试时用 `link:` 安装：

```sh
dsh plugin --profile desktop add link:D:/path/to/dsh-multi-balance
```

## 许可

MIT © 666su。与 DeepSeek 及所列云厂商无隶属关系。
