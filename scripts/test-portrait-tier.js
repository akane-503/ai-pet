'use strict';
/*
 * T-067 立绘分档解析器 + 产物完整性测试（node:test，纯 node，不依赖 Electron / Python）。
 *
 * 运行：node --test scripts/test-portrait-tier.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const {
  TIERS,
  tierDir,
  pickTier,
  portraitTierUrl
} = require('../src/shared/portrait-tier.js');

const ROOT = path.resolve(__dirname, '..');
const SRC_DIR = path.join(ROOT, 'assets', 'characters');
const TIER_DIR = path.join(SRC_DIR, 'tiers');

/* ------------------------------------------------------------------ *
 * A. 解析器分支（纯字符串，不碰磁盘）
 * ------------------------------------------------------------------ */

test('导出 TIERS = [128, 256, 512] 且 tierDir 指向 assets/characters/tiers', () => {
  assert.deepEqual([...TIERS], [128, 256, 512]);
  assert.equal(tierDir(), 'assets/characters/tiers');
  assert.ok(Object.isFrozen(TIERS));
});

test('need ≤ 128 → 128 档', () => {
  const file = 'D:/app/assets/characters/zcode.png';
  assert.equal(portraitTierUrl({ file, displayPx: 1 }), 'D:/app/assets/characters/tiers/zcode@128.webp');
  assert.equal(portraitTierUrl({ file, displayPx: 44 }), 'D:/app/assets/characters/tiers/zcode@128.webp');
  assert.equal(portraitTierUrl({ file, displayPx: 128 }), 'D:/app/assets/characters/tiers/zcode@128.webp');
  // 桌宠 200×240：长边 240 仍然落在 256 档，取 256（这里只验证 ≤128 的边界）
  assert.equal(portraitTierUrl({ file, displayPx: 100 }), 'D:/app/assets/characters/tiers/zcode@128.webp');
});

test('need 129–256 → 256 档', () => {
  const file = 'D:/app/assets/characters/claude.png';
  assert.equal(portraitTierUrl({ file, displayPx: 129 }), 'D:/app/assets/characters/tiers/claude@256.webp');
  assert.equal(portraitTierUrl({ file, displayPx: 200, dpr: 1 }), 'D:/app/assets/characters/tiers/claude@256.webp');
  assert.equal(portraitTierUrl({ file, displayPx: 256 }), 'D:/app/assets/characters/tiers/claude@256.webp');
});

test('need 257–512 → 512 档', () => {
  const file = 'D:/app/assets/characters/mistral.png';
  assert.equal(portraitTierUrl({ file, displayPx: 257 }), 'D:/app/assets/characters/tiers/mistral@512.webp');
  assert.equal(portraitTierUrl({ file, displayPx: 512 }), 'D:/app/assets/characters/tiers/mistral@512.webp');
});

test('need > 512 → 原图（不替换）', () => {
  const file = 'D:/app/assets/characters/deepseek-classic.png';
  assert.equal(portraitTierUrl({ file, displayPx: 513 }), file);
  assert.equal(portraitTierUrl({ file, displayPx: 900 }), file);
  assert.equal(portraitTierUrl({ file, displayPx: 240, dpr: 3 }), file);
});

test('dpr 缺省 / 非法 → 按 1 处理', () => {
  const file = 'D:/app/assets/characters/zcode.png';
  assert.equal(portraitTierUrl({ file, displayPx: 100 }), 'D:/app/assets/characters/tiers/zcode@128.webp');
  assert.equal(portraitTierUrl({ file, displayPx: 100, dpr: undefined }), 'D:/app/assets/characters/tiers/zcode@128.webp');
  assert.equal(portraitTierUrl({ file, displayPx: 100, dpr: null }), 'D:/app/assets/characters/tiers/zcode@128.webp');
  assert.equal(portraitTierUrl({ file, displayPx: 100, dpr: 0 }), 'D:/app/assets/characters/tiers/zcode@128.webp');
  assert.equal(portraitTierUrl({ file, displayPx: 100, dpr: NaN }), 'D:/app/assets/characters/tiers/zcode@128.webp');
  assert.equal(portraitTierUrl({ file, displayPx: 100, dpr: -2 }), 'D:/app/assets/characters/tiers/zcode@128.webp');
  // 对照：dpr = 1 与缺省结果一致
  assert.equal(
    portraitTierUrl({ file, displayPx: 300, dpr: 1 }),
    portraitTierUrl({ file, displayPx: 300 })
  );
});

