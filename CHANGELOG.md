# Changelog

## 1.8.2 — 2026-12-23

- Replaced the unreliable long-press gesture with an explicit **⠿ 拖动** drag button in the
  details-panel header. Pressing the button starts the drag immediately; moving past the
  viewport edge is clamped.
- **Panel is portalled to `document.body`** via `react-dom`'s `createPortal`. Previously the
  panel was `position: fixed` inside the composer; a transformed/scaled ancestor made it render
  off-screen and made drag coordinates drift, so the panel could not be dragged back into view.
  The portal makes fixed positioning and drag math use the real viewport.
- Click-outside / Esc close and the refresh action are unchanged.

## 1.8.1 — 2026-12-23

- **Details panel is movable.** Long-press the panel (350 ms) and drag it anywhere inside the
  viewport; the position is remembered while the plugin stays mounted.
- **Click-outside close is reliable.** Closing now listens to `pointerdown` in the capture phase,
  so other UI components calling `stopPropagation()` can no longer keep the panel open. Esc also closes.
- Clicking the refresh action no longer starts a drag.

## 1.8.0 — 2026-12-16

- **Official price tables extended** (all CNY per million tokens):
  Alibaba Cloud Bailian gains qwen4-35b-a3b, qwen3-8-2-4t-a95b, qwen3-8-27b and the third-party
  models it hosts (Kimi K3.1 Pro / K3, GLM-5.4 / 5.3, MiniMax-M4, Step-5, DeepSeek V4.1 Flash /
  V4 Pro / V4 Flash); Baidu Qianfan gains the hosted qwen3.5 family and the same third-party
  models; Kimi gets a first-party table (kimi-k3-1-pro, kimi-k3).
- DeepSeek official prices refreshed: deepseek-flash / v4-flash output ¥4, v4-pro ¥4.5 / ¥13.5.
- **Version suffixes** `-261214` and `-1214-261214` now fall back to the base model name
  instead of being reported as unpriced; the same tolerance applies to the models.dev lookup.
- **Vendor detection checks the provider first**, so a model that happens to contain another
  vendor's keyword (e.g. qwen on Baidu Qianfan) stays with its provider.
- Zero-token records no longer poison a session's "priced" state; the pill no longer repeats
  the token suffix when a model is unpriced.
## 1.7.1 — 2026-12-14

- Fix truncated values in the details panel: rows now wrap instead of being clipped, and the panel
  is capped to the viewport width with break-anywhere text.
## 1.7.0 — 2026-12-14

- **Responsive text size.** The pill and the details panel shrink their font as the window narrows
  (reference width 1100 px, floor 0.78x) and never grow on wide windows. The panel width follows the
  viewport and its position is clamped inside it, so long model names no longer run off the edge.
## 1.6.0 — 2026-12-13

- **Routes now go through the harness admission layer.** `/status`, `/config` and `/debug` call
  `connection.requestRejection(req)` (falling back to `connection.admit(req)`) before doing
  anything, so the host's Host/Origin fence and authenticated-peer check apply to every request.
  The plugin's own loopback check stays as a second layer.
- This is the fix requested in the awesome-dsh-plugin review note; the catalogue entry can drop
  its "no access check" disclosure.

## 1.5.1 — 2026-12-12

- Fix: after several restarts the usage store contains more than one session, and `/status` only
  served an exact session-id match, so the pill showed nothing. It now falls back to the session
  that produced tokens most recently.

## 1.5.0 — 2026-12-12

- **Tencent Cloud and Baidu AI Cloud price tables bundled.** 37 TokenHub models (Hy4 flash / Hy4 /
  Hy3 / hy-mt3 series / DeepSeek on Tencent …) and ERNIE-5.5-Flash, ERNIE-Light-DT, ERNIE 5.1 are
  now priced in CNY from the vendors' own billing pages.
- Coverage now: Volcengine Ark (full page), DeepSeek official, Alibaba Cloud Bailian (24 models),
  Zhipu GLM (28 models), Tencent TokenHub (37 models), Baidu Qianfan (3 flagship models).
- Kimi's price table is rendered client-side and exposes no numbers in the page text, so it still
  falls back to models.dev; everything unpriced degrades to token-only display.

## 1.4.0 — 2026-12-12

- **More official price tables.** Alibaba Cloud Bailian (24 models parsed from
  `help.aliyun.com/zh/model-studio/model-pricing`) and Zhipu GLM (28 models from
  `docs.bigmodel.cn/cn/guide/start/pricing`) are now bundled in CNY per million tokens, so
  `qwen4-max`, `glm-5.4`, `glm-5.3-flash` and friends no longer depend on a USD catalogue.
