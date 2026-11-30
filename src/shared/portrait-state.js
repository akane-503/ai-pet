'use strict';
(function (root) {
  function sourceFor({ tool, route, providers, toolFor }) {
    if (!tool) return null;
    if (route?.mode === 'matched') return providers.find((provider) => provider.id === route.id) || null;
    if (route && !['manual', 'official'].includes(route.mode)) return null;
    const nativeType = { cursor: 'cursor', deepseek: 'deepseek' }[tool];
    const matches = providers.filter((provider) => (toolFor(provider) || (provider.type === nativeType ? tool : null)) === tool);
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
      if (!window.expired && Number.isFinite(window.usedPercent) && window.usedPercent >= 100 && resetsAt > now) {
        lastReset = Math.max(lastReset, resetsAt);
      }
    }
    return lastReset ? { variant: 'rest', expiresAt: Math.min(freshUntil, lastReset) } : null;
  }

  const variants = {
    'deepseek-classic': ['rest'], zcode: ['rest', 'retry'],
    codex: ['complete'], claude: ['signin'], gemini: ['working'],
  };

  function selectImage({ character, appearance, images, portrait, now }) {
    const skin = character === 'deepseek' ? (appearance.deepseekSkin === 'chibi' && images['deepseek-chibi']
      ? 'deepseek-chibi' : 'deepseek-classic') : character;
    const customPath = (id) => {
      const configured = appearance.customImages?.[id];
      return configured && String(configured).replace(/\\/g, '/') === images[id] ? images[id] : null;
    };
    const custom = customPath(character) || customPath(skin);
    const base = custom || images[skin] || images[character] || images['deepseek-classic'];
    const hasState = !custom && portrait?.expiresAt > now && variants[skin]?.includes(portrait.variant);
    const variant = hasState && images[skin + '-' + portrait.variant];
    return { src: variant || base, base };
  }

  const api = { sourceFor, quotaVariant, selectImage };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PetPortrait = api;
})(typeof globalThis === 'object' ? globalThis : this);