test('dpr = 1.5 时向上取整（Math.ceil）', () => {
  const file = 'D:/app/assets/characters/zcode.png';
  // 85 * 1.5 = 127.5 → 128
  assert.equal(portraitTierUrl({ file, displayPx: 85, dpr: 1.5 }), 'D:/app/assets/characters/tiers/zcode@128.webp');
  // 86 * 1.5 = 129 → 256
  assert.equal(portraitTierUrl({ file, displayPx: 86, dpr: 1.5 }), 'D:/app/assets/characters/tiers/zcode@256.webp');
  // 100 * 1.5 = 150 → 256
  assert.equal(portraitTierUrl({ file, displayPx: 100, dpr: 1.5 }), 'D:/app/assets/characters/tiers/zcode@256.webp');
  // 341 * 1.5 = 511.5 → 512
  assert.equal(portraitTierUrl({ file, displayPx: 341, dpr: 1.5 }), 'D:/app/assets/characters/tiers/zcode@512.webp');
  // 342 * 1.5 = 513 → 原图
  assert.equal(portraitTierUrl({ file, displayPx: 342, dpr: 1.5 }), file);
  // 18 * 1.5 = 27 → 128（模块树头像）
  assert.equal(portraitTierUrl({ file, displayPx: 18, dpr: 1.5 }), 'D:/app/assets/characters/tiers/zcode@128.webp');
});

test('非内置立绘路径原样返回', () => {
  const cases = [
    'D:/app/assets/other/zcode.png',
    'D:/app/assets/characters-extra/zcode.png',
    'C:\\Users\\me\\Pictures\\my-pet.png',
    'D:/app/assets/characters/sub/dir/zcode.png',
    '/home/me/assets/characters',
    'zcode.png'
  ];
  for (const file of cases) {
    assert.equal(portraitTierUrl({ file, displayPx: 200 }), file, file);
  }
});

test('.gif（及其他非 .png 扩展名）原样返回', () => {
  const gif = 'D:/app/assets/characters/headpat-zcode.gif';
  assert.equal(portraitTierUrl({ file: gif, displayPx: 200 }), gif);
  const webp = 'D:/app/assets/characters/zcode.webp';
  assert.equal(portraitTierUrl({ file: webp, displayPx: 200 }), webp);
  const jpg = 'D:/app/assets/characters/zcode.jpg';
  assert.equal(portraitTierUrl({ file: jpg, displayPx: 200 }), jpg);
});

test('已经位于 tiers/ 目录内的路径原样返回', () => {
  const tiered = 'D:/app/assets/characters/tiers/zcode@128.webp';
  assert.equal(portraitTierUrl({ file: tiered, displayPx: 44 }), tiered);
  const pngInTiers = 'D:/app/assets/characters/tiers/zcode.png';
  assert.equal(portraitTierUrl({ file: pngInTiers, displayPx: 44 }), pngInTiers);
});

test('file:/// URL 输入 → file:/// URL 输出，前缀保留', () => {
  assert.equal(
    portraitTierUrl({ file: 'file:///D:/app/assets/characters/zcode.png', displayPx: 44 }),
    'file:///D:/app/assets/characters/tiers/zcode@128.webp'
  );
  assert.equal(
    portraitTierUrl({ file: 'file:///D:/app/assets/characters/zcode.png', displayPx: 300 }),
    'file:///D:/app/assets/characters/tiers/zcode@512.webp'
  );
  // 大小写不敏感的 scheme 也原样保留
  assert.equal(
    portraitTierUrl({ file: 'FILE:///D:/app/assets/characters/zcode.png', displayPx: 44 }),
    'FILE:///D:/app/assets/characters/tiers/zcode@128.webp'
  );
  // 需要原图时 URL 也原样返回
  assert.equal(
    portraitTierUrl({ file: 'file:///D:/app/assets/characters/zcode.png', displayPx: 900 }),
    'file:///D:/app/assets/characters/zcode.png'
  );
});

