'use strict';
/*
 * 立绘按显示尺寸分档（T-067）：把 `assets/characters/<name>.png` 换成
 * `assets/characters/tiers/<name>@<档位>.webp` 的**纯字符串**解析器。
 *
 * 纯函数、无副作用：不读文件系统、不依赖 window / document / Electron，
 * 所以 `node:test` 可以直接 require，渲染层可以用 <script> 挂到 window.PortraitTier。
 *
 * 本模块**只负责挑档与拼路径**，不负责加载/解码/缓存；调用点接入由后续任务完成。
 *
 * 约定：
 *   - 输入既可以是绝对路径（`D:\app\assets\characters\zcode.png`、`D:/app/...`），
 *     也可以是 `file:///` URL，也可以是相对路径（`assets/characters/zcode.png`）。
 *   - 返回值格式与输入一致：传路径返路径，传 URL 返 URL，并保留输入的路径分隔符风格。
 *   - 任何"拿不准"的情况一律**原样返回输入**（安全兜底），绝不抛异常。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.PortraitTier = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  /** 可用档位（长边像素），升序。 */
  const TIERS = Object.freeze([128, 256, 512]);

  /** 档位产物目录相对 `assets/characters/` 的片段。 */
  const TIER_DIR_NAME = 'tiers';

  /**
   * 档位产物目录，供调用方拼路径（避免各窗口各写一遍字符串）。
   * 返回带正斜杠的相对路径 `assets/characters/tiers`；Windows 下正斜杠同样可用，
   * 拼 `file:///` URL 时也不需要再转义。
   */
  function tierDir() {
    return 'assets/characters/' + TIER_DIR_NAME;
  }

  /**
   * 按需要的像素数挑档。
   * @param {number} need 需要的像素（长边）
   * @returns {number|null} 最小的不小于 need 的档位；need 超过最大档或非法时返回 null（=用原图）
   */
  function pickTier(need) {
    if (!Number.isFinite(need) || need <= 0) return null;
    for (const tier of TIERS) if (tier >= need) return tier;
    return null;
  }

  /** 拆出 `file:///` 前缀（保留原样用于回拼）。 */
  function splitUrlPrefix(input) {
    const match = /^(file:\/\/\/?)/i.exec(input);
    if (!match) return { prefix: '', rest: input };
    return { prefix: match[1], rest: input.slice(match[1].length) };
  }

  function samePath(a, b) {
    return typeof a === 'string' && typeof b === 'string' && a === b;
  }

  /**
   * @param {{ file?: string, displayPx?: number, dpr?: number, customImages?: string|string[] }} [input]
   * @returns {string} 分档产物路径/URL；拿不准时原样返回 `file`
   */
  function portraitTierUrl(input) {
    const source = input && typeof input === 'object' ? input : {};
    const file = source.file;
    if (typeof file !== 'string' || file === '') return file;

    // 自定义用户图片（customImages 指向的任意外部路径）一律不替换。
    const custom = source.customImages;
    if (typeof custom === 'string') {
      if (samePath(file, custom)) return file;
    } else if (Array.isArray(custom)) {
      for (const item of custom) if (samePath(file, item)) return file;
    }

    // displayPx 缺失或非正数 → 原图（安全兜底，不抛）。
    const displayPx = source.displayPx;
    if (typeof displayPx !== 'number' || !Number.isFinite(displayPx) || displayPx <= 0) return file;

    // dpr 缺省 / 非法 → 1。
    const dpr = source.dpr;
    const scale = typeof dpr === 'number' && Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
    const tier = pickTier(Math.ceil(displayPx * scale));
    if (tier === null) return file; // 超过最大档 → 用原图

    const { prefix, rest } = splitUrlPrefix(file);
    if (rest === '') return file;
    const sep = rest.indexOf('\\') >= 0 ? '\\' : '/';
    const segments = rest.split(/[\\/]/);
    if (segments.length < 3) return file;

    // 找最后一处 `assets` / `characters` 相邻对；必须紧跟文件名（目录直下的立绘）。
    let dirIndex = -1;
    for (let i = 0; i + 1 < segments.length; i += 1) {
      if (segments[i].toLowerCase() === 'assets' && segments[i + 1].toLowerCase() === 'characters') dirIndex = i;
    }
    if (dirIndex < 0) return file; // 不是内置立绘 → 原样
    const nameIndex = dirIndex + 2;
    if (nameIndex !== segments.length - 1) return file; // 深层子目录 / 已在 tiers/ 内 → 原样

    const name = segments[nameIndex];
    if (name.toLowerCase() === TIER_DIR_NAME) return file; // 已在 tiers/ 目录内 → 原样
    if (!/\.png$/i.test(name)) return file; // 非 .png（含 .gif）→ 原样
    const base = name.slice(0, -4);
    if (base === '') return file;

    const out = segments.slice();
    out.splice(nameIndex, 1, TIER_DIR_NAME, base + '@' + tier + '.webp');
    return prefix + out.join(sep);
  }

  return { TIERS, TIER_DIR_NAME, tierDir, pickTier, portraitTierUrl };
});
