'use strict';

/*
 * 提醒门槛（quiet / toast / bubble）。
 *
 * 用户反馈：后台额度/任务变化不要莫名其妙弹气泡，只在「用的时候」提醒。
 * 规则：
 *   - quiet（默认）：只有相关宿主最近 15 分钟有活动，或用户正在与桌宠/面板/值守条交互时才弹气泡；
 *     其余只更新状态环/角标。
 *   - toast：走系统通知（Electron Notification），不抢焦点。
 *   - bubble：全部气泡。
 *   - 冷却：全局气泡 10 分钟 1 条；同宿主 30 分钟 1 条；「N 项等你确认」每天 1 次。
 *
 * 纯函数模块：不读 Electron、不写文件；策略状态由调用方（state.data.alertPolicy）持久化。
 */

const MODES = Object.freeze(['quiet', 'toast', 'bubble']);
const HOST_ACTIVE_MS = 15 * 60 * 1000;
const GLOBAL_POPUP_MS = 10 * 60 * 1000;
const HOST_POPUP_MS = 30 * 60 * 1000;
const DIGEST_POPUP_MS = 24 * 60 * 60 * 1000;

/** provider / 当前工具 → 团队宿主（与 team-radar 的 HOST_CHARACTER 同口径）。 */
const PROVIDER_HOST = Object.freeze({
  codex: 'codex',
  cursor: 'cursor',
  zhipu: 'zcode',
  deepseek: 'dsh',
  relay: 'claude',
  'claude-oauth': 'claude',
  claude: 'claude',
  gemini: 'gemini',
  antigravity: 'antigravity',
  kimi: 'kimi',
});
const TOOL_HOST = Object.freeze({
  codex: 'codex', cursor: 'cursor', zcode: 'zcode', dsh: 'dsh', deepseek: 'dsh',
  claude: 'claude', gemini: 'gemini', antigravity: 'antigravity', kimi: 'kimi',
});

function normalizeMode(value) {
  return MODES.includes(value) ? value : 'quiet';
}

/**
 * 充值卡 / 重置卡 / 送额度这类罕见的正向卡片事件。
 * 只有 gift 主动说；low（快用完）与 reset（周期正常重置）仍走静默路径。
 */
function isCardEvent(kind) {
  return kind === 'gift';
}

function emptyPolicy() {
  return { version: 1, lastPopupAt: '', lastPopupByHost: {}, lastDigestAt: '' };
}

function normalizePolicy(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const byHost = source.lastPopupByHost && typeof source.lastPopupByHost === 'object' && !Array.isArray(source.lastPopupByHost)
    ? { ...source.lastPopupByHost } : {};
  return {
    version: 1,
    lastPopupAt: typeof source.lastPopupAt === 'string' ? source.lastPopupAt : '',
    lastPopupByHost: byHost,
    lastDigestAt: typeof source.lastDigestAt === 'string' ? source.lastDigestAt : '',
  };
}

function hostForProvider(provider) {
  if (!provider || typeof provider !== 'object') return '';
  return PROVIDER_HOST[provider.type] || PROVIDER_HOST[provider.id] || '';
}

function hostForTool(tool) {
  return TOOL_HOST[tool] || '';
}

/** 宿主最近是否有活动（活动心跳或正在跑的 run）。 */
function hostActiveFromItems(items, host, now = Date.now(), maxAgeMs = HOST_ACTIVE_MS) {
  for (const item of (Array.isArray(items) ? items : [])) {
    if (!item || typeof item !== 'object') continue;
    if (host && item.host !== host) continue;
    if (item.run && item.run.running) return true;
    const at = Date.parse(item.lastActivityAt || '');
    if (Number.isFinite(at) && now - at >= 0 && now - at <= maxAgeMs) return true;
  }
  return false;
}

/** 当前提醒方式下该走哪个通道；null = 只更新角标，不弹。 */
function popupChannel({ mode, hostActive = false, interacting = false } = {}) {
  const normalized = normalizeMode(mode);
  if (normalized === 'bubble') return 'bubble';
  if (normalized === 'toast') return 'toast';
  return hostActive || interacting ? 'bubble' : null;
}

/**
 * 判定这一次提醒能不能弹。
 * @returns {{ allow:boolean, channel:'bubble'|'toast'|null, reason:string, policy:object }}
 *   reason: ok | inactive | quiet-hours | global-cooldown | host-cooldown | digest-cooldown
 */
function gate(options = {}) {
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const policy = normalizePolicy(options.policy);
  const digest = !!options.digest;
  const channel = popupChannel({
    mode: options.mode,
    hostActive: !!options.hostActive,
    interacting: !!options.interacting,
  });
  if (options.quiet) return { allow: false, channel: null, reason: 'quiet-hours', policy };
  if (!channel) return { allow: false, channel: null, reason: 'inactive', policy };
  // 额度类提醒要求宿主仍活跃或在用；耗尽且没人碰的中转站不能弹（toast/bubble 模式也一样）。
  if (options.activeOnly && !options.hostActive && !options.interacting) {
    return { allow: false, channel: null, reason: 'inactive', policy };
  }
  if (digest) {
    const last = Date.parse(policy.lastDigestAt);
    if (Number.isFinite(last) && now - last < DIGEST_POPUP_MS) {
      return { allow: false, channel: null, reason: 'digest-cooldown', policy };
    }
    policy.lastDigestAt = new Date(now).toISOString();
    return { allow: true, channel, reason: 'ok', policy };
  }
  const globalLast = Date.parse(policy.lastPopupAt);
  if (Number.isFinite(globalLast) && now - globalLast < GLOBAL_POPUP_MS) {
    return { allow: false, channel: null, reason: 'global-cooldown', policy };
  }
  const host = typeof options.host === 'string' ? options.host : '';
  if (host) {
    const hostLast = Date.parse(policy.lastPopupByHost[host] || '');
    if (Number.isFinite(hostLast) && now - hostLast < HOST_POPUP_MS) {
      return { allow: false, channel: null, reason: 'host-cooldown', policy };
    }
  }
  policy.lastPopupAt = new Date(now).toISOString();
  if (host) policy.lastPopupByHost[host] = policy.lastPopupAt;
  return { allow: true, channel, reason: 'ok', policy };
}

module.exports = {
  MODES,
  HOST_ACTIVE_MS,
  GLOBAL_POPUP_MS,
  HOST_POPUP_MS,
  DIGEST_POPUP_MS,
  normalizeMode,
  isCardEvent,
  emptyPolicy,
  normalizePolicy,
  hostForProvider,
  hostForTool,
  hostActiveFromItems,
  popupChannel,
  gate,
};
