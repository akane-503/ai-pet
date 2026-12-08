'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const COMPONENT_FILES = Object.freeze({
  'model-api': Object.freeze(['src/main/quips.js', 'src/main/handoff-model.js']),
  handoff: Object.freeze([
    'src/main/handoff.js', 'src/main/handoff-return.js', 'src/main/handoff-external.js',
    // handoff-external 直接 require 这个同目录文件；它不在交接组件里时，按组件根加载会
    // MODULE_NOT_FOUND，整个交接能力被当成“版本不匹配”关掉。
    'src/main/pm-prompts.js',
    'src/main/desktop-draft.js', 'src/main/skills.js', 'src/renderer/transfer.html',
    'src/renderer/transfer.css', 'src/renderer/transfer.js', 'src/renderer/tokens.css',
    'src/renderer/tooltip.js', 'src/renderer/tooltip.css',
    'src/shared/transfer-flow.js', 'skills/handoff/SKILL.md', 'skills/takeover/SKILL.md',
  ]),
});

function verifiedComponent(root, files, expected) {
  if (Object.keys(expected).length !== files.length) return false;
  if (!files.every((file) => Object.hasOwn(expected, file) && /^[a-f0-9]{64}$/i.test(expected[file]))) return false;
  if (!fs.lstatSync(path.dirname(root)).isDirectory() || !fs.lstatSync(root).isDirectory()) return false;
  const listed = new Set(files);
  function visit(dir, prefix = '') {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const name = prefix + entry.name;
      const absolute = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!files.some((file) => file.startsWith(name + '/')) || !visit(absolute, name + '/')) return false;
      } else {
        if (!entry.isFile() || !listed.delete(name)) return false;
        const hash = createHash('sha256').update(fs.readFileSync(absolute)).digest('hex');
        if (hash !== expected[name].toLowerCase()) return false;
      }
    }
    return true;
  }
  return visit(root) && listed.size === 0;
}

function componentRoots({ packaged, sourceRoot, userData, resources, version }) {
  if (!packaged) {
    return Object.fromEntries(Object.entries(COMPONENT_FILES)
      .filter(([, files]) => files.every((file) => fs.existsSync(path.join(sourceRoot, file))))
      .map(([id]) => [id, sourceRoot]));
  }
  let catalog;
  try {
    catalog = JSON.parse(fs.readFileSync(path.join(resources, 'component-catalog.json'), 'utf8'));
  } catch {
    return {};
  }
  if (!catalog || catalog.schema !== 1 || catalog.appVersion !== version) return {};
  const roots = {};
  for (const [id, files] of Object.entries(COMPONENT_FILES)) {
    const root = path.join(userData, 'components', id);
    try {
      const expected = catalog.components?.[id]?.files;
      if (expected && verifiedComponent(root, files, expected)) roots[id] = root;
    } catch {
      // Missing or unreadable components can be installed without breaking the base app.
    }
  }
  return roots;
}

// 内置扩展部署：基础包把 payload 放在 resources/component-payloads/<id>，首次启动（或补装缺失文件）
// 把它们复制到 userData/components/<id>。与 componentRoots 同口径：catalog schema 1 且 appVersion 匹配才动手。
// 部署失败只跳过、不抛异常，绝不挡住应用启动；只写 userData/components 之下，不碰其它目录。
function installBundledComponents({ resources, userData, version }) {
  let catalog = null;
  try {
    catalog = JSON.parse(fs.readFileSync(path.join(resources, 'component-catalog.json'), 'utf8'));
  } catch (_) { /* 开发环境没有 catalog，自然跳过 */ }
  if (!catalog || catalog.schema !== 1 || catalog.appVersion !== version) return { installed: [] };
  const componentsDir = path.join(userData, 'components');
  const installed = [];
  const skipped = [];
  for (const [id, files] of Object.entries(COMPONENT_FILES)) {
    const payloadDir = path.join(resources, 'component-payloads', id);
    if (!fs.existsSync(payloadDir)) { skipped.push({ id, reason: 'payload-missing' }); continue; }
    const target = path.join(componentsDir, id);
    const expected = catalog.components?.[id]?.files;
    let existingOk = false;
    try {
      existingOk = expected && verifiedComponent(target, files, expected);
    } catch (_) { existingOk = false; }
    if (existingOk) { skipped.push({ id, reason: 'already-installed' }); continue; }
    const tmp = path.join(componentsDir, '.' + id + '.tmp-' + process.pid);
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
      fs.mkdirSync(tmp, { recursive: true });
      for (const name of files) {
        const destination = path.join(tmp, name);
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        fs.copyFileSync(path.join(payloadDir, name), destination);
      }
      if (!expected || !verifiedComponent(tmp, files, expected)) {
        fs.rmSync(tmp, { recursive: true, force: true });
        skipped.push({ id, reason: 'verify-failed' });
        continue;
      }
      fs.rmSync(target, { recursive: true, force: true });
      fs.renameSync(tmp, target);
      installed.push(id);
    } catch (_) {
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* 清理失败不影响启动 */ }
      skipped.push({ id, reason: 'error' });
    }
  }
  return { installed, skipped };
}