test('Windows 反斜杠风格保留；正斜杠风格保留', () => {
  assert.equal(
    portraitTierUrl({ file: 'D:\\app\\assets\\characters\\zcode.png', displayPx: 44 }),
    'D:\\app\\assets\\characters\\tiers\\zcode@128.webp'
  );
  assert.equal(
    portraitTierUrl({ file: 'D:/app/assets/characters/zcode.png', displayPx: 44 }),
    'D:/app/assets/characters/tiers/zcode@128.webp'
  );
  // 相对路径同样可用（格式一致）
  assert.equal(
    portraitTierUrl({ file: 'assets/characters/zcode.png', displayPx: 44 }),
    'assets/characters/tiers/zcode@128.webp'
  );
  // 档位文件名前缀保持原 basename（含连字符）
  assert.equal(
    portraitTierUrl({ file: 'D:/app/assets/characters/deepseek-classic-rest.png', displayPx: 200 }),
    'D:/app/assets/characters/tiers/deepseek-classic-rest@256.webp'
  );
});

test('displayPx 缺失或非正数 → 原图且不抛异常', () => {
  const file = 'D:/app/assets/characters/zcode.png';
  const bad = [undefined, null, 0, -1, -200, NaN, Infinity, -Infinity, '200', {}, [], true];
  for (const displayPx of bad) {
    assert.doesNotThrow(() => portraitTierUrl({ file, displayPx }), `displayPx=${String(displayPx)}`);
    assert.equal(portraitTierUrl({ file, displayPx }), file, `displayPx=${String(displayPx)}`);
  }
  assert.doesNotThrow(() => portraitTierUrl({ file }));
  assert.equal(portraitTierUrl({ file }), file);
});

test('入参整体缺失 / 非法时原样返回且不抛异常', () => {
  assert.doesNotThrow(() => portraitTierUrl());
  assert.equal(portraitTierUrl(), undefined);
  assert.equal(portraitTierUrl(null), undefined);
  assert.equal(portraitTierUrl({}), undefined);
  assert.equal(portraitTierUrl({ file: '', displayPx: 200 }), '');
  assert.equal(portraitTierUrl({ file: 42, displayPx: 200 }), 42);
  assert.equal(portraitTierUrl({ file: null, displayPx: 200 }), null);
  // 文件名恰好是 ".png"（无 basename）→ 原样
  assert.equal(portraitTierUrl({ file: 'D:/app/assets/characters/.png', displayPx: 200 }), 'D:/app/assets/characters/.png');
});

test('customImages 指向的路径原样返回', () => {
  const custom = 'D:\\Users\\me\\Pictures\\my-cat.png';
  assert.equal(portraitTierUrl({ file: custom, displayPx: 200, customImages: [custom] }), custom);
  assert.equal(portraitTierUrl({ file: custom, displayPx: 200, customImages: custom }), custom);
  // customImages 不影响别的路径
  assert.equal(
    portraitTierUrl({ file: 'D:/app/assets/characters/zcode.png', displayPx: 100, customImages: [custom] }),
    'D:/app/assets/characters/tiers/zcode@128.webp'
  );
});

test('pickTier 边界', () => {
  assert.equal(pickTier(1), 128);
  assert.equal(pickTier(128), 128);
  assert.equal(pickTier(129), 256);
  assert.equal(pickTier(256), 256);
  assert.equal(pickTier(257), 512);
  assert.equal(pickTier(512), 512);
  assert.equal(pickTier(513), null);
  assert.equal(pickTier(0), null);
  assert.equal(pickTier(-5), null);
  assert.equal(pickTier(NaN), null);
});


/* ------------------------------------------------------------------ *
 * B. 产物完整性（读磁盘；纯 node，不依赖 Python / Electron）
 * ------------------------------------------------------------------ */

const MANIFEST_PATH = path.join(TIER_DIR, 'manifest.json');

