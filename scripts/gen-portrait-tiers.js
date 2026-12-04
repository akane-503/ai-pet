'use strict';
/*
 * gen-portrait-tiers.js —— 立绘按显示尺寸分档（T-067）
 *
 * 运行方式（在仓库根目录）：
 *     node scripts/gen-portrait-tiers.js
 *
 * 依赖：**只在重新生成分档产物时需要**。
 *     Python 3 + Pillow（带 libwebp），例如 `pip install pillow`。
 *     可用环境变量 PYTHON / PYTHON3 指定解释器（否则依次尝试 python / python3 / py -3 / py）。
 *     本仓库不新增 npm 依赖、不改 package.json；本脚本不引入任何 node 侧图像库。
 *
 * 产物已经提交进仓库（`assets/characters/tiers/`），所以 **构建 / 打包 / 安装都不需要这个工具**。
 * 只有在 `assets/characters/*.png` 增删改之后才需要重新跑一遍并提交产物。
 *
 * 做什么：
 *   遍历 `assets/characters/*.png`（跳过 *.gif、跳过 CREDITS.md、跳过子目录），
 *   为每张生成三档 WebP：
 *     `assets/characters/tiers/<basename>@128.webp` / `@256.webp` / `@512.webp`
 *   长边缩放到档位值，短边等比；不裁剪、不加底色、不改色。
 *   同时写 `assets/characters/tiers/manifest.json`。
 *
 * 编码参数（Pillow）：
 *     quality=90、alpha_quality=100、method=6、exact=True
 *   `exact=True` 保留全透明区域的原始 RGB，避免 libwebp 把透明区 RGB 抹成 0 后
 *   在有损编码里向半透明边缘渗色（暗边/白边）。实测对比见 T-067 回报。
 *
 * 缩放方式：**预乘 alpha 后再 LANCZOS 缩放，再反预乘**（Pillow 的 'RGBa' 模式）。
 *   实测源 PNG 全透明区域的 RGB 全是 (0,0,0)，若直接对 RGBA 逐通道缩放，
 *   黑色会被平均进半透明边缘的 RGB，在浅底上出现明显暗边。
 *   预乘缩放后半透明像素颜色正确；全透明像素反预乘后 RGB 仍是 (0,0,0)，与源图一致。
 *
 * 为什么不用 ffmpeg/libwebp：
 *   ffmpeg 9.0 的 libwebp 编码器只暴露 -lossless/-preset/-cr_threshold/-cr_size/-quality，
 *   **没有 -exact，也没有 -alpha_quality**，无法满足「保留全透明区 RGB」的要求，
 *   所以本脚本只走 Pillow；找不到可用工具时直接非零退出，不产出半成品。
 *
 * 幂等：编码参数固定、不写时间戳/随机元数据（写盘前清空 image.info），
 *   重复运行产物字节完全一致；并清理 tiers/ 下已不在 manifest 里的陈旧 *.webp。
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const SRC_DIR = path.join(ROOT, 'assets', 'characters');
const OUT_DIR = path.join(SRC_DIR, 'tiers');

// 探测解释器：必须能 import PIL 且 Pillow 带 libwebp 支持。
const PROBE = [
  '-c',
  'import sys;from PIL import features;import PIL;' +
    'sys.stdout.write("PIL" + PIL.__version__ + " webp=" + str(bool(features.check("webp"))))'
];

const CANDIDATES = [];
if (process.env.PYTHON) CANDIDATES.push([process.env.PYTHON]);
if (process.env.PYTHON3) CANDIDATES.push([process.env.PYTHON3]);
CANDIDATES.push(['python'], ['python3'], ['py', '-3'], ['py']);

function findPython() {
  const tried = [];
  for (const argv of CANDIDATES) {
    const bin = argv[0];
    let res;
    try {
      res = spawnSync(bin, [...argv.slice(1), ...PROBE], { encoding: 'utf8', windowsHide: true });
    } catch (err) {
      tried.push(`${argv.join(' ')} -> ${err.message}`);
      continue;
    }
    if (res.error) {
      tried.push(`${argv.join(' ')} -> ${res.error.code || res.error.message}`);
      continue;
    }
    const out = String(res.stdout || '').trim();
    if (res.status === 0 && out.startsWith('PIL') && out.endsWith('webp=True')) {
      return { argv, version: out };
    }
    const why = res.status === 0 ? `输出 ${JSON.stringify(out)}` : `退出码 ${res.status}`;
    tried.push(`${argv.join(' ')} -> ${why}${res.stderr ? ' / ' + String(res.stderr).trim().split('\n').pop() : ''}`);
  }
  return { tried };
}

function fail(message) {
  process.stderr.write(`[gen-portrait-tiers] 失败：${message}\n`);
  process.exit(1);
}

// 生成逻辑放在 Python 里（Pillow 的 WebP 编码参数无法用 node 侧无依赖复现）。
const PY_SOURCE = `
import json, os, sys
from PIL import Image

src_dir, out_dir = sys.argv[1], sys.argv[2]
tiers = [128, 256, 512]

def target_size(w, h, t):
    # 长边严格等于档位值，短边等比四舍五入，不裁剪、不加边
    if w >= h:
        return (t, max(1, int(round(h * t / float(w)))))
    return (max(1, int(round(w * t / float(h)))), t)

os.makedirs(out_dir, exist_ok=True)

names = []
for name in sorted(os.listdir(src_dir)):
    if not name.lower().endswith('.png'):
        continue
    if not os.path.isfile(os.path.join(src_dir, name)):
        continue
    names.append(name)

if not names:
    sys.stderr.write('no png found in ' + src_dir + '\\n')
    sys.exit(2)

manifest = {}
written = []
total_bytes = 0
for name in names:
    src_path = os.path.join(src_dir, name)
    src_bytes = os.path.getsize(src_path)
    im = Image.open(src_path)
    if im.format != 'PNG':
        sys.stderr.write('not a PNG file: ' + name + ' (format=' + str(im.format) + ')\\n')
        sys.exit(3)
    if getattr(im, 'n_frames', 1) != 1:
        sys.stderr.write('animated PNG not supported: ' + name + '\\n')
        sys.exit(4)
    im.load()
    if im.mode != 'RGBA':
        im = im.convert('RGBA')
    w, h = im.size
    base = name[:-4]
    entry = {'srcBytes': src_bytes, 'tiers': {}}
    # 预乘 alpha 之后再缩放：源图全透明区域的 RGB 实测是 (0,0,0)（纯黑），
    # 直接对 RGBA 逐通道 LANCZOS 会把黑色混进半透明边缘的 RGB，
    # 在浅底上表现为**暗边**。先转 'RGBa'（预乘）缩放再转回 'RGBA'（反预乘），
    # 半透明像素的 RGB 才是正确的颜色；全透明像素反预乘后 RGB 回到 (0,0,0)，
    # 与源图完全一致（配合 exact=True 保留，不会被编码器抹掉）。
    premul = im.convert('RGBa')
    for t in tiers:
        size = target_size(w, h, t)
        resized = premul.resize(size, Image.LANCZOS).convert('RGBA')
        resized.info = {}          # 不写 ICC/EXIF/时间戳等元数据，保证幂等
        out_name = '%s@%d.webp' % (base, t)
        out_path = os.path.join(out_dir, out_name)
        resized.save(out_path, 'WEBP', quality=90, alpha_quality=100, exact=True, method=6)
        # 回读校验，避免半成品
        with Image.open(out_path) as chk:
            chk.load()
            if chk.size != size:
                sys.stderr.write('size mismatch after encode: ' + out_name + ' ' + str(chk.size) + '\\n')
                sys.exit(5)
        size_bytes = os.path.getsize(out_path)
        if size_bytes <= 0:
            sys.stderr.write('empty output: ' + out_name + '\\n')
            sys.exit(6)
        entry['tiers'][str(t)] = {'file': out_name, 'w': size[0], 'h': size[1], 'bytes': size_bytes}
        written.append(out_name)
        total_bytes += size_bytes
    manifest[name] = entry

# 清理不再被引用的陈旧产物（只动 tiers/ 目录内的 *.webp）
keep = set(written)
removed = []
for name in sorted(os.listdir(out_dir)):
    if name.lower().endswith('.webp') and name not in keep:
        os.remove(os.path.join(out_dir, name))
        removed.append(name)

payload = json.dumps(manifest, ensure_ascii=False, indent=2, sort_keys=True) + '\\n'
with open(os.path.join(out_dir, 'manifest.json'), 'wb') as fh:
    fh.write(payload.encode('utf-8'))

sys.stdout.write(json.dumps({
    'count': len(names),
    'tiers': tiers,
    'totalBytes': total_bytes,
    'removed': removed
}))
`;

function main() {
  if (!fs.existsSync(SRC_DIR)) fail(`找不到源目录 ${SRC_DIR}`);
  const py = findPython();
  if (!py.argv) {
    fail(
      '未找到可用的图像工具（需要 Python 3 + 带 libwebp 的 Pillow）。\n' +
        '  可用 `pip install pillow` 安装，或用环境变量 PYTHON 指定解释器路径。\n' +
        '  分档产物已提交进仓库，构建/打包/安装不需要本脚本。\n' +
        '  已尝试：\n    ' +
        py.tried.join('\n    ')
    );
  }

  const res = spawnSync(py.argv[0], [...py.argv.slice(1), '-c', PY_SOURCE, SRC_DIR, OUT_DIR], {
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024
  });
  if (res.error) fail(`调用 ${py.argv.join(' ')} 失败：${res.error.message}`);
  if (res.status !== 0) {
    fail(`${py.argv.join(' ')} 退出码 ${res.status}\n${res.stderr || res.stdout || ''}`);
  }

  let summary;
  try {
    summary = JSON.parse(String(res.stdout || '').trim());
  } catch (err) {
    fail(`无法解析生成结果：${err.message}\n${res.stdout || ''}`);
  }

  const srcBytes = fs
    .readdirSync(SRC_DIR)
    .filter((n) => n.toLowerCase().endsWith('.png'))
    .reduce((sum, n) => sum + fs.statSync(path.join(SRC_DIR, n)).size, 0);

  process.stdout.write(
    `[gen-portrait-tiers] ${py.version}；${summary.count} 张立绘 × ${summary.tiers.join('/')} 档\n` +
      `[gen-portrait-tiers] 源 PNG 合计 ${srcBytes} 字节（${(srcBytes / 1048576).toFixed(2)} MB）\n` +
      `[gen-portrait-tiers] 三档合计 ${summary.totalBytes} 字节（${(summary.totalBytes / 1048576).toFixed(2)} MB）\n` +
      `[gen-portrait-tiers] manifest：${path.relative(ROOT, path.join(OUT_DIR, 'manifest.json'))}\n`
  );
  if (summary.removed && summary.removed.length) {
    process.stdout.write(`[gen-portrait-tiers] 清理陈旧产物 ${summary.removed.length} 个：${summary.removed.join(', ')}\n`);
  }
}

main();