// 内置 PM 命令行部署：基础包把 Schlenk CLI 放在 resources/pm-cli，首次启动（或版本变化时）
// 复制到 userData/pm-cli。只写 userData 之下；不执行 npm、不联网；失败返回 null 不抛，绝不挡住应用启动。
function pmMeta(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'pm-cli.json'), 'utf8')); }
  catch { return null; }
}

function installBundledPm({ resources, userData }) {
  const source = path.join(resources, 'pm-cli');
  const target = path.join(userData, 'pm-cli');
  const metadata = pmMeta(source);
  if (!metadata?.version || !fs.existsSync(path.join(source, 'bin', 'team.mjs'))) return null;
  const schlenk = metadata.source === 'schlenk';
  const launcher = path.join('bin', schlenk ? 'schlenk.mjs' : 'team.mjs');
  const required = schlenk ? [launcher, 'skill/pm-rules.json', 'skill/scripts/team.mjs', 'src/board.mjs'] : [launcher];
  const complete = dir => required.every(name => fs.statSync(path.join(dir, name), { throwIfNoEntry: false })?.isFile());
  const result = { cli: path.join(target, launcher), version: metadata.version };
  const backup = path.join(userData, 'pm-cli.backup');
  const stage = path.join(userData, 'pm-cli.tmp-' + process.pid);
  try {
    if (!complete(source)) return null;
    if (!fs.existsSync(target) && fs.existsSync(backup)) fs.renameSync(backup, target);
    const installed = pmMeta(target);
    if (installed?.version === metadata.version && installed.source === metadata.source &&
        installed.appVersion === metadata.appVersion && complete(target)) return result;
    fs.rmSync(stage, { recursive: true, force: true });
    fs.cpSync(source, stage, { recursive: true });
    if (!complete(stage)) throw new Error('Incomplete Schlenk deployment');
    fs.rmSync(backup, { recursive: true, force: true });
    if (fs.existsSync(target)) fs.renameSync(target, backup);
    try { fs.renameSync(stage, target); }
    catch (error) {
      if (fs.existsSync(backup)) fs.renameSync(backup, target);
      throw error;
    }
    fs.rmSync(backup, { recursive: true, force: true });
    return result;
  } catch {
    try { fs.rmSync(stage, { recursive: true, force: true }); } catch { /* Retry on the next launch. */ }
    return null;
  }
}

const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const quotaKey = (config) => String((Array.isArray(config.providers) ? config.providers : [])
  .find((provider) => provider && provider.type === 'deepseek' && provider.apiKey)?.apiKey || '').trim();

// 拆包前的版本存过盘、但还没有 components 这一节：按当时实际生效的行为迁移一次。
// 判断只看真实存盘值（raw），不看深合并补出来的默认值；全新安装（空配置）不算旧版。
function isLegacyConfig(raw) {
  return isObject(raw) && !isObject(raw.components) && Object.keys(raw).length > 0;
}

// 旧版只有一个 features.handoff 总开关（缺省即开启）：它同时管着转接、项目面板和台词生成。
// 关掉它的老用户升级后仍是纯额度；开着的老用户保留转接与 PM 连接偏好，
// 模型 API 只在用户当时主动开了自动生成或填过模型密钥时才延续，单有余额 Key 不算。
function componentSettings(raw = {}) {
  const source = isObject(raw) ? raw : {};
  const previous = isObject(source.components) ? source.components : {};
  const legacy = isLegacyConfig(source) && source.features?.handoff !== false;
  const legacyModel = legacy && (source.quips?.enabled === true || !!String(source.quips?.apiKey || '').trim());
  return {
    modelApi: typeof previous.modelApi === 'boolean' ? previous.modelApi : legacyModel,
    handoff: typeof previous.handoff === 'boolean' ? previous.handoff : legacy,
    pm: typeof previous.pm === 'boolean' ? previous.pm : legacy,
  };
}

// 把迁移结果落到合并后的配置上：只补组件选择和「复用余额 Key」这一个旧行为，其余字段原样保留。
// 同一份存盘配置重复执行结果不变；保存过一次后 components 已在盘上，就不再走旧版分支。
function applyComponentMigration(data, raw = {}) {
  if (!isObject(data) || !isObject(data.components)) return data;
  const source = isObject(raw) ? raw : {};
  data.components = componentSettings(source);
  // 旧版在没填模型密钥时会回退到 DeepSeek 余额 Key；老用户开着自动生成且一直这么用，才替他保留这个选择。
  if (isLegacyConfig(source) && data.components.modelApi && isObject(data.quips)
    && source.quips?.enabled === true && !String(source.quips?.apiKey || '').trim()
    && typeof source.quips?.reuseQuotaKey !== 'boolean' && quotaKey(source)) {
    data.quips.reuseQuotaKey = true;
  }
  // 回退到旧版时它只认 features.handoff：保持同步，旧版读到的仍是用户当前的转接选择。
  if (isObject(data.features)) data.features.handoff = data.components.handoff;
  return data;
}

