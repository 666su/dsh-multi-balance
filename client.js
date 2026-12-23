window.__ModuleLoader__.load({
  id: "dsh-multi-balance",
  factory(require) {
    const React = require("react");
    const h = React.createElement;
    // 浮窗必须挂到 body：composer 祖先可能带 transform/zoom，position:fixed 会被困在
    // 那个坐标系里，导致 left 坐标写对了却显示到视口外（之前“拖不进来”的根因）。
    let createPortal = null;
    try {
      const ReactDOM = require("react-dom");
      if (ReactDOM && typeof ReactDOM.createPortal === "function") createPortal = ReactDOM.createPortal;
    } catch {
      createPortal = null;
    }

    const VERSION = "1.8.2";
    const STATUS_URL = "/dsh-multi-balance/status";
    const CONFIG_URL = "/dsh-multi-balance/config";
    const DEBUG_URL = "/dsh-multi-balance/debug";
    const POLL_MS = 60 * 1000;

    const PAGE_TOKEN = (typeof window !== "undefined" && window.__DSH_MULTI_BALANCE_TOKEN__) || "";

    function apiFetch(url, init) {
      const options = Object.assign({ cache: "no-store" }, init || {});
      const headers = Object.assign({}, (init && init.headers) || {});
      if (PAGE_TOKEN) headers["x-dsh-mb-token"] = PAGE_TOKEN;
      if (options.method && String(options.method).toUpperCase() !== "GET") headers["x-dsh-mb-write"] = "1";
      options.headers = headers;
      return fetch(url, options);
    }

    function clientMetadata(ctx) {
      const boot = globalThis.__DSH_BOOT__;
      const version = boot && boot.release && typeof boot.release.version === "string" ? boot.release.version : "";
      let locale = "zh-CN";
      try {
        if (ctx.locale && typeof ctx.locale.getSnapshot === "function") locale = ctx.locale.getSnapshot().active || locale;
      } catch {
        /* 未注入时退回默认区域 */
      }
      return { version: version || "0.0.0", locale, timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60 };
    }

    function sumWallets(normalWallets, bonusWallets) {
      const totals = new Map();
      const add = (wallets, part) => {
        for (const wallet of Array.isArray(wallets) ? wallets : []) {
          if (!wallet || typeof wallet.currency !== "string") continue;
          const entry = totals.get(wallet.currency) || { currency: wallet.currency, toppedUp: 0, granted: 0 };
          const value = Number(wallet.balance);
          if (Number.isFinite(value)) entry[part] += value;
          totals.set(wallet.currency, entry);
        }
      };
      add(normalWallets, "toppedUp");
      add(bonusWallets, "granted");
      const entries = [...totals.values()];
      return entries.length === 0 ? null : entries[0];
    }

    function money(amount, currencyOrUnit) {
      const value = Number(amount);
      if (currencyOrUnit === "%") return (Number.isFinite(value) ? value.toFixed(0) : amount) + "%";
      const symbol = currencyOrUnit === "USD" ? "$" : "¥";
      if (!Number.isFinite(value)) return symbol + amount;
      return symbol + value.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }

    /**
     * 视口字号缩放：以 1100px 为基准，窗口变窄时按比例缩小字号（下限 0.78），
     * 变宽时不放大，保持原字号。
     */
    function useViewportScale() {
      const readWidth = () => (typeof window === "undefined" || !window.innerWidth ? 1100 : window.innerWidth);
      const [width, setWidth] = React.useState(readWidth);
      React.useEffect(() => {
        const onResize = () => setWidth(readWidth());
        window.addEventListener("resize", onResize);
        return () => window.removeEventListener("resize", onResize);
      }, []);
      const scale = Math.min(1, Math.max(0.78, width / 1100));
      return { scale, width };
    }

    /** 12.3k / 1.2M 这种易读的 token 数。 */
    function fmtTokens(n) {
      const value = Number(n) || 0;
      if (value >= 1e6) return (value / 1e6).toFixed(2) + "M";
      if (value >= 1e3) return (value / 1e3).toFixed(1) + "k";
      return String(value);
    }

    /** 本会话花费：有价目就显示人民币估算，没有就退回 token 数。 */
    function spendText(spend) {
      if (!spend || !spend.tokens || !spend.tokens.total) return null;
      if (spend.priced) return "≈¥" + Number(spend.cny || 0).toFixed(2);
      return fmtTokens(spend.tokens.total) + " tok";
    }

    /** 把各家 detail 里的金额字段整理成"标签: 数值"行，最多 6 行。 */
    function detailRows(provider) {
      const d = (provider && provider.detail) || {};
      const rows = [];
      const push = (label, value) => {
        if (value === undefined || value === null || value === "") return;
        const num = Number(value);
        const text = Number.isFinite(num) ? String(num) : String(value);
        if (rows.length < 6) rows.push([label, text]);
      };
      switch (provider.id) {
        case "ark":
          push("可用", d.available); push("现金", d.cash); push("冻结", d.freeze);
          break;
        case "aliyun":
          push("可用额度", d.available); push("现金", d.cash); push("信控", d.credit);
          break;
        case "tencent":
          push("余额（分）", d.balanceFen); push("真实余额（分）", d.realBalanceFen);
          break;
        case "baidu":
          push("现金余额", d.cashBalance);
          break;
        case "kimi":
          push("可用", d.available_balance); push("代金券", d.voucher_balance); push("现金", d.cash_balance);
          break;
        case "zhipu":
          push("套餐用量", d.percentage === undefined ? undefined : d.percentage + "%");
          break;
        default:
          for (const [key, value] of Object.entries(d)) {
            if (typeof value === "object") continue;
            push(key, value);
          }
      }
      return rows;
    }

    /* DeepSeek 计费时段（北京时间 9-12 / 14-18，周末全天谷时） */
    const PEAK_WINDOWS = [[9 * 60, 12 * 60], [14 * 60, 18 * 60]];
    function peakNow(ms) {
      const d = new Date(ms + 8 * 3600 * 1000);
      const weekday = d.getUTCDay();
      if (weekday === 0 || weekday === 6) return false;
      const minute = d.getUTCHours() * 60 + d.getUTCMinutes();
      return PEAK_WINDOWS.some(([from, to]) => minute >= from && minute < to);
    }

    function costOf(raw) {
      if (!raw || !Number.isFinite(Number(raw.cost))) return null;
      const extra = Number.isFinite(Number(raw.serviceCost)) ? Number(raw.serviceCost) : 0;
      return Number(raw.cost) + extra;
    }

    function costText(amount) {
      if (!Number.isFinite(amount)) return "";
      if (amount === 0) return "¥0.00";
      return amount >= 1 ? "¥" + amount.toFixed(2) : "¥" + amount.toFixed(4);
    }

    function beacon(payload) {
      try {
        void apiFetch(DEBUG_URL, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
          keepalive: true,
        }).catch(() => {});
      } catch {
        /* 忽略 */
      }
    }

    async function readHostStatus(refresh, sessionId, selection) {
      const params = [];
      if (refresh) params.push("refresh=1");
      if (sessionId) params.push("sessionId=" + encodeURIComponent(sessionId));
      if (selection && selection.provider) {
        params.push("provider=" + encodeURIComponent(selection.provider));
        if (selection.model) params.push("model=" + encodeURIComponent(selection.model));
      }
      const res = await apiFetch(STATUS_URL + (params.length ? "?" + params.join("&") : ""));
      if (!res.ok) throw new Error("HTTP " + res.status);
      return res.json();
    }

    function createBar(ctx) {
      return function MultiBalanceBar(props) {
        const sessionId = props && props.sessionId ? String(props.sessionId) : "";
        const [host, setHost] = React.useState(null);
        const [deepseek, setDeepseek] = React.useState(null);
        const [busy, setBusy] = React.useState(false);
        const [accountState, setAccountState] = React.useState("absent");
        const [open, setOpen] = React.useState(false);
        // pos: 首次打开时是 { left, bottom }（贴在余额条上方）；长按拖动后变成 { left, top }。
        const [pos, setPos] = React.useState(null);
        const [dragging, setDragging] = React.useState(false);
        const panelRef = React.useRef(null);
        const barRef = React.useRef(null);
        const dragRef = React.useRef(null);
        const alive = React.useRef(true);
        const sidRef = React.useRef(sessionId);
        sidRef.current = sessionId;
        const project = typeof props.useProjection === "function" ? props.useProjection : null;
        const useSessionSafe = typeof props.useSession === "function" ? props.useSession : null;
        const running = useSessionSafe ? useSessionSafe((snap) => (snap ? snap.running : undefined)) : undefined;
        // 注意：project() 是 hook，必须每帧无条件调用
        let sessionCostReading = null;
        try {
          if (project) sessionCostReading = costOf(project("sessionCost"));
        } catch {
          sessionCostReading = null;
        }
        let selectionReading = null;
        try {
          if (project) selectionReading = project("modelSelection");
        } catch {
          selectionReading = null;
        }
        const picked = selectionReading && (selectionReading.next || selectionReading.lastUsed);
        const pickedProvider = picked && picked.provider ? String(picked.provider) : "";
        const pickedModel = picked && picked.model ? String(picked.model) : "";
        const wantProvider = pickedProvider;
        const wantModel = pickedModel;
        const lastWant = React.useRef("");
        const wasRunning = React.useRef(running);
        const lastRenderSig = React.useRef("");
        const lastRenderAt = React.useRef(0);

        const load = React.useCallback(async (refresh) => {
          setBusy(true);
          let wallet = null;
          let accountStateNow = "absent";
          let accountError = null;
          for (let attempt = 0; attempt < 3 && alive.current; attempt += 1) {
            try {
              const result = await ctx.remote.account.getBalance(clientMetadata(ctx));
              if (result && result.ok && result.value && result.value.status === "ready") {
                wallet = sumWallets(result.value.value, result.value.bonusWallets);
                accountStateNow = "ready";
                break;
              }
              accountStateNow = "absent";
            } catch (error) {
              accountStateNow = "error";
              accountError = error && error.message ? error.message : String(error);
            }
            if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 1500 * (attempt + 1)));
          }
          if (!alive.current) return;
          setDeepseek(wallet);
          setAccountState(accountStateNow);
          beacon({ stage: "account", state: accountStateNow, hasWallet: Boolean(wallet), error: accountError });
          try {
            const status = await readHostStatus(Boolean(refresh), sidRef.current, {
              provider: lastWant.current.split("|")[0],
              model: lastWant.current.split("|")[1],
            });
            if (alive.current) setHost(status);
            beacon({
              stage: "host",
              ok: Boolean(status && status.ok),
              providers: status && Array.isArray(status.providers) ? status.providers.filter((item) => item.configured).map((item) => item.id + ":" + (item.ok ? "ok" : item.error || "err")).join(",") : "",
              current: status && status.current ? status.current.provider + "/" + status.current.vendor : "",
              pin: status && status.config ? status.config.pin : "",
            });
          } catch (error) {
            if (alive.current) setHost(null);
            beacon({ stage: "host", ok: false, error: error && error.message ? error.message : String(error) });
          } finally {
            if (alive.current) setBusy(false);
          }
        }, []);

        React.useEffect(() => {
          beacon({
            stage: "mount",
            pluginVersion: VERSION,
            hasProjection: typeof props.useProjection,
            hasSession: typeof props.useSession,
            hasSessionId: Boolean(sessionId),
            hasPageToken: Boolean(PAGE_TOKEN),
          });
          alive.current = true;
          void load(false);
          const timer = setInterval(() => void load(false), POLL_MS);
          return () => {
            alive.current = false;
            clearInterval(timer);
          };
        }, [load]);

        React.useEffect(() => {
          if (sessionId) void load(true);
        }, [sessionId, load]);

        React.useEffect(() => {
          // 回合刚结束时宿主可能还没写完 usage，补刷两次兜住这个时序差
          if (wasRunning.current === true && running === false) {
            void load(true);
            const t1 = setTimeout(() => void load(true), 1500);
            const t2 = setTimeout(() => void load(true), 6000);
            wasRunning.current = running;
            return () => {
              clearTimeout(t1);
              clearTimeout(t2);
            };
          }
          wasRunning.current = running;
          return undefined;
        }, [running, load]);

        React.useEffect(() => {
          const want = wantProvider + "|" + wantModel;
          if (want === "|" || want === lastWant.current) return;
          lastWant.current = want;
          void load(true);
        }, [wantProvider, wantModel, load]);

        const { scale, width: viewportWidth } = useViewportScale();
        const panelWidth = Math.min(320, Math.max(240, viewportWidth - 24));
        const panelFont = Math.round(12 * scale * 10) / 10;

        const config = (host && host.config) || {};
        const pin = config.pin || "auto";
        const vendor = host && host.current ? host.current.vendor : null;

        const showProvider = (id) => {
          if (pin === "off") return false;
          if (pin === "all") return true;
          if (pin !== "auto") return pin === id;
          if (vendor === null || vendor === undefined) return true;
          return vendor === id;
        };
        const showDeepseek = Boolean(config.showDeepSeek) && (pin === "all" || vendor === "deepseek");

        const parts = [];
        if (showDeepseek && deepseek && Number.isFinite(Number(deepseek.toppedUp) + Number(deepseek.granted))) {
          const total = Number(deepseek.toppedUp) + Number(deepseek.granted);
          parts.push(
            h("span", { key: "deepseek", title: "DeepSeek 账号余额（含赠送）" }, [
              h("span", { key: "dot", style: { color: "var(--dsw-alias-state-business-primary, #4176e6)", marginRight: 4 } }, "●"),
              "DeepSeek " + money(total, deepseek.currency),
            ]),
          );
        }

        for (const provider of (host && host.providers) || []) {
          if (!provider.configured) continue;
          if (!showProvider(provider.id)) continue;
          if (provider.unsupported) {
            parts.push(h("span", { key: provider.id, title: provider.unsupported, style: { opacity: 0.6 } },
              provider.label + " 不支持查询"));
            continue;
          }
          if (provider.ok) {
            const unit = provider.unit || provider.currency;
            parts.push(
              h("span", { key: provider.id, title: provider.label + " 账户余额" }, [
                h("span", { key: "dot", style: { color: "#0aa06e", marginRight: 4 } }, "●"),
                provider.label + (unit === "%" ? " 已用 " : " ") + money(provider.amount, unit),
              ]),
            );
          } else {
            parts.push(
              h("span", {
                key: provider.id,
                title: provider.label + "：" + (provider.errorZh || "读取失败") + (provider.error ? "\n原始错误：" + provider.error : ""),
                style: { color: "var(--dsw-alias-label-error, #d14343)" },
              }, provider.label + " 读取失败"),
            );
          }
        }

        const spend = host && host.spend ? host.spend : null;
        const tokSuffix = spend && spend.tokens ? " · " + fmtTokens(spend.tokens.total) + " tok" : "";
        if (vendor === "deepseek" && sessionCostReading !== null) {
          const peak = peakNow(Date.now());
          parts.push(h("span", { key: "cost", title: "本会话花费（DeepSeek 逐请求计价）" }, (peak ? "峰时" : "谷时") + " · 本次 " + costText(sessionCostReading) + tokSuffix));
        } else {
          const label = spendText(spend);
          if (label) {
            // 未命中价目时 spendText 已经返回 "N tok"，不能再拼一次总数，否则会显示成 "N tok · N tok"
            const tail = spend.priced && spend.tokens ? " · " + fmtTokens(spend.tokens.total) + " tok" : "";
            parts.push(h("span", {
              key: "cost",
              title: "本会话估算：" + (spend.priced ? "$" + Number(spend.usd || 0).toFixed(4) + "（按 models.dev 价目 × 实际 token）" : "该模型不在价目表内，仅显示 token 数"),
            }, "本次 " + label + tail));
          }
        }

        const partsSig = parts.map((item) => item && item.key).filter(Boolean).join(",");
        const renderSig = partsSig + "|" + (host ? "h" : "-") + "|" + accountState;
        const nowMs = Date.now();
        if (renderSig !== lastRenderSig.current) {
          lastRenderSig.current = renderSig;
          lastRenderAt.current = nowMs;
          beacon({ stage: "render", version: VERSION, parts: partsSig, hasHost: Boolean(host), accountState });
        }

        if (parts.length === 0) {
          let fallback = null;
          if (host === null) fallback = "余额 --";
          else if (showDeepseek && accountState !== "ready") fallback = "DeepSeek 余额 --";
          if (fallback === null) return null;
          parts.push(h("span", { key: "fallback", title: "余额暂不可用，点击重试", style: { opacity: 0.6 } }, fallback));
        }

        const tipParts = ["点击刷新余额"];
        if (host && host.current && host.current.provider) {
          tipParts.push("当前厂商：" + host.current.provider);
          if (host.current.model) tipParts.push("模型：" + host.current.model);
          tipParts.push("判定：" + (host.current.vendor || "未匹配"));
        } else {
          tipParts.push("当前厂商未知（可在插件页固定显示某一家）");
        }

        const toggle = (event) => {
          if (!pos) {
            const rect = event.currentTarget.getBoundingClientRect();
            setPos({ left: rect.left, bottom: window.innerHeight - rect.top + 8 });
          }
          setOpen((value) => !value);
          void load(true);
        };

        React.useEffect(() => {
          if (!open) return undefined;
          // 用捕获阶段的 pointerdown，别的组件 stopPropagation 也挡不住关闭。
          const onPointerDown = (event) => {
            const target = event.target;
            if (panelRef.current && target && panelRef.current.contains(target)) return;
            if (barRef.current && target && barRef.current.contains(target)) return;
            setOpen(false);
          };
          const onKeyDown = (event) => {
            if (event.key === "Escape") setOpen(false);
          };
          document.addEventListener("pointerdown", onPointerDown, true);
          document.addEventListener("keydown", onKeyDown);
          return () => {
            document.removeEventListener("pointerdown", onPointerDown, true);
            document.removeEventListener("keydown", onKeyDown);
          };
        }, [open]);

        // 拖动按钮：按下即进入拖动（不再依赖长按）。
        const onHandlePointerDown = (event) => {
          if (event.pointerType === "mouse" && event.button !== 0) return;
          event.preventDefault();
          event.stopPropagation();
          const panel = panelRef.current;
          if (!panel || dragRef.current) return;
          const rect = panel.getBoundingClientRect();
          const drag = {
            pointerId: event.pointerId,
            startX: event.clientX,
            startY: event.clientY,
            left: rect.left,
            top: rect.top,
            width: rect.width,
            height: rect.height,
          };
          const remove = () => {
            window.removeEventListener("pointermove", onMove, true);
            window.removeEventListener("pointerup", onUp, true);
            window.removeEventListener("pointercancel", onUp, true);
          };
          const finish = () => {
            remove();
            if (dragRef.current === drag) dragRef.current = null;
            setDragging(false);
          };
          function onMove(ev) {
            if (ev.pointerId !== drag.pointerId) return;
            ev.preventDefault();
            const maxLeft = Math.max(8, window.innerWidth - drag.width - 8);
            const maxTop = Math.max(8, window.innerHeight - drag.height - 8);
            setPos({
              left: Math.max(8, Math.min(drag.left + ev.clientX - drag.startX, maxLeft)),
              top: Math.max(8, Math.min(drag.top + ev.clientY - drag.startY, maxTop)),
            });
          }
          function onUp(ev) {
            if (ev.pointerId !== drag.pointerId) return;
            finish();
          }
          window.addEventListener("pointermove", onMove, true);
          window.addEventListener("pointerup", onUp, true);
          window.addEventListener("pointercancel", onUp, true);
          dragRef.current = drag;
          setDragging(true);
          setPos({ left: drag.left, top: drag.top });
        };

        const panelRows = [];
        {
          // DeepSeek 官方：余额来自账号接口（前端直连），不在宿主的厂商列表里
          const wallet = deepseek;
          const total = wallet ? Number(wallet.toppedUp) + Number(wallet.granted) : null;
          panelRows.push(
            h("div", { key: "deepseek", style: { display: "grid", gap: 2, padding: "4px 0" } }, [
              h("div", { key: "h", style: { display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" } }, [
                h("span", { key: "l", style: { fontWeight: 600 } }, "DeepSeek 官方"),
                h("span", {
                  key: "v",
                  style: { color: total !== null ? "#0aa06e" : "var(--dsw-alias-label-error, #d14343)" },
                }, total !== null ? money(total, wallet.currency) : accountState === "error" ? "账号接口报错" : "不可用"),
              ]),
              wallet
                ? h("div", { key: "d", style: { display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", opacity: 0.65 } }, [
                    h("span", { key: "l" }, "充值 / 赠送"),
                    h("span", { key: "v" }, money(wallet.toppedUp, wallet.currency) + " / " + money(wallet.granted, wallet.currency)),
                  ])
                : null,
            ]),
          );
        }
        for (const provider of (host && host.providers) || []) {
          if (!provider.configured) continue;
          if (provider.unsupported) {
            panelRows.push(h("div", { key: provider.id + "-u", style: { opacity: 0.6 } }, provider.label + "：不支持查询"));
            continue;
          }
          const unit = provider.unit || provider.currency;
          panelRows.push(
            h("div", { key: provider.id, style: { display: "grid", gap: 2, padding: "4px 0" } }, [
              h("div", { key: "h", style: { display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" } }, [
                h("span", { key: "l", style: { fontWeight: 600 } }, provider.label),
                h("span", { key: "v", style: { color: provider.ok ? "#0aa06e" : "var(--dsw-alias-label-error, #d14343)" } },
                  provider.ok ? money(provider.amount, unit) : (provider.errorZh || "读取失败")),
              ]),
              ...detailRows(provider).map(([label, value]) =>
                h("div", { key: label, style: { display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", opacity: 0.65 } }, [
                  h("span", { key: "l" }, label),
                  h("span", { key: "v" }, value + (unit !== "%" ? "" : "")),
                ]),
              ),
            ]),
          );
        }

        const clampToViewport = (value, min, max) => Math.min(max, Math.max(min, value));
        const maxPanelLeft = Math.max(8, window.innerWidth - panelWidth - 8);
        const panelPos = !pos
          ? { left: 8, bottom: 60 }
          : pos.top !== undefined
            ? {
                left: clampToViewport(pos.left, 8, maxPanelLeft),
                top: clampToViewport(pos.top, 8, Math.max(8, window.innerHeight - 80)),
              }
            : { left: clampToViewport(pos.left, 8, maxPanelLeft), bottom: Math.max(8, pos.bottom) };

        const panelNode = open
          ? h("div", {
              key: "panel",
              ref: panelRef,
              onClick: (event) => event.stopPropagation(),
              title: "点「⠿ 拖动」按住可移动浮窗 · 点击别处或按 Esc 关闭",
              style: {
                position: "fixed",
                ...panelPos,
                zIndex: 9999,
                width: panelWidth,
                maxHeight: Math.max(220, Math.round(320 * scale)),
                overflowY: "auto",
                padding: Math.round(10 * scale) + "px " + Math.round(12 * scale) + "px",
                borderRadius: 10,
                fontSize: panelFont,
                lineHeight: Math.round(18 * scale) + "px",
                background: "color-mix(in srgb, currentColor 9%, transparent)",
                backdropFilter: "blur(14px) saturate(140%)",
                WebkitBackdropFilter: "blur(14px) saturate(140%)",
                color: "var(--dsw-alias-label-primary, inherit)",
                border: "1px solid color-mix(in srgb, currentColor 18%, transparent)",
                boxShadow: "0 10px 28px rgba(0,0,0,.18)",
                whiteSpace: "normal",
                maxWidth: "calc(100vw - 16px)",
                overflowWrap: "anywhere",
                wordBreak: "break-word",
                textAlign: "left",
                cursor: dragging ? "grabbing" : "default",
                userSelect: dragging ? "none" : "auto",
                WebkitUserSelect: dragging ? "none" : "auto",
                touchAction: dragging ? "none" : "auto",
              },
            }, [
              h("div", { key: "title", style: { display: "flex", justifyContent: "space-between", marginBottom: 6 } }, [
                h("span", { key: "tl", style: { display: "inline-flex", alignItems: "center", gap: 6 } }, [
                  h("button", {
                    key: "grip",
                    type: "button",
                    title: "按住拖动浮窗",
                    "aria-label": "按住拖动浮窗",
                    onPointerDown: onHandlePointerDown,
                    onClick: (event) => event.preventDefault(),
                    style: {
                      display: "inline-flex", alignItems: "center", gap: 3,
                      padding: "0 4px", margin: 0,
                      border: "1px solid color-mix(in srgb, currentColor 22%, transparent)",
                      borderRadius: 5, background: "transparent", color: "inherit",
                      font: "inherit", fontSize: Math.max(10, panelFont - 1),
                      lineHeight: Math.max(14, Math.round(16 * scale)) + "px",
                      opacity: dragging ? 0.9 : 0.6,
                      cursor: dragging ? "grabbing" : "grab",
                      userSelect: "none", WebkitUserSelect: "none", touchAction: "none",
                    },
                  }, dragging ? "⠿ 拖动中" : "⠿ 拖动"),
                  h("span", { key: "t", style: { fontWeight: 600 } }, "余额明细"),
                ]),
                h("span", {
                  key: "refresh",
                  "data-mb-nodrag": "1",
                  style: { color: "var(--dsw-alias-state-business-primary, #4176e6)", cursor: "pointer" },
                  onClick: () => void load(true),
                }, busy ? "刷新中…" : "刷新"),
              ]),
              host && host.current && host.current.provider
                ? h("div", { key: "cur", style: { opacity: 0.6, marginBottom: 4 } },
                    "当前：" + host.current.provider + (host.current.model ? " / " + host.current.model : "") + " → " + (host.current.vendor || "未匹配"))
                : null,
              (host && host.spend)
                ? h("div", { key: "spend", style: { marginTop: 6, paddingTop: 6, borderTop: "1px solid color-mix(in srgb, currentColor 15%, transparent)", display: "grid", gap: 2 } }, [
                    h("div", { key: "h", style: { display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" } }, [
                      h("span", { key: "l", style: { fontWeight: 600 } }, "本会话用量"),
                      h("span", { key: "v", style: { color: host.spend.priced ? "#0aa06e" : "inherit" } },
                        host.spend.priced ? "¥" + Number(host.spend.cny || 0).toFixed(3) + (host.spend.peak ? "（高峰价）" : "（空闲价）") : fmtTokens(host.spend.tokens.total) + " tok"),
                    ]),
                    h("div", { key: "t", style: { display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", opacity: 0.65 } }, [
                      h("span", { key: "l" }, "输入 / 缓存读 / 输出"),
                      h("span", { key: "v" },
                        fmtTokens(host.spend.tokens.input) + " / " + fmtTokens(host.spend.tokens.cacheRead) + " / " + fmtTokens(host.spend.tokens.output)),
                    ]),
                    ...(host.spend.models || []).map((row) =>
                      h("div", { key: "m-" + row.provider + "-" + row.model, style: { display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", opacity: 0.6 } }, [
                        h("span", { key: "l" }, row.model),
                        h("span", { key: "v" }, row.cny === null || row.cny === undefined
                          ? fmtTokens(row.tokens) + " tok"
                          : "¥" + Number(row.cny).toFixed(4) + (row.source ? " · " + row.source : "")),
                      ]),
                    ),
                  ])
                : null,
              ...panelRows,
            ])
          : null;
        const panel = panelNode && createPortal && typeof document !== "undefined" && document.body
          ? createPortal(panelNode, document.body)
          : panelNode;

        return h("div", { key: "wrap", style: { position: "relative", display: "inline-block" } }, [
          h("div", {
            key: "bar",
            ref: barRef,
            role: "status",
            title: tipParts.join(" · ") + " · 点击看明细",
            onClick: toggle,
            style: {
              display: "flex", alignItems: "center", gap: Math.round(14 * scale), fontSize: Math.round(12 * scale * 10) / 10, lineHeight: Math.round(18 * scale) + "px",
              opacity: busy ? 0.55 : 0.78, cursor: "pointer", userSelect: "none", whiteSpace: "nowrap",
            },
          }, parts),
          panel,
        ]);
      };
    }

    function createSettings(ctx) {
      return function MultiBalanceSettings() {
        const [form, setForm] = React.useState({});
        const [aliases, setAliases] = React.useState({});
        const [masked, setMasked] = React.useState(null);
        const [providers, setProviders] = React.useState([]);
        const [current, setCurrent] = React.useState(null);
        const [state, setState] = React.useState("idle");
        const [message, setMessage] = React.useState("");
        const [loadError, setLoadError] = React.useState("");
        const [showAll, setShowAll] = React.useState(false);

        const reload = React.useCallback(async (refresh) => {
          try {
            const status = await readHostStatus(Boolean(refresh), null);
            setMasked(status.config);
            setProviders(status.providers || []);
            setCurrent(status.current || null);
            setAliases((status.config && status.config.aliases) || {});
          } catch (error) {
            const text = error && error.message ? error.message : String(error);
            setMessage(text);
            setLoadError(text);
          }
        }, []);

        React.useEffect(() => { void reload(false); }, [reload]);

        const setField = (providerId, key) => (event) => {
          const value = event.target.value;
          setForm((prev) => {
            const next = Object.assign({}, prev);
            next[providerId] = Object.assign({}, next[providerId] || {}, { [key]: value });
            return next;
          });
        };

        const save = async (patch) => {
          setState("saving");
          setMessage("");
          try {
            const res = await apiFetch(CONFIG_URL, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(patch),
            });
            const json = await res.json();
            if (!res.ok || !json.ok) throw new Error(json.error || "HTTP " + res.status);
            setMasked(json.config);
            setState("saved");
            await reload(true);
          } catch (error) {
            setState("error");
            setMessage(error && error.message ? error.message : String(error));
          }
        };

        const submit = async (event) => {
          event.preventDefault();
          const patch = { aliases };
          for (const [providerId, fields] of Object.entries(form)) patch[providerId] = fields;
          await save(patch);
          setForm({});
        };

        const fieldInput = (provider, field) =>
          h("input", {
            key: provider.id + "." + field.key,
            type: "password",
            autoComplete: "off",
            spellCheck: false,
            value: (form[provider.id] && form[provider.id][field.key]) || "",
            placeholder: field.tail ? "已配置 " + field.tail + "（留空不修改）" : field.label,
            onChange: setField(provider.id, field.key),
            style: {
              width: 300, height: 30, padding: "0 8px", borderRadius: 6,
              border: "1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.4))",
              background: "var(--dsw-alias-bg-l1, transparent)", color: "inherit", font: "inherit",
            },
          });

        const statusLine = (provider) => {
          if (provider.unsupported) return h("div", { style: { fontSize: 12, opacity: 0.6 } }, "不支持：" + provider.unsupported);
          if (!provider.configured) return h("div", { style: { fontSize: 12, opacity: 0.6 } }, "未配置");
          if (provider.ok) {
            const unit = provider.unit || provider.currency;
            return h("div", { style: { fontSize: 12, color: "#0aa06e" } },
              (unit === "%" ? "套餐已用 " : "余额 ") + money(provider.amount, unit));
          }
          return h("div", { style: { fontSize: 12, color: "var(--dsw-alias-label-error, #d14343)" } },
            (provider.errorZh || "读取失败") + (provider.error ? "（" + provider.error + "）" : ""));
        };

        const pin = (masked && masked.pin) || "auto";
        const currentLabel = current && (current.provider || current.model)
          ? (current.provider || "?") + (current.model ? " / " + current.model : "") + "  →  " + (current.vendor || "未匹配") + "（来源：" + (current.source === "stream" ? "最近一次请求" : current.source === "session" ? "会话请求头" : "全局默认") + "）"
          : "未知（可在下面固定显示某一家）";

        const pinOption = (value, label) =>
          h("label", { key: value, style: { fontSize: 13, display: "flex", gap: 8, alignItems: "center" } }, [
            h("input", { key: "r", type: "radio", name: "pin", checked: pin === value, onChange: () => void save({ pin: value }) }),
            label,
          ]);

        return h("form", { onSubmit: submit, style: { display: "grid", gap: 14, maxWidth: 700 } }, [
          h("p", { key: "hint", style: { margin: 0, fontSize: 12, opacity: 0.65 } },
            "输入框下方只显示「当前会话所用厂商」的余额。DeepSeek 走账号登录无需填写；其它家需要各自的凭证（云账号 AK/SK 或 API Key）。凭证保存在 ~/.dsh/multi-balance/config.json（0600）。"),
          h("div", { key: "mode", style: { display: "grid", gap: 6, padding: "10px 12px", border: "1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.35))", borderRadius: 8 } }, [
            h("div", { key: "t", style: { fontWeight: 600 } }, "显示哪一家"),
            pinOption("auto", "自动：跟随当前会话所用厂商"),
            ...providers.filter((p) => p.configured && !p.unsupported).map((p) => pinOption(p.id, "固定显示 " + p.label)),
            pinOption("all", "全部已配置厂商都显示"),
            pinOption("off", "关闭底部显示"),
            h("label", { key: "d1", style: { fontSize: 13, display: "flex", gap: 8, alignItems: "center" } }, [
              h("input", { key: "c1", type: "checkbox", checked: Boolean(masked && masked.showDeepSeek), onChange: (e) => void save({ showDeepSeek: e.target.checked }) }),
              "同时显示 DeepSeek 账号余额（不勾选则 DeepSeek 会话也由本插件显示，因为旧胶囊已停用）",
            ]),
            h("div", { key: "cur", style: { fontSize: 12, opacity: 0.7 } }, "当前模型： " + currentLabel),
          ]),
          h("div", { key: "alias", style: { display: "grid", gap: 8, padding: "10px 12px", border: "1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.35))", borderRadius: 8 } }, [
            h("div", { key: "t", style: { fontWeight: 600 } }, "自定义厂商识别（自动模式用）"),
            h("div", { key: "h", style: { fontSize: 12, opacity: 0.65 } },
              "用自定义 provider 时（DSH 里没有对应厂商选项），把 provider id 或模型名关键字填进来，命中即视为该厂商。多个用逗号分隔。"),
            ...providers.map((provider) =>
              h("div", { key: "alias-" + provider.id, style: { display: "grid", gap: 4 } }, [
                h("div", { key: "l", style: { fontSize: 12 } },
                  provider.label + " 关键字" + (provider.defaultAliases ? "（默认 " + provider.defaultAliases + "）" : "")),
                h("input", {
                  key: "i", type: "text",
                  value: (aliases && aliases[provider.id]) || "",
                  placeholder: provider.defaultAliases ? "留空使用默认；例如 my-" + provider.id + "-provider" : "例如 my-provider",
                  onChange: (e) => {
                    const value = e.target.value;
                    setAliases((prev) => Object.assign({}, prev, { [provider.id]: value }));
                  },
                  style: { width: 400, height: 28, padding: "0 8px", borderRadius: 6, border: "1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.4))", background: "var(--dsw-alias-bg-l1, transparent)", color: "inherit", font: "inherit", fontSize: 12 },
                }),
              ]),
            ),
          ]),
          providers.length === 0
            ? h("div", { key: "empty", style: { fontSize: 12, color: "var(--dsw-alias-label-error, #d14343)" } },
                "未能读取厂商列表" + (loadError ? "：" + loadError : "（接口没有返回数据）"))
            : null,
          (() => {
            const usable = providers.filter((p) => p.configured && !p.unsupported);
            const rest = providers.filter((p) => !p.configured || p.unsupported);
            const shown = showAll ? providers : usable;
            return [
              ...shown.map((provider) =>
                h("div", { key: provider.id, style: { display: "grid", gap: 8 } }, [
                  h("div", { key: "t", style: { fontWeight: 600 } }, provider.label),
                  ...((provider.fields || []).map((field) => fieldInput(provider, field))),
                  h("div", { key: "s" }, statusLine(provider)),
                ]),
              ),
              rest.length > 0
                ? h("label", { key: "toggle-rest", style: { fontSize: 12, opacity: 0.65, display: "flex", gap: 8, alignItems: "center" } }, [
                    h("input", { key: "c", type: "checkbox", checked: showAll, onChange: (e) => setShowAll(e.target.checked) }),
                    (showAll ? "收起" : "显示") + "其余 " + rest.length + " 家（未配置 / 不支持）",
                  ])
                : null,
            ];
          })(),
          h("div", { key: "actions", style: { display: "flex", alignItems: "center", gap: 12 } }, [
            h("button", { key: "save", type: "submit", disabled: state === "saving", style: { height: 30, padding: "0 16px", borderRadius: 6, border: 0, cursor: "pointer", background: "var(--dsw-alias-state-business-primary, #4176e6)", color: "#fff", font: "inherit", fontSize: 13 } },
              state === "saving" ? "保存中…" : "保存并刷新"),
            h("button", { key: "refresh", type: "button", onClick: () => void reload(true), style: { height: 30, padding: "0 12px", borderRadius: 6, cursor: "pointer", font: "inherit", fontSize: 13 } }, "刷新读数"),
            state === "saved" ? h("span", { key: "ok", style: { fontSize: 12, opacity: 0.7 } }, "已保存") : null,
            state === "error" ? h("span", { key: "err", style: { fontSize: 12, color: "var(--dsw-alias-label-error, #d14343)" } }, message) : null,
          ]),
          h("p", { key: "notice", style: { margin: 0, fontSize: 12, opacity: 0.6 } },
            "建议都用只读凭证：阿里云 AliyunBSSReadOnlyAccess；腾讯云 QcloudFinanceReadOnlyAccess（或只给 DescribeAccountBalance）；火山 BillingCenterReadOnlyAccess；百度智能云财务只读；Kimi / 硅基流动 / 智谱用 API Key。"),
        ]);
      };
    }

    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("error", (event) => {
        try {
          beacon({ stage: "error", message: String(event && event.message), where: String(event && event.filename) + ":" + String(event && event.lineno) });
        } catch {
          /* 忽略 */
        }
      });
      window.addEventListener("unhandledrejection", (event) => {
        try {
          const reason = event && event.reason;
          beacon({ stage: "rejection", message: reason && reason.message ? reason.message : String(reason) });
        } catch {
          /* 忽略 */
        }
      });
    }

    return {
      inject: ["slots", "remote", "remote.account", "locale"],
      apply(ctx) {
        ctx.slots.inject("conversation.composer.dock", () =>
          ctx.slots.register({ name: "conversation.composer.dock", id: "multi-balance", order: 3 }, createBar(ctx)),
        );
        ctx.slots.inject("plugins.bundle.config", () =>
          ctx.slots.register({ name: "plugins.bundle.config", key: "dsh-multi-balance" }, createSettings(ctx)),
        );
      },
    };
  },
});
