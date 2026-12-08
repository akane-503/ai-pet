'use strict';
(function (root) {
  const nativeSources = { cursor: 'cursor', deepseek: 'deepseek', kimi: 'kimi' };
  const officialSources = { ...nativeSources, claude: 'claude-oauth', codex: 'codex', gemini: 'gemini', zcode: 'zhipu' };

  function sourceFor({ tool, route, providers, toolFor, requireExplicit = false }) {
    if (!tool) return null;
    if (route?.mode === 'matched') return providers.find((provider) => provider.id === route.id) || null;
    if (route && !['manual', 'official'].includes(route.mode)) return null;
    const nativeType = nativeSources[tool];
    const matches = providers.filter((provider) => {
      if (!provider.type) return false;
      if (!requireExplicit) return (toolFor(provider) || (provider.type === nativeType ? tool : null)) === tool;
      if (provider.quotaTool && provider.quotaTool !== tool) return false;
      if (route?.mode === 'official') return provider.type === officialSources[tool] && provider.auth !== 'relay';
      return provider.quotaTool === tool
        || (provider.type === nativeType && !(tool === 'cursor' && provider.cookie));
    });
    return matches.length === 1 ? matches[0] : null;
  }

  function quotaVariant({ character, snapshot, retrying, now, freshUntil }) {
    if (!snapshot || !(freshUntil > now)) return null;
    if (character === 'zcode' && retrying && (!snapshot.ok || snapshot.stale)) return { variant: 'retry', expiresAt: freshUntil };
    if (!snapshot.ok || snapshot.stale || snapshot.source === 'session-log') return null;
    if (snapshot.balance === 0 && !snapshot.extra?.unlimited) return { variant: 'rest', expiresAt: freshUntil };
    let lastReset = 0;
    for (const window of snapshot.windows || []) {
      const resetsAt = window.resetsAt * 1000;
      if (window.key !== 'context' && !window.expired && Number.isFinite(window.usedPercent) && window.usedPercent >= 100 && resetsAt > now) {
        lastReset = Math.max(lastReset, resetsAt);
      }
    }
    return lastReset ? { variant: 'rest', expiresAt: Math.min(freshUntil, lastReset) } : null;
  }

  const variants = {
    'deepseek-classic': ['rest'], zcode: ['rest', 'retry'],
    mimo: ['rest'], hy: ['rest'], qwen: ['rest'], kimi: ['rest'], grok: ['rest'], qoder: ['rest'],
    codex: ['complete'], claude: ['signin'], gemini: ['working'],
  };
  function defaultSkin(character) { return character === 'deepseek' ? 'deepseek-classic' : character; }
  function supportsVariant(skin, variant) {
    return Object.hasOwn(variants, skin) && variants[skin].includes(variant);
  }
  function supportsQuotaRest(character) { return supportsVariant(defaultSkin(character), 'rest'); }

  function selectImage({ character, appearance, images, portrait, now }) {
    const skin = character === 'deepseek' && appearance.deepseekSkin === 'chibi' && images['deepseek-chibi']
      ? 'deepseek-chibi' : defaultSkin(character);
    const customPath = (id) => {
      const configured = appearance.customImages?.[id];
      return configured && String(configured).replace(/\\/g, '/') === images[id] ? images[id] : null;
    };
    const custom = customPath(character) || customPath(skin);
    const base = custom || images[skin] || images[character] || images['deepseek-classic'];
    const hasState = !custom && portrait?.expiresAt > now && supportsVariant(skin, portrait.variant);
    const variant = hasState && images[skin + '-' + portrait.variant];
    return { src: variant || base, base };
  }

  const api = { sourceFor, quotaVariant, supportsQuotaRest, selectImage };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PetPortrait = api;
})(typeof globalThis === 'object' ? globalThis : this);
