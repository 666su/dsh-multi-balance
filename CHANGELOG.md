# Changelog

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
