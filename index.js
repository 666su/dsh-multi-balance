/**
 * dsh-multi-balance — host half（v0.10.0）
 *
 * 在输入框下方显示「当前会话所用厂商」的账户余额。
 *
 * 支持：DeepSeek（账号体系，浏览器端直连）、火山方舟、阿里云、腾讯云、百度智能云、
 * Kimi（Moonshot）、硅基流动、智谱 GLM。
 *
 * 路由鉴权：宿主启动时生成一次性 token，通过 index.html 注入到浏览器
 * （window.__DSH_MULTI_BALANCE_TOKEN__），所有接口都要求该 token；
 * 这样本机其它进程即使能访问 127.0.0.1 也读不到余额、更写不了凭证。
 */
import { createHash, createHmac, randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const inject = ["webServer"];

const CONFIG_DIR = join(homedir(), ".dsh", "multi-balance");
const CONFIG_FILE = join(CONFIG_DIR, "config.json");
const CACHE_TTL_MS = 5 * 60 * 1000;
const TOKEN_ENV_KEY = "__DSH_MULTI_BALANCE_TOKEN__";
const ROUTE_TOKEN = randomUUID();
const cache = new Map();
const debugLog = [];
const seenBySession = new Map();
let lastSeen = null;

// ── 基础工具 ──────────────────────────────────────────────
function sha256hex(data) {
  return createHash("sha256").update(data, "utf8").digest("hex");
}

function hmacSha256(key, data) {
  return createHmac("sha256", key).update(data, "utf8").digest();
}

function hmacSha256hex(key, data) {
  return createHmac("sha256", key).update(data, "utf8").digest("hex");
}

function toNum(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(String(value).replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}

function maskTail(value) {
  if (typeof value !== "string" || value === "") return "";
  return value.length <= 4 ? "****" : "****" + value.slice(-4);
}

function recordDebug(entry) {
  debugLog.push(Object.assign({ at: Date.now() }, entry));
  if (debugLog.length > 200) debugLog.shift();
}

// ── 配置读写 ──────────────────────────────────────────────
function loadConfig() {
  try {
    const raw = JSON.parse(readFileSync(CONFIG_FILE, "utf8"));
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

function saveConfig(next) {
  mkdirSync(CONFIG_DIR, { recursive: true });
  writeFileSync(CONFIG_FILE, JSON.stringify(next, undefined, 2) + "\n", { mode: 0o600 });
  try {
    chmodSync(CONFIG_FILE, 0o600);
  } catch {
    /* Windows 上 chmod 语义有限，忽略 */
  }
}

// ── 本会话用量与花费 ──────────────────────────────────────
const PRICING_URL = "https://models.dev/api.json";
const PRICING_TTL_MS = 24 * 60 * 60 * 1000;
const CNY_PER_USD = 7.2;
const pricingState = { at: 0, index: null, byProvider: null, loading: null };

/**
 * 内置官方价目（人民币 / 百万 token，取各厂商官网）。
 * input = 缓存未命中输入价，cacheRead = 缓存命中价，output = 输出价；
 * peak = 高峰倍数（火山方舟与 DeepSeek 官方均按北京时间工作日 09–12、14–18 翻倍）。
 * 同一模型在不同厂商价格不同，所以按「厂商 → 模型」两级索引。
 * 火山方舟数据来源：https://docs.volcengine.com/docs/ark/model-pricing
 * DeepSeek 数据来源：https://api-docs.deepseek.com/zh-cn/quick_start/pricing/
 */
const BUILTIN_PRICES = {
  ark: {
    "deepseek-v4-1-flash": { input: 1, cacheRead: 0.02, output: 4, peak: 2 },
    "deepseek-v4-1-flash-economy": { input: 0.8, cacheRead: 0.016, output: 3.2, peak: 2 },
    "deepseek-v4-pro": { input: 9, cacheRead: 0.3, output: 27 },
    "deepseek-v4-flash": { input: 3, cacheRead: 0.1, output: 9 },
    "doubao-seed-evolving": { input: 6, cacheRead: 1.2, output: 30 },
    "doubao-seed-2-1-pro": { input: 6, cacheRead: 1.2, output: 30 },
    "doubao-seed-2-1-lite": { input: 0.8, cacheRead: 0.16, output: 2.7 },
    "doubao-seed-2-1-turbo": { input: 3, cacheRead: 0.6, output: 15 },
    "doubao-seed-2-0-pro": { input: 3.2, cacheRead: 0.64, output: 16 },
    "doubao-seed-2-0-lite": { input: 0.6, cacheRead: 0.12, output: 3.6 },
    "doubao-seed-2-0-mini": { input: 0.2, cacheRead: 0.04, output: 2 },
    "doubao-seed-character": { input: 0.8, cacheRead: 0.16, output: 2 },
    "doubao-seed-translation": { input: 1.2, output: 3.6 },
    "glm-5-4": { input: 8, cacheRead: 2, output: 28 },
    "glm-5-3-flash": { input: 0.8, cacheRead: 0.23, output: 2.8 },
    "glm-5-2": { input: 8, cacheRead: 2, output: 28 },
    "kimi-k3-1-pro": { input: 13, cacheRead: 1.3, output: 68 },
  },
  // 阿里云百炼（元/百万 token，取第一档；来源 help.aliyun.com/zh/model-studio/model-pricing）
  aliyun: {
    "qwen4-max": {
        "input": 10.0,
        "output": 30.0
    },
    "qwen3-8-max": {
        "input": 12.0,
        "output": 36.0
    },
    "qwen3-8-max-0902": {
        "input": 12.0,
        "output": 36.0
    },
    "qwen3-7-max": {
        "input": 12.0,
        "output": 36.0
    },
    "qwen3-7-max-2026-06-08": {
        "input": 12.0,
        "output": 36.0
    },
    "qwen3-7-max-2026-05-20": {
        "input": 12.0,
        "output": 36.0
    },
    "qwen3-7-max-preview": {
        "input": 12.0,
        "output": 36.0
    },
    "qwen3-7-max-2026-05-17": {
        "input": 12.0,
        "output": 36.0
    },
    "qwen-max": {
        "input": 11.743,
        "output": 46.971
    },
    "qwen3-7-plus-2026-05-26": {
        "input": 2.0,
        "output": 8.0
    },
    "qwen3-6-plus": {
        "input": 2.0,
        "output": 12.0
    },
    "qwen3-6-plus-2026-04-02": {
        "input": 2.0,
        "output": 12.0
    },
    "qwen3-5-plus": {
        "input": 0.8,
        "output": 4.8
    },
    "qwen3-5-plus-2026-04-20": {
        "input": 2.936,
        "output": 17.614
    },
    "qwen3-5-plus-2026-02-15": {
        "input": 0.8,
        "output": 4.8
    },
    "qwen-plus": {
        "input": 2.998,
        "output": 8.993
    },
    "qwen-plus-latest": {
        "input": 2.936,
        "output": 8.807
    },
    "qwen-plus-2025-12-01": {
        "input": 2.998,
        "output": 8.993
    },
    "qwen-plus-2025-07-14": {
        "input": 2.936,
        "output": 8.807
    },
    "qwen-plus-2025-04-28": {
        "input": 2.936,
        "output": 8.807
    },
    "qwen-plus-2025-01-25": {
        "input": 2.936,
        "output": 8.807
    },
    "qwen-plus-2025-01-12": {
        "input": 0.8,
        "output": 2.0
    },
    "qwen-plus-2024-12-20": {
        "input": 0.8,
        "output": 2.0
    },
    "qwen3-7-plus": {
        "input": 2.0,
        "output": 8.0
    },
    // 平台新上架的模型（2026-12 更新日志：MiniMax-M4、GLM-5.4、qwen4-35b-a3b 等）
    "qwen4-35b-a3b": {
        "input": 0.4,
        "output": 2.4
    },
    "qwen3-8-2-4t-a95b": {
        "input": 12.0,
        "output": 36.0
    },
    "qwen3-8-27b": {
        "input": 3.0,
        "output": 12.0
    },
    // 第三方模型（元/百万 token；来源 help.aliyun.com/zh/model-studio/model-pricing）
    "kimi-k3-1-pro": {
        "input": 13.0,
        "output": 68.0,
        "cacheRead": 1.3
    },
    "kimi-k3": {
        "input": 20.0,
        "output": 100.0
    },
    "glm-5-4": {
        "input": 8.0,
        "output": 28.0
    },
    "glm-5-3": {
        "input": 8.0,
        "output": 28.0
    },
    "minimax-m4": {
        "input": 5.0,
        "output": 20.0
    },
    "step-5": {
        "input": 7.0,
        "output": 20.0
    },
    // DeepSeek（阿里云百炼托管，忙时 08:00–22:00；表内取忙时价，闲时价为一半）
    "deepseek-v4-1-flash": {
        "input": 2.0,
        "output": 8.0
    },
    "deepseek-v4-pro-0813": {
        "input": 9.0,
        "output": 27.0
    },
    "deepseek-v4-pro": {
        "input": 12.0,
        "output": 24.0
    },
    "deepseek-v4-flash-0731": {
        "input": 3.0,
        "output": 9.0
    }
},
  // 腾讯云 TokenHub（元/百万 token；来源 cloud.tencent.com/document/product/1823/130055）
  tencent: {
    "hy4-flash": {
        "input": 0.5,
        "output": 2.0,
        "cacheRead": 0.02
    },
    "hy4": {
        "input": 6.0,
        "output": 18.0,
        "cacheRead": 0.3
    },
    "hy4-preview": {
        "input": 6.0,
        "output": 18.0,
        "cacheRead": 0.3
    },
    "hy3": {
        "input": 1.0,
        "output": 4.0,
        "cacheRead": 0.25
    },
    "hy-mt3-pro": {
        "input": 0.5,
        "output": 2.0
    },
    "hy-mt3-plus": {
        "input": 0.5,
        "output": 2.0
    },
    "hy-mt3-lite": {
        "input": 0.3,
        "output": 1.2
    },
    "hunyuan-role-latest": {
        "input": 2.4,
        "output": 9.6
    },
    "hy-role": {
        "input": 2.4,
        "output": 9.6
    },
    "deepseek-v4-1-flash-economy": {
        "input": 0.8,
        "output": 3.2,
        "cacheRead": 0.016
    },
    "deepseek-v4-flash-202605": {
        "input": 1.0,
        "output": 4.0,
        "cacheRead": 0.02
    },
    "deepseek-v4-pro-202606": {
        "input": 4.5,
        "output": 13.5,
        "cacheRead": 0.15
    },
    "deepseek-v4-pro-0813": {
        "input": 4.5,
        "output": 13.5,
        "cacheRead": 0.15
    },
    "deepseek-v4-1-flash-1017": {
        "input": 1.0,
        "output": 4.0,
        "cacheRead": 0.02
    },
    "deepseek-v4-1-flash": {
        "input": 1.0,
        "output": 4.0,
        "cacheRead": 0.02
    },
    "deepseek-flash": {
        "input": 1.0,
        "output": 4.0,
        "cacheRead": 0.02
    },
    "deepseek-v4-flash": {
        "input": 1.0,
        "output": 4.0,
        "cacheRead": 0.02
    },
    "deepseek-v4-pro": {
        "input": 12.0,
        "output": 24.0,
        "cacheRead": 1.0
    },
    "glm-5-4": {
        "input": 10.07524,
        "output": 31.66504,
        "cacheRead": 1.871116
    },
    "glm-5-3": {
        "input": 10.07524,
        "output": 31.66504,
        "cacheRead": 1.871116
    },
    "glm-5-3-flash": {
        "input": 1.07949,
        "output": 3.5983,
        "cacheRead": 0.215898
    },
    "glm-5-3-flashx": {
        "input": 2.66,
        "output": 9.0,
        "cacheRead": 0.54
    },
    "glm-5-2": {
        "input": 10.254,
        "output": 32.2282,
        "cacheRead": 1.9044
    },
    "kimi-k3-1-pro-highspeed": {
        "input": 29.299,
        "output": 146.493,
        "cacheRead": 1.465
    },
    "kimi-k3-1-pro": {
        "input": 14.649,
        "output": 73.247,
        "cacheRead": 1.465
    },
    "kimi-k3": {
        "input": 21.974,
        "output": 109.869,
        "cacheRead": 2.197
    },
    "kimi-k2-8-preview": {
        "input": 6.5,
        "output": 27.0,
        "cacheRead": 1.7
    },
    "kimi-k2-7-code-highspeed": {
        "input": 13.0,
        "output": 54.0,
        "cacheRead": 2.6
    },
    "kimi-k2-7-code": {
        "input": 6.5,
        "output": 27.0,
        "cacheRead": 1.3
    },
    "kimi-k2-6": {
        "input": 6.5,
        "output": 27.0,
        "cacheRead": 1.1
    },
    "minimax-m4": {
        "input": 5.7572,
        "output": 22.3093,
        "cacheRead": 0.3598
    },
    "minimax-m3-1-flash": {
        "input": 1.0795,
        "output": 4.3179,
        "cacheRead": 0.1079
    },
    "minimax-m3": {
        "input": 2.1,
        "output": 8.4,
        "cacheRead": 0.42
    },
    "mimo-v2-6-pro": {
        "input": 3.1305,
        "output": 6.261,
        "cacheRead": 0.0259
    },
    "mimo-v2-6-flash": {
        "input": 1.0075,
        "output": 2.015,
        "cacheRead": 0.0202
    },
    "mimo-v2-5-pro": {
        "input": 3.1862,
        "output": 6.3724,
        "cacheRead": 0.0264
    },
    "step-5": {
        "input": 7.11663,
        "output": 19.2149,
        "cacheRead": 0.71166
    },
    "step-5-preview": {
        "input": 7.197,
        "output": 19.431,
        "cacheRead": 0.36
    },
    "qwen3-5-plus": {
        "input": 2.936,
        "output": 17.614,
        "cacheRead": 0.294
    }
},
  // 百度智能云千帆（元/百万 token，取高峰档；来源 cloud.baidu.com/doc/qianfan/s/wmh4sv6ya）
  baidu: {
    "ernie-5-5-flash": {
        "input": 2.0,
        "output": 8.0,
        "cacheRead": 0.2
    },
    "ernie-light-dt": {
        "input": 8.0,
        "output": 28.0,
        "cacheRead": 0.8
    },
    "ernie-5-1": {
        "input": 4.0,
        "output": 18.0
    },
    // 千帆 2026-12 更新的第三方模型（表内取高峰档；来源 cloud.baidu.com/doc/qianfan/s/wmh4sv6ya）
    "deepseek-v4-1-flash": {
        "input": 2.0,
        "output": 8.0,
        "cacheRead": 0.04
    },
    "deepseek-v4-pro-0813": {
        "input": 9.0,
        "output": 27.0,
        "cacheRead": 0.3
    },
    "deepseek-v4-pro": {
        "input": 12.0,
        "output": 24.0,
        "cacheRead": 1.0
    },
    "glm-5-4": {
        "input": 8.0,
        "output": 28.0,
        "cacheRead": 2.0
    },
    "glm-5-3": {
        "input": 8.0,
        "output": 28.0,
        "cacheRead": 2.0
    },
    "glm-5-3-flash": {
        "input": 0.8,
        "output": 2.8,
        "cacheRead": 0.23
    },
    "glm-5-2": {
        "input": 8.0,
        "output": 28.0,
        "cacheRead": 2.0
    },
    "glm-5-2-fast": {
        "input": 16.0,
        "output": 56.0,
        "cacheRead": 4.0
    },
    "kimi-k2-6": {
        "input": 6.5,
        "output": 27.0,
        "cacheRead": 1.1
    },
    "minimax-m4": {
        "input": 5.0,
        "output": 20.0,
        "cacheRead": 0.3
    },
    "qwen3-5-397b-a17b": {
        "input": 1.2,
        "output": 7.2
    },
    "qwen3-5-122b-a10b": {
        "input": 0.8,
        "output": 6.4
    },
    "qwen3-5-27b": {
        "input": 0.6,
        "output": 4.8
    },
    "qwen3-5-35b-a3b": {
        "input": 0.4,
        "output": 3.2
    }
},
  // 智谱 GLM（元/百万 token，取第一档；来源 docs.bigmodel.cn/cn/guide/start/pricing）
  zhipu: {
    "glm-5-4": {
        "input": 8.0,
        "output": 28.0,
        "cacheRead": 2.0
    },
    "glm-5-3": {
        "input": 8.0,
        "output": 28.0,
        "cacheRead": 2.0
    },
    "glm-5-3-flash": {
        "input": 0.8,
        "output": 2.8,
        "cacheRead": 0.23
    },
    "glm-5-3-flashx": {
        "input": 2.0,
        "output": 7.0,
        "cacheRead": 0.57
    },
    "glm-5-3-flashx-legal": {
        "input": 2.0,
        "output": 7.0,
        "cacheRead": 0.57
    },
    "glm-5-2": {
        "input": 8.0,
        "output": 28.0,
        "cacheRead": 2.0
    },
    "glm-5-1": {
        "input": 6.0,
        "output": 24.0,
        "cacheRead": 1.3
    },
    "glm-5-turbo": {
        "input": 5.0,
        "output": 22.0,
        "cacheRead": 1.2
    },
    "glm-5": {
        "input": 4.0,
        "output": 18.0,
        "cacheRead": 1.0
    },
    "glm-4-7": {
        "input": 2.0,
        "output": 8.0,
        "cacheRead": 0.4
    },
    "glm-4-5-air": {
        "input": 0.8,
        "output": 2.0,
        "cacheRead": 0.16
    },
    "glm-4-7-flashx": {
        "input": 0.5,
        "output": 3.0,
        "cacheRead": 0.1
    },
    "glm-4-plus": {
        "input": 5.0,
        "output": 5.0,
        "cacheRead": 2.5
    },
    "glm-4-air-250414": {
        "input": 0.5,
        "output": 0.5,
        "cacheRead": 0.25
    },
    "glm-4-airx": {
        "input": 10.0,
        "output": 10.0
    },
    "glm-4-long": {
        "input": 1.0,
        "output": 1.0,
        "cacheRead": 0.5
    },
    "glm-4-assistant": {
        "input": 5.0,
        "output": 5.0
    },
    "glm-z1-air": {
        "input": 0.5,
        "output": 0.5
    },
    "glm-z1-airx": {
        "input": 5.0,
        "output": 5.0
    },
    "glm-z1-flashx": {
        "input": 0.1,
        "output": 0.1
    },
    "glm-4-flashx-250414": {
        "input": 0.1,
        "output": 0.1,
        "cacheRead": 0.05
    },
    "glm-ocr": {
        "input": 0.2,
        "output": 0.2
    },
    "glm-5v-turbo": {
        "input": 5.0,
        "output": 22.0,
        "cacheRead": 1.2
    },
    "glm-4-6v": {
        "input": 1.0,
        "output": 3.0,
        "cacheRead": 0.2
    },
    "glm-4-6v-flashx": {
        "input": 0.15,
        "output": 1.5,
        "cacheRead": 0.03
    },
    "glm-4-5v": {
        "input": 2.0,
        "output": 6.0,
        "cacheRead": 0.4
    },
    "glm-4v-plus-0111": {
        "input": 4.0,
        "output": 4.0,
        "cacheRead": 2.0
    },
    "glm-4-1v-thinking-flashx": {
        "input": 2.0,
        "output": 2.0
    }
},
  deepseek: {
    "deepseek-flash": { input: 1, cacheRead: 0.02, output: 4, peak: 2 },
    "deepseek-v4-flash": { input: 1, cacheRead: 0.02, output: 4, peak: 2 },
    "deepseek-v4-1-flash": { input: 1, cacheRead: 0.02, output: 4, peak: 2 },
    "deepseek-v4-pro": { input: 4.5, cacheRead: 0.15, output: 13.5, peak: 2 },
  },
  // Kimi（月之暗面，元/百万 token；来源 platform.moonshot.cn/docs/pricing/chat）
  kimi: {
    "kimi-k3-1-pro": { input: 13, cacheRead: 1.3, output: 68 },
    "kimi-k3": { input: 20, cacheRead: 2, output: 100 },
  },
};

const VENDOR_PRICE_LABEL = {
  ark: "火山方舟官方价",
  deepseek: "DeepSeek 官方价",
  aliyun: "阿里云百炼官方价",
  zhipu: "智谱官方价",
  tencent: "腾讯云 TokenHub 官方价",
  baidu: "百度千帆官方价",
  kimi: "Kimi 官方价",
};

/** 模型名归一化：小写、去日期后缀、点/下划线转短横。 */
function normalizeModel(model) {
  return String(model || "")
    .toLowerCase()
    .replace(/^.*\//, "")
    .replace(/-(\d{6})$/, "")
    .replace(/[._]/g, "-");
}

/** 北京时间工作日 09:00–12:00、14:00–18:00 为高峰（周末全天空闲）。 */
function isPeakNow(ms) {
  const d = new Date(ms + 8 * 3600 * 1000);
  const weekday = d.getUTCDay();
  if (weekday === 0 || weekday === 6) return false;
  const minute = d.getUTCHours() * 60 + d.getUTCMinutes();
  return (minute >= 9 * 60 && minute < 12 * 60) || (minute >= 14 * 60 && minute < 18 * 60);
}

/** 用户自定义价目：键可以是 "provider/model" 或 "model"。 */
function userPrice(provider, model, config) {
  const table = (config && config.prices) || {};
  const exact = table[provider + "/" + model];
  const byModel = table[model];
  const entry = exact || byModel;
  if (!entry || typeof entry !== "object") return null;
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
  const input = num(entry.input);
  if (input === null) return null;
  return {
    input,
    cacheRead: num(entry.cacheRead) ?? input,
    cacheWrite: num(entry.cacheWrite) ?? input,
    output: num(entry.output) ?? input,
    peakMultiple: num(entry.peakMultiple) ?? 1,
    currency: String(entry.currency || "CNY").toUpperCase() === "USD" ? "USD" : "CNY",
    source: "自定义价",
  };
}
const usageBySession = new Map();
/** sessionId -> 最近一次产生 token 的时间戳（毫秒）。 */
const lastActiveBySession = new Map();
const USAGE_FILE = join(CONFIG_DIR, "usage.json");
let usageSaveTimer = null;

function hydrateUsage() {
  try {
    const raw = JSON.parse(readFileSync(USAGE_FILE, "utf8"));
    for (const [sid, rows] of Object.entries(raw || {})) {
      const bucket = new Map();
      for (const [key, row] of Object.entries(rows || {})) {
        if (!row || typeof row !== "object") continue;
        if (key === "_lastActive") {
          lastActiveBySession.set(String(sid), Number(row) || 0);
          continue;
        }
        bucket.set(key, {
          provider: String(row.provider || ""),
          model: String(row.model || ""),
          uncached: Number(row.uncached || 0) || 0,
          cached: Number(row.cached || 0) || 0,
          written: Number(row.written || 0) || 0,
          output: Number(row.output || 0) || 0,
          requests: Number(row.requests || 0) || 0,
        });
      }
      if (bucket.size) usageBySession.set(String(sid), bucket);
    }
  } catch {
    /* 没有历史或文件损坏：从零开始 */
  }
}

/** 把按会话累计的 token 落盘（防抖 2 秒），重启后花费不会归零。 */
function scheduleUsageSave() {
  if (usageSaveTimer) return;
  usageSaveTimer = setTimeout(() => {
    usageSaveTimer = null;
    try {
      const out = {};
      for (const [sid, bucket] of usageBySession) {
        out[sid] = { _lastActive: lastActiveBySession.get(sid) || 0 };
        for (const [key, row] of bucket) out[sid][key] = row;
      }
      mkdirSync(CONFIG_DIR, { recursive: true });
      writeFileSync(USAGE_FILE, JSON.stringify(out, null, 2) + "\n", { mode: 0o600 });
    } catch {
      /* 落盘失败不影响使用 */
    }
  }, 2000);
  if (usageSaveTimer && typeof usageSaveTimer.unref === "function") usageSaveTimer.unref();
}

async function loadPricing() {
  if (pricingState.index && Date.now() - pricingState.at < PRICING_TTL_MS) return pricingState;
  if (pricingState.loading) return pricingState.loading;
  pricingState.loading = (async () => {
    const res = await fetch(PRICING_URL, { signal: AbortSignal.timeout(20000) });
    const json = await res.json();
    const index = new Map();
    const byProvider = new Map();
    for (const [pid, provider] of Object.entries(json || {})) {
      const models = provider && provider.models ? provider.models : {};
      const bucket = new Map();
      for (const [mid, model] of Object.entries(models)) {
        const cost = model && model.cost;
        if (!cost || typeof cost.input !== "number") continue;
        const entry = {
          input: cost.input,
          output: typeof cost.output === "number" ? cost.output : cost.input,
          cacheRead: typeof cost.cache_read === "number" ? cost.cache_read : cost.input,
          cacheWrite: typeof cost.cache_write === "number" ? cost.cache_write : cost.input,
        };
        bucket.set(mid, entry);
        if (!index.has(mid)) index.set(mid, entry);
      }
      if (bucket.size) byProvider.set(pid, bucket);
    }
    pricingState.index = index;
    pricingState.byProvider = byProvider;
    pricingState.at = Date.now();
    pricingState.loading = null;
    return pricingState;
  })().catch((error) => {
    pricingState.loading = null;
    throw error;
  });
  return pricingState.loading;
}

function findCost(provider, model, config) {
  const custom = userPrice(provider, model, config);
  if (custom) return custom;

  const vendor = providerVendor(provider, model, config);
  const norm = normalizeModel(model);
  const table = vendor ? BUILTIN_PRICES[vendor] : null;
  let official = table ? table[norm] || table[String(model || "").toLowerCase()] : null;
  if (!official && table) {
    // 平台更新时常在模型名后追加版本段（如 -1214 或 -1214-261214）。
    // 先按原名/现有归一化精确命中，命中不了再逐段剥掉尾部 4/6 位数字回退到基础价目。
    let name = norm;
    while (!official && /-(?:\d{6}|\d{4})$/.test(name)) {
      name = name.replace(/-(?:\d{6}|\d{4})$/, "");
      official = table[name] || null;
    }
  }
  if (official) {
    return {
      input: official.input,
      cacheRead: official.cacheRead ?? (vendor === "aliyun" ? Math.round(official.input * 0.1 * 10000) / 10000 : official.input),
      cacheWrite: official.cacheWrite ?? official.input,
      output: official.output ?? official.input,
      peakMultiple: official.peak || 1,
      currency: "CNY",
      source: VENDOR_PRICE_LABEL[vendor] || "官方价",
    };
  }

  if (!pricingState.index) return null;
  const bucket = pricingState.byProvider.get(provider);
  let hit = bucket && bucket.has(model) ? bucket.get(model) : null;
  if (!hit && pricingState.index.has(model)) hit = pricingState.index.get(model);
  if (!hit) {
    // models.dev 的目录价同样是各平台每天更新后的名字；这里也做与内置价目相同的容错：
    // 忽略大小写、provider 前缀、点/下划线差异，并逐段忽略平台追加的日期/版本段。
    const lower = String(model || "").toLowerCase();
    const targets = new Set([lower, normalizeModel(model)]);
    let name = normalizeModel(model);
    while (/-(?:\d{6}|\d{4})$/.test(name)) {
      name = name.replace(/-(?:\d{6}|\d{4})$/, "");
      targets.add(name);
    }
    for (const [mid, cost] of pricingState.index) {
      const key = mid.toLowerCase();
      if (targets.has(key) || targets.has(normalizeModel(mid))) { hit = cost; break; }
    }
  }
  return hit ? { input: hit.input, cacheRead: hit.cacheRead, cacheWrite: hit.cacheWrite, output: hit.output, peakMultiple: 1, currency: "USD", source: "models.dev" } : null;
}

function recordUsage(options, usage) {
  const sid = options && options.sessionId ? String(options.sessionId) : "__global__";
  const provider = String((options && options.provider) || "");
  const model = String((options && options.model) || "");
  const key = provider + "/" + model;
  let bucket = usageBySession.get(sid);
  if (!bucket) {
    bucket = new Map();
    usageBySession.set(sid, bucket);
  }
  const cached = Number(usage.cacheReadTokens || 0) || 0;
  const written = Number(usage.cacheWriteTokens || 0) || 0;
  const totalInput = Number(usage.inputTokens || 0) || 0;
  const uncached = Number.isFinite(Number(usage.uncachedInputTokens))
    ? Number(usage.uncachedInputTokens)
    : Math.max(totalInput - cached - written, 0);
  const output = Number(usage.outputTokens || 0) || 0;
  const row = bucket.get(key) || { provider, model, uncached: 0, cached: 0, written: 0, output: 0, requests: 0 };
  row.uncached += uncached;
  row.cached += cached;
  row.written += written;
  row.output += output;
  row.requests += 1;
  bucket.set(key, row);
  lastActiveBySession.set(sid, Date.now());
  scheduleUsageSave();
}

function currentUsageBucket(sessionId) {
  const key = sessionId ? String(sessionId) : "";
  if (key && usageBySession.has(key)) return usageBySession.get(key);
  const global = usageBySession.get("__global__");
  if (global) return global;
  if (usageBySession.size === 1) return [...usageBySession.values()][0];
  // 多次重启会留下多个会话：退回「最近一次产生 token 的那个」
  let best = null;
  let bestAt = -1;
  for (const [sid, bucket] of usageBySession) {
    const at = lastActiveBySession.get(sid) || 0;
    if (at >= bestAt) {
      bestAt = at;
      best = bucket;
    }
  }
  return best;
}

function sessionSpend(sessionId, config) {
  const bucket = currentUsageBucket(sessionId);
  if (!bucket || bucket.size === 0) return null;
  const peak = isPeakNow(Date.now());
  let cny = 0;
  let usd = 0;
  let priced = true;
  let unknownModels = 0;
  const tokens = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, total: 0 };
  const models = [];
  for (const row of bucket.values()) {
    tokens.input += row.uncached;
    tokens.cacheRead += row.cached;
    tokens.cacheWrite += row.written;
    tokens.output += row.output;
    const total = row.uncached + row.cached + row.written + row.output;
    tokens.total += total;
    // 0 token 的占位记录（例如平台刚更新模型名时失败的一次请求）不产生费用，
    // 不能拿它去判价，否则整场会话会被误判成「未计价」而退回只显示 token。
    if (total <= 0) continue;
    const price = findCost(row.provider, row.model, config);
    let rowCny = null;
    let rowUsd = null;
    let source = null;
    if (price) {
      const mult = peak && price.peakMultiple > 1 ? price.peakMultiple : 1;
      const base = (row.uncached * price.input + row.cached * price.cacheRead + row.written * price.cacheWrite + row.output * price.output) / 1e6;
      if (price.currency === "USD") {
        rowUsd = base * mult;
        rowCny = rowUsd * CNY_PER_USD;
      } else {
        rowCny = base * mult;
        rowUsd = rowCny / CNY_PER_USD;
      }
      cny += rowCny;
      usd += rowUsd;
      source = price.source;
    } else {
      priced = false;
      unknownModels += 1;
    }
    models.push({
      provider: row.provider,
      model: row.model,
      tokens: total,
      requests: row.requests,
      cny: rowCny === null ? null : Math.round(rowCny * 10000) / 10000,
      usd: rowUsd === null ? null : Math.round(rowUsd * 1e6) / 1e6,
      source,
    });
  }
  return {
    cny: Math.round(cny * 10000) / 10000,
    usd: Math.round(usd * 1e6) / 1e6,
    priced,
    unknownModels,
    peak,
    tokens,
    models,
    pricingLoaded: Boolean(pricingState.index),
  };
}

// ── 厂商识别 ──────────────────────────────────────────────
/** 已知厂商的 baseURL 关键字 → 厂商 id */
const URL_VENDOR_RULES = [
  [/volc|doubao|huoshan|ark|ep-|volces\.com|volcengineapi\.com/i, "ark"],
  [/aliyun|dashscope|bailian|qwen|tongyi|aliyuncs\.com/i, "aliyun"],
  [/tencent|hunyuan|tencentcloudapi\.com/i, "tencent"],
  [/baidu|qianfan|ernie|baidubce\.com/i, "baidu"],
  [/moonshot|kimi/i, "kimi"],
  [/zhipu|bigmodel|glm|z\.ai/i, "zhipu"],
  [/deepseek/i, "deepseek"],
];

function vendorFromUrl(url) {
  if (typeof url !== "string" || url === "") return null;
  for (const [re, vendor] of URL_VENDOR_RULES) if (re.test(url)) return vendor;
  return null;
}

function splitAliases(value) {
  if (typeof value !== "string") return [];
  return value.split(/[,\s;]+/).map((item) => item.trim().toLowerCase()).filter(Boolean);
}

/** 把 DSH 的 provider id / 模型名映射到厂商 id。 */
/** 取某厂商实际生效的关键字（用户配置优先，否则用内置默认）。 */
function aliasesFor(provider, config) {
  const configured = config && config.aliases ? config.aliases[provider.id] : undefined;
  const text = typeof configured === "string" && configured.trim() !== "" ? configured : provider.defaultAliases || "";
  return splitAliases(text);
}

function providerVendor(provider, model, config) {
  const p = String(provider || "").toLowerCase().trim();
  const m = String(model || "").toLowerCase().trim();
  if (p === "" && m === "") return null;
  // 先认 provider 本身，再拿模型名当线索：
  // 例如 "baidu 上的 qwen3.5-…" 不能因为模型名带 qwen 就归到阿里云。
  if (p !== "") {
    for (const item of PROVIDERS) {
      for (const key of aliasesFor(item, config)) {
        if (key && p === key) return item.id;
      }
    }
    for (const item of PROVIDERS) {
      for (const key of aliasesFor(item, config)) {
        if (key && key.length > 2 && p.includes(key)) return item.id;
      }
    }
  }
  const hay = (p + " " + m).trim();
  for (const item of PROVIDERS) {
    for (const key of aliasesFor(item, config)) {
      if (key && hay.includes(key)) return item.id;
    }
  }
  for (const [re, vendor] of URL_VENDOR_RULES) if (re.test(hay)) return vendor;
  return null;
}

/** 常见计费接口错误 → 中文可读说明。 */
function humanizeError(message) {
  const text = String(message || "");
  const rules = [
    [/not authorized for caller/i, "凭证没有查询余额的权限（缺少只读账单策略）"],
    [/Specified access key is not found/i, "AccessKey 不存在或已删除"],
    [/InvalidAccessKeyId/i, "AccessKey 无效"],
    [/SignatureDoesNotMatch|AuthFailure\.Signature/i, "签名不匹配（检查 SecretKey）"],
    [/Forbidden\.RAM|no permission|AccessDenied|NotAuthorized|UnauthorizedOperation/i, "子用户缺少对应权限策略"],
    [/security token.*invalid/i, "AccessKey 无效或已被禁用"],
    [/InvalidSecretKey|secret.*invalid/i, "SecretKey 不正确"],
    [/timeout|ETIMEDOUT|abort/i, "请求超时（检查网络/代理）"],
    [/certificate|SSL|TLS/i, "TLS 连接失败（检查网络/代理）"],
  ];
  for (const [re, zh] of rules) if (re.test(text)) return zh;
  return null;
}

// ── DeepSeek 以外的各家：余额实现 ─────────────────────────
async function fetchJson(url, init, label) {
  const res = await fetch(url, Object.assign({ signal: AbortSignal.timeout(15000) }, init || {}));
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(label + ` 返回非 JSON（HTTP ${res.status}）：` + text.slice(0, 120));
  }
  if (!res.ok) {
    const nested = json && typeof json.error === "object" && json.error !== null ? json.error : null;
    const message =
      (json && (json.Message || json.message || json.msg)) ||
      (nested && (nested.message || nested.code)) ||
      (typeof (json && json.error) === "string" ? json.error : "") ||
      "HTTP " + res.status;
    const error = new Error(String(message));
    error.status = res.status;
    throw error;
  }
  return json;
}

/** 火山方舟：Billing QueryBalanceAcct（HMAC-SHA256 v4 签名）。 */
async function volcengineBalance(accessKey, secretKey) {
  const host = "open.volcengineapi.com";
  const region = "cn-beijing";
  const service = "billing";
  const query = "Action=QueryBalanceAcct&Version=2022-01-01";
  const body = "";
  const payloadHash = sha256hex(body);
  const xDate = new Date().toISOString().replace(/\.\d{3}Z$/, "Z").replace(/[-:]/g, "");
  const shortDate = xDate.slice(0, 8);
  const contentType = "application/x-www-form-urlencoded";
  const canonicalHeaders =
    `content-type:${contentType}\nhost:${host}\nx-content-sha256:${payloadHash}\nx-date:${xDate}\n`;
  const signedHeaders = "content-type;host;x-content-sha256;x-date";
  const canonicalRequest = ["POST", "/", query, canonicalHeaders, signedHeaders, payloadHash].join("\n");
  const scope = `${shortDate}/${region}/${service}/request`;
  const stringToSign = ["HMAC-SHA256", xDate, scope, sha256hex(canonicalRequest)].join("\n");
  const kSigning = hmacSha256(hmacSha256(hmacSha256(hmacSha256(secretKey, shortDate), region), service), "request");
  const signature = createHmac("sha256", kSigning).update(stringToSign, "utf8").digest("hex");
  const authorization =
    `HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  const json = await fetchJson(
    `https://${host}/?${query}`,
    {
      method: "POST",
      headers: { "content-type": contentType, "x-content-sha256": payloadHash, "x-date": xDate, authorization },
      body,
    },
    "火山",
  );
  const meta = (json && json.ResponseMetadata) || {};
  if (meta.Error) throw new Error(meta.Error.Message || meta.Error.Code || "火山接口报错");
  const result = (json && json.Result) || {};
  const amount = toNum(result.AvailableBalance ?? result.CashBalance ?? result.Balance);
  if (amount === null) throw new Error("火山响应里没有余额字段（AvailableBalance）");
  return { amount, currency: "CNY", detail: { available: result.AvailableBalance, cash: result.CashBalance, freeze: result.FreezeAmount } };
}

/** 阿里云：BSS QueryAccountBalance（RPC HMAC-SHA1）。 */
function aliyunEncode(value) {
  return encodeURIComponent(String(value)).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
}

async function aliyunBalance(accessKeyId, accessKeySecret) {
  const params = {
    AccessKeyId: accessKeyId,
    Action: "QueryAccountBalance",
    Format: "JSON",
    SignatureMethod: "HMAC-SHA1",
    SignatureNonce: randomUUID(),
    SignatureVersion: "1.0",
    Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    Version: "2017-12-14",
  };
  const canonicalized = Object.keys(params)
    .sort()
    .map((k) => aliyunEncode(k) + "=" + aliyunEncode(params[k]))
    .join("&");
  const stringToSign = "GET&%2F&" + aliyunEncode(canonicalized);
  const signature = createHmac("sha1", accessKeySecret + "&").update(stringToSign, "utf8").digest("base64");
  const url = "https://business.aliyuncs.com/?Signature=" + aliyunEncode(signature) + "&" + canonicalized;
  const json = await fetchJson(url, {}, "阿里云");
  const code = typeof json.Code === "string" ? json.Code.trim() : "";
  if (code !== "" && !/success|^200$/i.test(code) && !json.Data) throw new Error(json.Message || code);
  const d = json.Data || {};
  const amount = toNum(d.AvailableAmount ?? d.AvailableCashAmount);
  if (amount === null) throw new Error("阿里云响应里没有余额字段（Data.AvailableAmount）");
  return { amount, currency: d.Currency === "USD" ? "USD" : "CNY", detail: { available: d.AvailableAmount, cash: d.AvailableCashAmount, credit: d.CreditAmount } };
}

/** 腾讯云：billing DescribeAccountBalance（TC3-HMAC-SHA256）。返回单位：分。 */
async function tencentBalance(secretId, secretKey) {
  const host = "billing.tencentcloudapi.com";
  const service = "billing";
  const action = "DescribeAccountBalance";
  const version = "2018-07-09";
  const region = "ap-guangzhou";
  const payload = "{}";
  const timestamp = Math.floor(Date.now() / 1000);
  const date = new Date(timestamp * 1000).toISOString().slice(0, 10);
  const contentType = "application/json; charset=utf-8";
  const hashedPayload = sha256hex(payload);
  const canonicalHeaders =
    `content-type:${contentType}\nhost:${host}\nx-tc-action:${action.toLowerCase()}\n`;
  const signedHeaders = "content-type;host;x-tc-action";
  const canonicalRequest = ["POST", "/", "", canonicalHeaders, signedHeaders, hashedPayload].join("\n");
  const credentialScope = `${date}/${service}/tc3_request`;
  const stringToSign = ["TC3-HMAC-SHA256", String(timestamp), credentialScope, sha256hex(canonicalRequest)].join("\n");
  const secretDate = hmacSha256("TC3" + secretKey, date);
  const secretService = hmacSha256(secretDate, service);
  const secretSigning = hmacSha256(secretService, "tc3_request");
  const signature = createHmac("sha256", secretSigning).update(stringToSign, "utf8").digest("hex");
  const authorization =
    `TC3-HMAC-SHA256 Credential=${secretId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  const json = await fetchJson(
    `https://${host}/`,
    {
      method: "POST",
      headers: {
        authorization,
        "content-type": contentType,
        host,
        "x-tc-action": action,
        "x-tc-version": version,
        "x-tc-region": region,
        "x-tc-timestamp": String(timestamp),
      },
      body: payload,
    },
    "腾讯云",
  );
  const response = (json && json.Response) || {};
  const error = response.Error;
  if (error) throw new Error(error.Message || error.Code || "腾讯云接口报错");
  const fen = toNum(response.Balance ?? response.RealBalance);
  if (fen === null) throw new Error("腾讯云响应里没有余额字段（Response.Balance）");
  return { amount: fen / 100, currency: "CNY", detail: { balanceFen: response.Balance, realBalanceFen: response.RealBalance } };
}

/** 百度智能云：财务中心 账户余额查询（bce-auth-v1）。 */
async function baiduBalance(accessKeyId, secretAccessKey) {
  const host = "billing.baidubce.com";
  const path = "/v1/finance/cash/balance";
  const query = "";
  const timestamp = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  const expiration = 1800;
  const authPrefix = `bce-auth-v1/${accessKeyId}/${timestamp}/${expiration}`;
  const signingKey = hmacSha256hex(secretAccessKey, authPrefix);
  const canonicalHeaders = `host:${host}`;
  const canonicalRequest = ["POST", path, query, canonicalHeaders].join("\n");
  const signature = hmacSha256hex(signingKey, canonicalRequest);
  const authorization = `${authPrefix}/${"host"}/${signature}`;
  const json = await fetchJson(
    query === "" ? `https://${host}${path}` : `https://${host}${path}?${query}`,
    {
      method: "POST",
      headers: { authorization, "content-type": "application/json", host, accept: "application/json" },
      body: "",
    },
    "百度智能云",
  );
  const root = json && json.data && typeof json.data === "object" ? json.data : json;
  const amount = toNum(
    root.cashBalance ?? root.balance ?? root.availableBalance ?? root.amount ?? root.totalBalance,
  );
  if (amount === null) throw new Error("百度智能云响应里没有余额字段（cashBalance）");
  const currency = String(root.currency || "CNY").toUpperCase() === "USD" ? "USD" : "CNY";
  return { amount, currency, detail: root };
}

/**
 * Kimi（Moonshot）：GET /v1/users/me/balance。
 * 国内站 api.moonshot.cn、国际站 api.moonshot.ai 的 key 不通用，先国内后国际自动回退。
 */
async function kimiBalance(apiKey) {
  const headers = { authorization: "Bearer " + apiKey, accept: "application/json" };
  const sites = [
    { url: "https://api.moonshot.cn/v1/users/me/balance", currency: "CNY" },
    { url: "https://api.moonshot.ai/v1/users/me/balance", currency: "USD" },
  ];
  let lastError = null;
  for (const site of sites) {
    try {
      const json = await fetchJson(site.url, { headers }, "Kimi");
      const d = json && json.data && typeof json.data === "object" ? json.data : json;
      const amount = toNum(d.available_balance ?? d.cash_balance ?? d.balance);
      if (amount === null) throw new Error("Kimi 响应里没有余额字段（available_balance）");
      return { amount, currency: site.currency, detail: d };
    } catch (error) {
      lastError = error;
      const message = String((error && error.message) || "");
      // 只有"鉴权不对"才换站点；其它错误直接抛出
      const unauthorized = (error && error.status === 401) || /401|Invalid Authentication|unauthorized/i.test(message);
      if (!unauthorized) throw error;
    }
  }
  throw lastError || new Error("Kimi 余额查询失败");
}

/** 硅基流动：GET /v1/user/info。 */

/** 智谱 GLM：Coding 套餐用量（不是余额，单位 %）。 */
async function zhipuQuota(apiKey) {
  const json = await fetchJson(
    "https://open.bigmodel.cn/api/monitor/usage/quota/limit",
    { headers: { authorization: "Bearer " + apiKey, accept: "application/json" } },
    "智谱",
  );
  const msg = json && (json.msg || json.message) ? String(json.msg || json.message) : "";
  if (json && json.code && String(json.code) !== "200") {
    if (/coding plan/i.test(msg)) throw new Error("当前智谱账号未开通 GLM Coding 套餐（用量接口不可用）");
    throw new Error(msg || "智谱接口报错（code " + json.code + "）");
  }
  const data = json && json.data ? json.data : json;
  const limits = Array.isArray(data.limits) ? data.limits : [];
  let used = null;
  for (const item of limits) {
    const percentage = toNum(item && (item.percentage ?? item.usedPercent ?? item.used));
    if (percentage !== null) used = used === null ? percentage : Math.max(used, percentage);
  }
  if (used === null) throw new Error("智谱响应里没有用量字段（limits[].percentage）");
  return { amount: used, currency: "CNY", unit: "%", detail: data };
}

// ── provider 定义 ─────────────────────────────────────────
const PROVIDERS = [
  {
    id: "ark",
    label: "火山方舟",
    defaultAliases: "volcengine,volces,ark,doubao,huoshan,ep-",
    fields: [
      ["accessKey", "AccessKey"],
      ["secretKey", "SecretKey"],
    ],
    run: (c) => volcengineBalance(c.accessKey, c.secretKey),
  },
  {
    id: "aliyun",
    label: "阿里云",
    defaultAliases: "aliyun,dashscope,bailian,qwen,tongyi",
    fields: [
      ["accessKeyId", "AccessKeyId"],
      ["accessKeySecret", "AccessKeySecret"],
    ],
    run: (c) => aliyunBalance(c.accessKeyId, c.accessKeySecret),
  },
  {
    id: "tencent",
    label: "腾讯云",
    defaultAliases: "tencent,hunyuan,tencentcloud",
    fields: [
      ["secretId", "SecretId"],
      ["secretKey", "SecretKey"],
    ],
    run: (c) => tencentBalance(c.secretId, c.secretKey),
  },
  {
    id: "baidu",
    label: "百度智能云",
    defaultAliases: "baidu,qianfan,ernie",
    fields: [
      ["accessKeyId", "AccessKeyId"],
      ["secretAccessKey", "SecretAccessKey"],
    ],
    run: (c) => baiduBalance(c.accessKeyId, c.secretAccessKey),
  },
  {
    id: "kimi",
    label: "Kimi (Moonshot)",
    defaultAliases: "moonshot,kimi",
    fields: [["apiKey", "API Key"]],
    run: (c) => kimiBalance(c.apiKey),
  },
  {
    id: "zhipu",
    label: "智谱 GLM",
    defaultAliases: "zhipu,bigmodel,glm",
    fields: [["apiKey", "API Key"]],
    unit: "%",
    run: (c) => zhipuQuota(c.apiKey),
  },
];

function providerConfigured(provider, config) {
  const entry = config[provider.id];
  if (!entry || typeof entry !== "object") return false;
  return provider.fields.every(([key]) => typeof entry[key] === "string" && entry[key] !== "");
}

async function providerStatus(provider, config, refresh) {
  const fields = provider.fields.map(([key, label]) => ({
    key,
    label,
    tail: maskTail(config[provider.id] && config[provider.id][key]),
  }));
  if (!providerConfigured(provider, config)) {
    return { id: provider.id, label: provider.label, defaultAliases: provider.defaultAliases || "", configured: false, ok: false, amount: null, currency: "CNY", unit: provider.unit || "CNY", unsupported: provider.unsupported || null, error: null, errorZh: null, fields };
  }
  const cached = cache.get(provider.id);
  if (!refresh && cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return Object.assign({}, cached.value, { cached: true, fields, defaultAliases: provider.defaultAliases || "" });
  }
  try {
    const result = await provider.run(config[provider.id]);
    const value = {
      id: provider.id,
      label: provider.label,
      configured: true,
      ok: true,
      amount: result.amount,
      currency: result.currency,
      unit: result.unit || provider.unit || result.currency || "CNY",
      unsupported: provider.unsupported || null,
      detail: result.detail,
      error: null,
      errorZh: null,
      updatedAt: Date.now(),
    };
    cache.set(provider.id, { at: Date.now(), value });
    return Object.assign({}, value, { fields, defaultAliases: provider.defaultAliases || "" });
  } catch (error) {
    const raw = error && error.message ? error.message : String(error);
    const value = {
      id: provider.id,
      label: provider.label,
      configured: true,
      ok: false,
      amount: null,
      currency: "CNY",
      unit: provider.unit || "CNY",
      error: raw,
      errorZh: humanizeError(raw),
      updatedAt: Date.now(),
    };
    cache.set(provider.id, { at: Date.now(), value });
    return Object.assign({}, value, { fields, defaultAliases: provider.defaultAliases || "" });
  }
}

// ── 当前会话的厂商判定 ───────────────────────────────────
function selectionFromStream(sessionId) {
  if (sessionId && seenBySession.has(String(sessionId))) return seenBySession.get(String(sessionId));
  return lastSeen;
}

function currentSelection(ctx, sessionId, config, hint) {
  // 客户端传上来的 modelSelection（next ?? lastUsed）最及时：切模型立刻反映
  if (hint && typeof hint.provider === "string" && hint.provider !== "") {
    const model = typeof hint.model === "string" ? hint.model : null;
    return { source: "selection", provider: hint.provider, model, vendor: providerVendor(hint.provider, model, config) };
  }
  const fromStream = selectionFromStream(sessionId);
  if (fromStream && fromStream.provider) {
    return { source: "stream", provider: fromStream.provider, model: fromStream.model, vendor: providerVendor(fromStream.provider, fromStream.model, config) };
  }
  const pick = (sel) => {
    if (!sel || typeof sel !== "object") return null;
    const provider = typeof sel.provider === "string" ? sel.provider : null;
    const model = typeof sel.model === "string" ? sel.model : null;
    if (!provider && !model) return null;
    return { provider, model, vendor: providerVendor(provider, model, config) };
  };
  if (sessionId) {
    try {
      const agents = typeof ctx.get === "function" ? ctx.get("agents") : undefined;
      if (agents && typeof agents.get === "function") {
        const agent = agents.get(String(sessionId));
        const header = agent && agent.session ? agent.session.requestHeader() : null;
        const picked = pick(header && header.config);
        if (picked) return Object.assign({ source: "session" }, picked);
      }
    } catch {
      /* 回落到全局默认 */
    }
  }
  try {
    const agentDefaultModel = typeof ctx.get === "function" ? ctx.get("agentDefaultModel") : undefined;
    if (agentDefaultModel && typeof agentDefaultModel.currentSelection === "function") {
      const picked = pick(agentDefaultModel.currentSelection());
      if (picked) return Object.assign({ source: "default" }, picked);
    }
  } catch {
    /* 忽略 */
  }
  return null;
}

function normalizePin(value) {
  const allowed = ["auto", "all", "off"].concat(PROVIDERS.map((p) => p.id));
  return allowed.includes(value) ? value : "auto";
}

function maskedConfig(config) {
  const providers = {};
  for (const provider of PROVIDERS) {
    const entry = config[provider.id] || {};
    providers[provider.id] = {};
    for (const [key] of provider.fields) providers[provider.id][key] = maskTail(entry[key]);
    providers[provider.id].configured = providerConfigured(provider, config);
  }
  return {
    pin: normalizePin(config.pin),
    showDeepSeek: config.showDeepSeek === true,
    prices: (config.prices && typeof config.prices === "object") ? config.prices : {},
    aliases: (() => {
      const out = {};
      for (const provider of PROVIDERS) {
        const configured = config.aliases && typeof config.aliases[provider.id] === "string" ? config.aliases[provider.id] : "";
        out[provider.id] = configured;
      }
      return out;
    })(),
    providers,
  };
}

function mergeConfig(current, patch) {
  const next = Object.assign({}, current);
  if (patch && typeof patch === "object") {
    if (typeof patch.pin === "string") next.pin = normalizePin(patch.pin);
    if (typeof patch.showMode === "string") next.pin = normalizePin(patch.showMode === "all" ? "all" : "auto");
    if (typeof patch.showDeepSeek === "boolean") next.showDeepSeek = patch.showDeepSeek;
    if (patch.prices && typeof patch.prices === "object") {
      const cleaned = {};
      for (const [key, value] of Object.entries(patch.prices)) {
        if (!value || typeof value !== "object") continue;
        const input = Number(value.input);
        if (!Number.isFinite(input)) continue;
        const entry = { input };
        for (const field of ["cacheRead", "cacheWrite", "output", "peakMultiple"]) {
          const num = Number(value[field]);
          if (Number.isFinite(num)) entry[field] = num;
        }
        if (typeof value.currency === "string") entry.currency = value.currency.toUpperCase() === "USD" ? "USD" : "CNY";
        cleaned[String(key)] = entry;
      }
      next.prices = cleaned;
    }
    if (patch.aliases && typeof patch.aliases === "object") {
      const merged = Object.assign({}, current.aliases || {});
      for (const provider of PROVIDERS) {
        const value = patch.aliases[provider.id];
        if (typeof value === "string") merged[provider.id] = value.trim();
      }
      next.aliases = merged;
    }
    // 旧版本字段迁移
    if (typeof patch.arkAliases === "string") {
      next.aliases = Object.assign({}, next.aliases || current.aliases || {}, { ark: patch.arkAliases.trim() });
    }
    if (typeof patch.aliyunAliases === "string") {
      next.aliases = Object.assign({}, next.aliases || current.aliases || {}, { aliyun: patch.aliyunAliases.trim() });
    }
  }
  for (const provider of PROVIDERS) {
    const incoming = patch && typeof patch === "object" ? patch[provider.id] : undefined;
    if (incoming === undefined) continue;
    if (incoming === null) {
      delete next[provider.id];
      continue;
    }
    if (typeof incoming !== "object") throw new Error(provider.label + " 的配置必须是对象");
    const merged = Object.assign({}, current[provider.id] || {});
    for (const [key, value] of Object.entries(incoming)) {
      if (typeof value !== "string") throw new Error(provider.label + "." + key + " 必须是字符串");
      const trimmed = value.trim();
      if (trimmed === "") continue; // 空字符串表示保持原值
      merged[key] = trimmed;
    }
    next[provider.id] = merged;
  }
  return next;
}

// ── HTTP 工具与鉴权 ──────────────────────────────────────
function writeJson(res, status, body) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

function isLoopbackHostname(hostname) {
  if (hostname === "localhost" || hostname === "::1" || hostname === "[::1]") return true;
  const parts = hostname.split(".");
  if (parts.length !== 4 || parts[0] !== "127") return false;
  return parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) >= 0 && Number(p) <= 255);
}