function readPngSize(file) {
  const buf = fs.readFileSync(file);
  assert.equal(buf.toString('ascii', 1, 4), 'PNG', file + ' 不是 PNG');
  assert.equal(buf.toString('ascii', 12, 16), 'IHDR', file + ' 缺少 IHDR');
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

/** 只用 RIFF/VP8X/VP8/VP8L 头解析 WebP 画布尺寸（不引入图像库）。 */
function readWebpSize(file) {
  const buf = fs.readFileSync(file);
  assert.ok(buf.length >= 30, file + ' 太短，不是合法 WebP');
  assert.equal(buf.toString('ascii', 0, 4), 'RIFF', file + ' 缺少 RIFF');
  assert.equal(buf.toString('ascii', 8, 12), 'WEBP', file + ' 缺少 WEBP');
  const id = buf.toString('ascii', 12, 16);
  if (id === 'VP8X') {
    return {
      w: 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16)),
      h: 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16)),
      alpha: (buf[20] & 0x10) !== 0
    };
  }
  if (id === 'VP8 ') {
    return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff, alpha: false };
  }
  if (id === 'VP8L') {
    const bits = buf.readUInt32LE(21);
    return { w: 1 + (bits & 0x3fff), h: 1 + ((bits >> 14) & 0x3fff), alpha: true };
  }
  throw new Error(file + ' 未知 WebP chunk: ' + id);
}

function sourcePngs() {
  return fs
    .readdirSync(SRC_DIR)
    .filter((n) => n.toLowerCase().endsWith('.png'))
    .filter((n) => fs.statSync(path.join(SRC_DIR, n)).isFile())
    .sort();
}

function readManifest() {
  assert.ok(fs.existsSync(MANIFEST_PATH), '缺少 assets/characters/tiers/manifest.json');
  return JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
}

test('manifest.json 覆盖 assets/characters 下全部 .png，且不多不少', () => {
  const manifest = readManifest();
  const pngs = sourcePngs();
  assert.ok(pngs.length > 0, 'assets/characters 下没有 .png');
  assert.deepEqual(Object.keys(manifest).sort(), pngs);
});

test('每个档位文件存在、字节数与 manifest 一致、尺寸等于档位且保持宽高比', () => {
  const manifest = readManifest();
  let checked = 0;
  for (const [srcName, entry] of Object.entries(manifest)) {
    const srcPath = path.join(SRC_DIR, srcName);
    const src = readPngSize(srcPath);
    assert.equal(entry.srcBytes, fs.statSync(srcPath).size, srcName + ' srcBytes 与磁盘不一致');
    assert.deepEqual(Object.keys(entry.tiers).sort(), ['128', '256', '512'], srcName + ' 档位不全');

    const longSrc = Math.max(src.w, src.h);
    const shortSrc = Math.min(src.w, src.h);
    for (const tier of TIERS) {
      const info = entry.tiers[String(tier)];
      const expectName = srcName.replace(/\.png$/i, '') + '@' + tier + '.webp';
      assert.equal(info.file, expectName, srcName + ' 档位文件名不对');
      const file = path.join(TIER_DIR, info.file);
      assert.ok(fs.existsSync(file), info.file + ' 不存在');
      const bytes = fs.statSync(file).size;
      assert.ok(bytes > 0, info.file + ' 是空文件');
      assert.equal(bytes, info.bytes, info.file + ' 字节数与 manifest 不一致');

      const dim = readWebpSize(file);
      assert.equal(dim.w, info.w, info.file + ' 宽度与 manifest 不一致');
      assert.equal(dim.h, info.h, info.file + ' 高度与 manifest 不一致');
      assert.equal(Math.max(dim.w, dim.h), tier, info.file + ' 长边不等于档位');
      // 短边按比例（与生成脚本同一公式：四舍五入、下限 1）
      const expectShort = Math.max(1, Math.round((shortSrc * tier) / longSrc));
      assert.equal(Math.min(dim.w, dim.h), expectShort, info.file + ' 短边未按比例缩放');
      assert.ok(dim.alpha, info.file + ' 没有 alpha 通道');
      checked += 1;
    }
  }
  assert.equal(checked, Object.keys(manifest).length * 3);
});

