<p align="center">
  <a href="./README.md"><img src="https://img.shields.io/badge/English-0052CC?style=for-the-badge" alt="English"></a>
  <a href="./README.zh-CN.md"><img src="https://img.shields.io/badge/%E4%B8%AD%E6%96%87-495057?style=for-the-badge" alt="中文"></a>
</p>

# 💰 DSH Multi-Balance — one balance pill, always the right vendor

A [DeepSeek Harness](https://github.com/deepseek-ai) plugin that puts a **single** balance pill in the
composer dock and keeps it pointed at the vendor your **current conversation** is actually using:
switch the model, the pill switches with it. Click it to expand a per-provider breakdown.

![The pill in the composer dock](https://raw.githubusercontent.com/666su/dsh-multi-balance/main/docs/images/bar.png)

_Illustrative mock-up — figures are placeholders._

## Why

If you use more than one LLM vendor, you end up with several balance widgets fighting for the same
line — or none at all, because the one you installed only knows DeepSeek. This plugin asks DSH which
provider the session is on (`modelSelection` projection → last request → session header → default),
maps that provider to a vendor, and shows only that vendor's balance.

## Supported vendors

| Vendor | Credential | Endpoint |
| --- | --- | --- |
| **DeepSeek official** | none (account sign-in) | `remote.account.getBalance` |
| **Volcengine Ark** | AccessKey / SecretKey | Billing `QueryBalanceAcct` (HMAC-SHA256) |
| **Alibaba Cloud** | AccessKeyId / AccessKeySecret | BSS `QueryAccountBalance` (RPC HMAC-SHA1) |
| **Tencent Cloud** | SecretId / SecretKey | Billing `DescribeAccountBalance` (TC3-HMAC-SHA256) |
| **Baidu AI Cloud** | AccessKeyId / SecretAccessKey | `/v1/finance/cash/balance` (bce-auth-v1) |
| **Kimi (Moonshot)** | API Key | `/v1/users/me/balance` (CN, auto-fallback to intl) |
| **Zhipu GLM** | API Key | coding-plan usage quota (percentage, not cash) |

DeepSeek balances come from the account API in the browser half, so **no API key is needed** — if you
are signed in, it just works.

## Install

```sh
dsh plugin --profile desktop add dsh-multi-balance
# or straight from the repo:
dsh plugin --profile desktop add github:666su/dsh-multi-balance
```

Requires DSH ≥ 0.2.0 (client plugin support). Restart DSH after installing.

## Configure

**Settings → Plugins → dsh-multi-balance**, paste each vendor's read-only credential, hit
**Save and refresh**. Nothing is sent anywhere except the vendor's own billing API.

- Configured vendors are listed first; unconfigured / unsupported ones are collapsed behind a
  "show the rest" toggle, so the page stays quiet.
- Already-saved secrets show only their last four characters and stay untouched when you leave the
  input empty.

### Display modes

| Mode | Behaviour |
| --- | --- |
| **Auto** (default) | Follow the vendor of the current session; if it cannot be matched, show every configured vendor |
| **Pin one** | Always show that vendor (e.g. keep Volcengine visible while using DeepSeek) |
| **All** | Show every configured vendor at once |
| **Off** | Hide the pill |

### Custom providers

A self-declared provider (say `huoshan` pointing at `https://ark.cn-beijing.volces.com/api/v3`) is
matched by provider id / model name against **one editable keyword list per vendor**, so every
supported vendor has its own box: Volcengine (`volcengine`, `volces`, `ark`, `doubao`, `huoshan`,
`ep-`), Alibaba Cloud (`aliyun`, `dashscope`, `bailian`, `qwen`, `tongyi`), Tencent Cloud
(`tencent`, `hunyuan`), Baidu AI Cloud (`baidu`, `qianfan`, `ernie`), Kimi (`moonshot`, `kimi`) and
Zhipu (`zhipu`, `bigmodel`, `glm`). Leave a box empty to keep its defaults.

### Details panel

Click the pill: a theme-aware panel lists **every configured vendor** (DeepSeek's recharged/granted
split included) with cash / credit / freeze figures where the API exposes them, plus a refresh button.
Press and hold the "⠿ Drag" button at the panel's top-left to move it anywhere; click outside it or press Esc to close.

## Pricing

Session spend is priced **per model** against the vendors' own published price tables (CNY per
million tokens), and is resolved vendor-first: the same model can cost different money on
different platforms.

1. built-in official tables for Volcengine Ark, DeepSeek official, Alibaba Cloud Bailian,
   Tencent TokenHub, Baidu Qianfan, Zhipu GLM and Kimi,
2. the [models.dev](https://models.dev) catalogue (USD, converted at 7.2) for anything not
   covered,
3. otherwise the pill falls back to showing tokens only.

Volcengine Ark and DeepSeek official double inside Beijing peak hours (Mon-Fri 09:00-12:00 and
14:00-18:00). Platform-appended version/date suffixes such as `-261214` or `-1214-261214` fall
back to the base model entry. Prices are per million tokens; `input` means cache-miss input,
`cacheRead` the hit price.

## Route access

Every route is admitted by the harness first: handlers call `connection.requestRejection(req)`
(`connection.admit(req)` on older builds) and answer 401/403 before touching data, so the host's
Host/Origin fence and authenticated-peer check apply to each request. The plugin adds its own
layer on top — reads require a loopback Host, and saving credentials additionally needs a
browser-issued write marker — but the adapter no longer relies on it alone.

## Permissions

Use read-only credentials. Suggested policies:

- Alibaba Cloud: RAM user with `AliyunBSSReadOnlyAccess`
- Tencent Cloud: CAM sub-user with `QcloudFinanceBillReadOnlyAccess` (or only `DescribeAccountBalance`)
- Volcengine: `BillingCenterReadOnlyAccess` (or `billing:QueryBalanceAcct`)
- Baidu AI Cloud: finance read-only
- Kimi / Zhipu: plain API key

## Security

- Credentials live in `~/.dsh/multi-balance/config.json` with mode `0600`, outside the DSH config.
- Plugin routes listen on loopback only. Reads (balance, masked tails, diagnostics) are open to local
  processes; **writes** (saving credentials) additionally require a browser-issued write marker, so a
  bare `curl` on the same machine cannot write them.
- No telemetry, no proxying, no background uploads. Requests go straight to the vendor endpoints.

## How it works

```
client.js  ── modelSelection projection ──► /status?sessionId&provider&model
            ◄── current provider + vendor + balances ──
index.js   ── resolves vendor (provider/model keywords, baseURL, session, default)
            ── calls the vendor billing API (5 min cache, ?refresh=1 bypasses)
```

- `index.js` — host half: credential store, vendor detection, signing, `/status`, `/config`, `/debug`.
- `client.js` — browser half: dock pill, details panel, settings page.
- `cordis.patch.yml` — inserts the host plugin row.

## Development

The plugin is dependency-free: the host half uses only `node:` built-ins, the browser half requires
only `react`. Install it as a `link:` dependency while iterating:

```sh
dsh plugin --profile desktop add link:D:/path/to/dsh-multi-balance
```

## License

MIT © 666su. Not affiliated with DeepSeek or any of the listed cloud providers.
