# Changelog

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