test('tiers/ 目录下没有 manifest 之外的陈旧产物', () => {
  const manifest = readManifest();
  const expected = new Set(['manifest.json']);
  for (const entry of Object.values(manifest)) {
    for (const info of Object.values(entry.tiers)) expected.add(info.file);
  }
  assert.deepEqual(fs.readdirSync(TIER_DIR).sort(), [...expected].sort());
});

test('解析器给出的路径确实落在已生成的档位文件上', () => {
  const manifest = readManifest();
  const probes = [
    { displayPx: 44, tier: 128 },
    { displayPx: 100, tier: 128 },
    { displayPx: 200, tier: 256 },
    { displayPx: 400, tier: 512 }
  ];
  for (const srcName of Object.keys(manifest)) {
    const base = srcName.replace(/\.png$/i, '');
    const absPosix = path.join(SRC_DIR, srcName).split(path.sep).join('/');
    const absWin = path.join(SRC_DIR, srcName);
    for (const { displayPx, tier } of probes) {
      const expectFile = base + '@' + tier + '.webp';
      assert.equal(manifest[srcName].tiers[String(tier)].file, expectFile);
      assert.ok(fs.existsSync(path.join(TIER_DIR, expectFile)), expectFile + ' 不存在');
      for (const input of [absPosix, absWin, 'file:///' + absPosix.replace(/^\//, '')]) {
        const url = portraitTierUrl({ file: input, displayPx });
        assert.ok(
          url.endsWith('/' + expectFile) || url.endsWith('\\' + expectFile),
          `${input} @${displayPx} → ${url}`
        );
        assert.ok(fs.existsSync(path.join(TIER_DIR, path.basename(url))), url + ' 不存在');
      }
    }
  }
});

test('三档总字节数远小于源 PNG；解码后 RGBA 字节数逐档下降', () => {
  const manifest = readManifest();
  let srcBytes = 0;
  let srcDecoded = 0;
  const tierBytes = { 128: 0, 256: 0, 512: 0 };
  const decoded = { 128: 0, 256: 0, 512: 0 };
  for (const [srcName, entry] of Object.entries(manifest)) {
    srcBytes += entry.srcBytes;
    const src = readPngSize(path.join(SRC_DIR, srcName));
    srcDecoded += src.w * src.h * 4;
    for (const tier of TIERS) {
      const info = entry.tiers[String(tier)];
      tierBytes[tier] += info.bytes;
      decoded[tier] += info.w * info.h * 4;
    }
  }
  const totalTierBytes = tierBytes[128] + tierBytes[256] + tierBytes[512];
  assert.ok(totalTierBytes < srcBytes / 4, `三档合计 ${totalTierBytes} 应远小于源 ${srcBytes}`);
  assert.ok(tierBytes[128] < tierBytes[256] && tierBytes[256] < tierBytes[512], '档位字节数应递增');
  assert.ok(decoded[128] < decoded[256] && decoded[256] < decoded[512], '解码字节数应递增');
  assert.ok(decoded[512] < srcDecoded / 4, `512 档解码 ${decoded[512]} 应远小于源 ${srcDecoded}`);
  assert.ok(decoded[128] < srcDecoded / 50, `128 档解码 ${decoded[128]} 相对源 ${srcDecoded} 过大`);
});

test('既有立绘未被改动（assets/characters 下除 tiers/ 外无新增/修改）', () => {
  let out = '';
  try {
    out = execFileSync('git', ['status', '--porcelain', '--', 'assets/characters'], {
      cwd: ROOT,
      encoding: 'utf8'
    });
  } catch (err) {
    if (err && err.code === 'ENOENT') return; // 没有 git：跳过，不阻塞其余测试
    throw err;
  }
  const offenders = out
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line !== '')
    .map((line) => {
      const body = line.slice(3);
      const arrow = body.indexOf(' -> ');
      const target = arrow >= 0 ? body.slice(arrow + 4) : body;
      return target.replace(/^"(.*)"$/, '$1').split('\\').join('/');
    })
    .filter((p) => p !== 'assets/characters/tiers/' && !p.startsWith('assets/characters/tiers/'));
  assert.deepEqual(offenders, [], '既有美术资源被改动：' + offenders.join(', '));
});