function isTrusted(req) {
  const host = req.headers.host;
  if (!host) return false;
  if (!isLoopbackHostname(host.split(":")[0])) return false;
  if (req.headers["sec-fetch-site"] === "cross-site") return false;
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/**
 * 鉴权分两档：
 * - 读（余额/配置脱敏/诊断）：只要求本机回环 + 非跨站，浏览器和本机 curl 都能读（不涉及凭证原文）。
 * - 写（保存凭证）：额外要求浏览器 Origin 头与 Host 一致，或携带注入 token；
 *   裸 curl 没有 Origin，因此写不进来。
 */
function hasBrowserOrigin(req) {
  const origin = req.headers.origin;
  const host = req.headers.host;
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

function hasRouteToken(req) {
  const token = req.headers["x-dsh-mb-token"];
  return typeof token === "string" && token !== "" && token === ROUTE_TOKEN;
}

function isAuthorizedWrite(req) {
  if (hasRouteToken(req)) return true;
  if (hasBrowserOrigin(req)) return true;
  // Electron 的同源 POST 不总带 Origin；浏览器 JS 会带这个自定义标记头，
  // 裸 curl 需要刻意伪造，写接口因此默认对外关闭。
  return req.headers["x-dsh-mb-write"] === "1";
}

/** 宿主 Context，用于惰性取回答 connection 服务。 */
let hostCtx = null;
let hostConnection = null;
let hostConnectionLooked = false;

/**
 * DSH 宿主准入层（connection 服务）：Host/Origin 围栏 + 已认证 Peer。
 * 这是权威门禁，插件自己的 loopback 检查只作为额外一层。
 */
function hostAdmission(req) {
  if (!hostConnectionLooked && hostCtx && typeof hostCtx.get === "function") {
    hostConnectionLooked = true;
    try {
      hostConnection = hostCtx.get("connection") || null;
    } catch {
      hostConnection = null;
    }
  }
  if (!hostConnection) return 0;
  try {
    if (typeof hostConnection.requestRejection === "function") {
      const rejection = hostConnection.requestRejection(req);
      return typeof rejection === "number" ? rejection : 0;
    }
    if (typeof hostConnection.admit === "function") {
      const admission = hostConnection.admit(req);
      return admission && typeof admission === "object" && "rejection" in admission ? admission.rejection || 0 : 0;
    }
  } catch {
    return 0;
  }
  return 0;
}

function guard(req, res, options) {
  const rejection = hostAdmission(req);
  if (rejection) {
    writeJson(res, rejection === 401 ? 401 : 403, { ok: false, error: rejection === 401 ? "unauthorized" : "forbidden" });
    return false;
  }
  if (!isTrusted(req)) {
    writeJson(res, 403, { ok: false, error: "forbidden" });
    return false;
  }
  if (options && options.write && !isAuthorizedWrite(req)) {
    writeJson(res, 403, { ok: false, error: "forbidden: browser origin required to write" });
    return false;
  }
  return true;
}

async function readJsonBody(req, limit = 64 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error("请求体过大");
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (text === "") return {};
  return JSON.parse(text);
}

/** 供离线校验/测试使用（不参与宿主插件契约）。 */
export const __test = {
  volcengineBalance,
  aliyunBalance,
  tencentBalance,
  baiduBalance,
  kimiBalance,
  zhipuQuota,
  mergeConfig,
  maskedConfig,
  toNum,
  providerVendor,
  humanizeError,
  normalizePin,
  vendorFromUrl,
  findCost,
  loadPricing,
  sessionSpend,
  recordUsage,
};

export function apply(ctx) {
  hostCtx = ctx;
  hydrateUsage();
  void loadPricing().catch(() => {});
  // 把路由 token 注入 index.html，浏览器端才能带上来
  ctx.effect(() => {
    if (!ctx.webServer || typeof ctx.webServer.tapIndex !== "function") return () => {};
    return ctx.webServer.tapIndex((html) =>
      String(html).replace(
        "</head>",
        `<script>window.${TOKEN_ENV_KEY}=${JSON.stringify(ROUTE_TOKEN)}</script></head>`,
      ),
    );
  }, "dsh-multi-balance: inject route token");

  // 记录每次真实请求的 provider/model（切模型/切会话都能跟上）
  ctx.effect(
    () =>
      ctx.on("llm/stream", function (options, next) {
        try {
          const provider = options && options.provider ? String(options.provider) : null;
          const model = options && options.model ? String(options.model) : null;
          const sid = options && options.sessionId ? String(options.sessionId) : null;
          if (provider) {
            const entry = { provider, model, at: Date.now() };
            if (sid) seenBySession.set(sid, entry);
            lastSeen = entry;
          }
        } catch {
          /* 记录失败不影响请求 */
        }
        const upstream = next();
        return (async function* () {
          let usage = null;
          try {
            for await (const chunk of upstream) {
              if (chunk && chunk.type === "usage" && chunk.usage) usage = chunk.usage;
              yield chunk;
            }
          } finally {
            if (usage) {
              try {
                recordUsage(options, usage);
              } catch {
                /* 记账失败不影响请求 */
              }
            }
          }
        })();
      }),
    "dsh-multi-balance: llm stream selection tap",
  );

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: "exact",
        path: "/dsh-multi-balance/status",
        handler: async (req, res) => {
          if (!guard(req, res)) return;
          try {
            const url = new URL(req.url ?? "/", "http://dsh.internal");
            const refresh = url.searchParams.get("refresh") === "1";
            const sessionId = url.searchParams.get("sessionId");
            const hint = {
              provider: url.searchParams.get("provider") || "",
              model: url.searchParams.get("model") || "",
            };
            const config = loadConfig();
            const providers = [];
            for (const provider of PROVIDERS) providers.push(await providerStatus(provider, config, refresh));
            writeJson(res, 200, {
              ok: true,
              providers,
              config: maskedConfig(config),
              current: currentSelection(ctx, sessionId, config, hint),
              spend: sessionSpend(sessionId, config),
              at: Date.now(),
            });
          } catch (error) {
            writeJson(res, 500, { ok: false, error: error && error.message ? error.message : String(error) });
          }
        },
      }),
    "dsh-multi-balance: status route",
  );

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: "exact",
        path: "/dsh-multi-balance/config",
        handler: async (req, res) => {
          if (!guard(req, res, { write: req.method === "POST" })) return;
          if (req.method === "GET") return writeJson(res, 200, { ok: true, config: maskedConfig(loadConfig()) });
          if (req.method !== "POST") return writeJson(res, 405, { ok: false, error: "method not allowed" });
          try {
            const body = await readJsonBody(req);
            const next = mergeConfig(loadConfig(), body);
            saveConfig(next);
            cache.clear();
            writeJson(res, 200, { ok: true, config: maskedConfig(next) });
          } catch (error) {
            writeJson(res, 400, { ok: false, error: error && error.message ? error.message : String(error) });
          }
        },
      }),
    "dsh-multi-balance: config route",
  );

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: "exact",
        path: "/dsh-multi-balance/debug",
        handler: async (req, res) => {
          if (!guard(req, res, { write: req.method === "POST" })) return;
          if (req.method === "GET") return writeJson(res, 200, { ok: true, entries: debugLog });
          try {
            const body = await readJsonBody(req);
            recordDebug(body && typeof body === "object" ? body : { raw: String(body) });
            writeJson(res, 200, { ok: true });
          } catch (error) {
            writeJson(res, 400, { ok: false, error: error && error.message ? error.message : String(error) });
          }
        },
      }),
    "dsh-multi-balance: debug route",
  );
}