- Alibaba's context-cache discount is applied as a 10% cache-read price, as its pricing doc states.
- Still falling back to models.dev: Tencent Cloud, Baidu AI Cloud, Kimi direct and SiliconFlow,
  whose pricing pages are JavaScript-gated or require a login.

## 1.3.0 — 2026-12-12

- **Official price tables bundled.** Volcengine Ark's full model-pricing page is embedded
  (DeepSeek-V4.1-Flash / economy, DeepSeek-V4-Pro / Flash, Doubao-Seed-Evolving, 2.1 pro / lite /
  turbo, 2.0 pro / lite / mini, Character, Translation, GLM-5.4 / 5.3-Flash / 5.2, Kimi-K3.1-Pro),
  plus DeepSeek official Flash / Pro. Prices are CNY per million tokens, taken from the vendors'
  own pricing pages.
- Pricing is now resolved **per vendor and per model**, because the same model costs different
  money on different platforms (V4-Pro is ¥9/¥27 on Volcengine but ¥3/¥6 on DeepSeek official).
- Peak multiplier (×2, Beijing Mon–Fri 09–12 / 14–18) is applied from the bundled table.
- The manual price editor is gone: nothing to configure, the table is the source of truth.
  Anything not covered falls through to models.dev, and then to token-only display.

## 1.2.0 — 2026-12-12

- **Per-model pricing.** Spend is now priced model by model instead of one catalogue for everything:
  a built-in table carries the official idle prices for Volcengine Ark and DeepSeek official
  (Flash / Pro), doubled automatically inside Beijing peak hours (Mon–Fri 09–12, 14–18), and any
  model can be overridden from the settings page.
- **Price editor** in the plugin page: a JSON box keyed by `provider/model` or `model`, with
  `input` / `cacheRead` / `cacheWrite` / `output` in CNY per million tokens and an optional
  `peakMultiple`.
- Lookup order is user prices → built-in official prices → models.dev → token-only.
- The details panel now shows each model's share in CNY together with where its price came from
  (`自定义价` / `火山方舟官方价` / `DeepSeek 官方价` / `models.dev`), and whether the total was
  billed at peak or idle rates.

## 1.1.2 — 2026-12-12

- Custom-provider keywords are now editable **per vendor** (Volcengine, Alibaba Cloud, Tencent
  Cloud, Baidu AI Cloud, Kimi, Zhipu), not just for the first two. Empty means "use the built-in
  defaults".
- README screenshot replaced with an illustrative mock-up (no real balances).

## 1.1.1 — 2026-12-12

- Refresh the balance a second time 1.5 s (and 6 s) after a turn ends, so the session
  spend appears as soon as the host finishes writing usage instead of waiting for the
  60 s poll.

## 1.1.0 — 2026-12-12

- **Session spend**: the pill now shows how much the current conversation has cost, for
  every vendor, not just DeepSeek. Tokens are counted from real `llm/stream` usage and
  priced with the [models.dev](https://models.dev) catalog (USD → CNY at 7.2); sessions
  with no catalog entry fall back to showing token counts only.
- The details panel gains a "session usage" block: input / cache-read / output tokens,
  the estimate in CNY and USD, and a per-model breakdown.
- Token counters are persisted to `~/.dsh/multi-balance/usage.json` (0600), so the number
  survives a DSH restart instead of resetting to zero.

## 1.0.0 — 2026-12-11

First public release.

- Composer-dock balance pill that follows the current conversation's vendor
  (`modelSelection` projection → last request → session header → default).
- Vendors: DeepSeek official (account sign-in, no key), Volcengine Ark,
  Alibaba Cloud BSS, Tencent Cloud, Baidu AI Cloud, Kimi (Moonshot, CN with
  international fallback), Zhipu GLM coding-plan quota.
- Click-to-expand details panel with cash / credit / freeze breakdown and a
  theme-aware translucent surface.
- Settings page: per-vendor credentials, display modes (auto / pinned / all /
  off), custom-provider keyword aliases, unconfigured vendors collapsed.
- Security: credentials at `~/.dsh/multi-balance/config.json` (`0600`); loopback
  only; writes require a browser-issued marker header.
- 5-minute cache with `?refresh=1`, automatic refresh after each turn and on
  model switch.