function modelKey(config) {
  const explicit = String(config.quips?.apiKey || '').trim();
  if (explicit) return explicit;
  if (config.quips?.reuseQuotaKey !== true) return '';
  return quotaKey(config);
}

function describeComponents(roots, config, pmInstalled) {
  const modelApi = !!roots['model-api'];
  const handoff = !!roots.handoff;
  const pm = !!pmInstalled;
  const selected = componentSettings(config);
  return {
    modelApi: { installed: modelApi, enabled: selected.modelApi, available: modelApi && selected.modelApi, ready: modelApi && selected.modelApi && !!modelKey(config) },
    handoff: { installed: handoff, enabled: selected.handoff, available: handoff && selected.handoff },
    pm: { installed: pm, enabled: selected.pm, available: pm && selected.pm },
  };
}

// ---------- 验收卡交付物：只放行项目内的文档类文件/目录和网页链接 ----------
// 交付物文字来自工单回写，可能是任何人写的任何字符串；不能原样交给 shell。
const DELIVERABLE_TYPES = new Set(['.csv', '.docx', '.gif', '.jpeg', '.jpg', '.json', '.log', '.md', '.pdf', '.png', '.pptx', '.txt', '.tsv', '.webp', '.xlsx']);
const DELIVERABLE_MAX = 300;

function deliverableText(value) {
  if (typeof value !== 'string' || value.length > DELIVERABLE_MAX) return '';
  const text = value.trim();
  // 控制字符（含换行、NUL）一律不收：路径和链接里都不该出现。
  return text && !/[\u0000-\u001f\u007f]/.test(text) ? text : '';
}

function inside(root, target) {
  const relative = path.relative(root, target);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return null;
  // 隐藏目录（.git、.team）和 NTFS 备用数据流不算交付物。
  if (relative.split(path.sep).some((segment) => segment.startsWith('.') || segment.includes(':'))) return null;
  return relative;
}

function resolveDeliverableUrl(value) {
  const text = deliverableText(value);
  if (!text || /\s/.test(text) || !/^https?:\/\//i.test(text)) return '';
  let url;
  try { url = new URL(text); } catch { return ''; }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || !url.hostname || url.username || url.password) return '';
  return url.href;
}

async function resolveDeliverable(project, value) {
  const text = deliverableText(value);
  // 网络路径和设备路径（\\server\share、\\?\、//host）不做任何访问。
  if (!text || /^[\\/]{2}/.test(text) || typeof project !== 'string' || !path.isAbsolute(project)) return '';
  try {
    const root = await fs.promises.realpath(project);
    // 先按字面判断是否落在项目内，越界路径不去碰文件系统；再用真实路径防链接跳出项目。
    if (!inside(root, path.resolve(root, text))) return '';
    const target = await fs.promises.realpath(path.resolve(root, text));
    if (!inside(root, target)) return '';
    const stat = await fs.promises.stat(target);
    if (stat.isDirectory() || (stat.isFile() && DELIVERABLE_TYPES.has(path.extname(target).toLowerCase()))) return target;
  } catch {
    // Human-readable deliverable descriptions and missing files remain plain text.
  }
  return '';
}

// 链接或项目内路径 → { kind, target }；其余文字（分支名、说明）返回 null，界面只当文字显示。
async function deliverableTarget(project, value) {
  const url = resolveDeliverableUrl(value);
  if (url) return { kind: 'url', target: url };
  const file = await resolveDeliverable(project, value);
  return file ? { kind: 'path', target: file } : null;
}

// 渲染端只报工单身份（id/source/head），交付物文字由主进程从最新雷达里重新取，避免沿用页面上的旧值或伪造值。
function acceptanceCard(radar, payload) {
  const { id, source, head } = isObject(payload) ? payload : {};
  if (source !== 'pm' || typeof id !== 'string' || !id || typeof head !== 'string') return null;
  const lanes = isObject(radar) && Array.isArray(radar.lanes) ? radar.lanes : [];
  return lanes.filter((lane) => lane && ['confirm', 'review'].includes(lane.key))
    .flatMap((lane) => (Array.isArray(lane.items) ? lane.items : []))
    .find((item) => item && item.id === id && item.source === source && (item.head || '') === head) || null;
}

async function openDeliverable({ project, value, shell }) {
  const target = await deliverableTarget(project, value);
  if (!target) return false;
  if (target.kind === 'url') {
    await shell.openExternal(target.target);
    return true;
  }
  return !(await shell.openPath(target.target));
}

module.exports = {
  COMPONENT_FILES, componentRoots, installBundledComponents, installBundledPm, componentSettings, applyComponentMigration, isLegacyConfig, describeComponents, modelKey,
  resolveDeliverable, resolveDeliverableUrl, deliverableTarget, acceptanceCard, openDeliverable,
};
