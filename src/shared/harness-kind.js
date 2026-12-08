'use strict';

/*
 * Harness 类型注册表（T-058）。
 *
 * exclusive（排他）：官方订阅 / 官方桌面版，只配自己的官方源；不借同角色的模型 API。
 *   Kimi Work 永不挂 Kimi API；Codex 不挂 DeepSeek；Cursor 只认 Cursor 订阅。
 * open（通用）：可以接官方计划、模型 API 或中转站，额度归源仍按实际配置。
 *
 * 未知宿主回落 open（不误伤自定义 agent）。family 徽标沿用 providers.TYPE_META.family：
 *   harness → official、api → API、relay → 中转。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HarnessKind = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const HARNESS = {
    codex: { kind: 'exclusive', label: 'Codex', officialType: 'codex', note: '官方订阅，仅 OpenAI' },
    kimi: { kind: 'exclusive', label: 'Kimi Work', officialType: 'kimi', note: '官方桌面版，仅 Kimi' },
    antigravity: { kind: 'exclusive', label: 'Antigravity', officialType: 'antigravity' },
    cursor: { kind: 'exclusive', label: 'Cursor', officialType: 'cursor', note: '订阅制，模型由 Cursor 路由' },
    zcode: { kind: 'open', label: 'ZCode' },
    claude: { kind: 'open', label: 'Claude Code' },
    gemini: { kind: 'open', label: 'Gemini CLI' },
    dsh: { kind: 'open', label: 'DSH' },
    workbuddy: { kind: 'open', label: 'WorkBuddy' },
    pi: { kind: 'open', label: 'Pi' },
    opencode: { kind: 'open', label: 'OpenCode' },
    qwen: { kind: 'open', label: '千问' },
  };

  const BADGES = {
    harness: { kind: 'official', label: '官方' },
    // 兼容直接写 official 的调用方（渲染层/测试），避免同一语义两个名字。
    official: { kind: 'official', label: '官方' },
    api: { kind: 'api', label: 'API' },
    relay: { kind: 'relay', label: '中转' },
  };

  function keyOf(host) {
    return String(host == null ? '' : host).trim().toLowerCase();
  }

  function harnessKind(host) {
    const id = keyOf(host);
    const hit = HARNESS[id];
    if (hit) return { ...hit };
    const label = String(host == null ? '' : host).trim() || '未知';
    return { kind: 'open', label, note: '' };
  }

  function isExclusive(host) {
    return harnessKind(host).kind === 'exclusive';
  }

  /**
   * 排他宿主只返回自己官方类型的启用源 id；通用宿主返回 null（沿用现有路由规则）。
   * 显式配置的非官方源（例如 Codex 走中转）由调用方按 matched route 另行保留，
   * 这里是严格的「官方源」清单，不能拿它冒充中转配置。
   */
  function officialProviderIds(/* { host, providers, route } */ options) {
    const source = options && typeof options === 'object' ? options : {};
    const info = harnessKind(source.host);
    if (info.kind !== 'exclusive' || !info.officialType) return null;
    const list = Array.isArray(source.providers) ? source.providers : [];
    return list.filter((provider) => provider && provider.id && provider.type === info.officialType)
      .map((provider) => provider.id);
  }

  function sourceBadge(family) {
    if (family == null) return null;
    const hit = BADGES[keyOf(family)];
    return hit ? { ...hit } : null;
  }

  /** 设置页/测试用的只读表副本；改注册表只改这里。 */
  function all() {
    return Object.fromEntries(Object.entries(HARNESS).map(([id, info]) => [id, { ...info }]));
  }

  return { HARNESS, harnessKind, isExclusive, officialProviderIds, sourceBadge, all };
});
