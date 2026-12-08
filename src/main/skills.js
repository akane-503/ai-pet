'use strict';
// 接手技能的部署：只写各工具用户目录下的 skills\handoff 和 skills\takeover 两个子目录，
// 不碰同一个 skills 目录里的其他技能，也不替用户创建他没用过的工具目录。
// 安装器不再拷技能，改由桌宠首启向导和「设置 → 接手与转接」按需部署。
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const SKILLS = ['handoff', 'takeover'];

// 支持技能的工具：id、用户目录下的文件夹、显示名。与旧安装器的工具列表保持一致。
const TOOLS = [
  { id: 'claude', dir: '.claude', name: 'Claude Code' },
  { id: 'codex', dir: '.codex', name: 'Codex' },
  { id: 'dsh', dir: '.dsh', name: 'DeepSeek Harness' },
  { id: 'gemini', dir: '.gemini', name: 'Gemini CLI' },
  { id: 'cursor', dir: '.cursor', name: 'Cursor' },
  { id: 'copilot', dir: '.copilot', name: 'GitHub Copilot' },
  { id: 'qwen', dir: '.qwen', name: 'Qwen Code' },
  { id: 'codebuddy', dir: '.codebuddy', name: 'CodeBuddy' },
  { id: 'workbuddy', dir: '.workbuddy', name: 'WorkBuddy' },
  { id: 'zcode', dir: '.zcode', name: 'ZCode' },
  { id: 'trae', dir: '.trae-cn', name: 'TRAE CN' },
  { id: 'junie', dir: '.junie', name: 'Junie' },
  { id: 'openclaw', dir: '.openclaw', name: 'OpenClaw' },
];

function homeDir(home) {
  const h = home || process.env.USERPROFILE || os.homedir();
  if (!path.isAbsolute(h)) throw new Error('技能目录必须是绝对路径');
  return h;
}
function skillsRoot(home, tool) { return path.join(home, tool.dir, 'skills'); }
function stat(file, follow = false) {
  try { return follow ? fs.statSync(file) : fs.lstatSync(file); }
  catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}

function filesIn(dir) {
  const files = [];
  function visit(rel) {
    for (const entry of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const next = path.join(rel, entry.name);
      if (entry.isDirectory()) visit(next);
      else if (entry.isFile()) files.push(next);
      else throw Object.assign(new Error('目录内含外部链接或特殊文件'), { code: 'EXTERNAL_ENTRY' });
    }
  }
  visit('');
  return files.sort();
}

function sameContent(source, target) {
  const files = filesIn(target);
  const bundled = filesIn(source);
  return bundled.length === files.length && bundled.every((file, i) => file === files[i]
    && fs.readFileSync(path.join(source, file)).equals(fs.readFileSync(path.join(target, file))));
}

function errorText(e) {
  return ['EACCES', 'EPERM'].includes(e.code) ? '无权读取或更改该技能' : e.message;
}

function inspect(root, name, source) {
  const target = path.join(root, name);
  const item = { name, path: target, deployed: false, managed: false };
  try {
    const managedParent = [path.dirname(root), root].some(p => stat(p)?.isSymbolicLink());
    const entry = stat(target);
    item.managed = managedParent || !!entry?.isSymbolicLink();
    if (entry?.isSymbolicLink() && !stat(target, true)) {
      return { ...item, status: managedParent ? 'managed-incomplete' : 'broken-link' };
    }
    if (!entry) return { ...item, status: item.managed ? 'managed-incomplete' : 'missing' };
    if (!stat(target, true)?.isDirectory()) return { ...item, status: 'blocked', error: '同名路径不是技能目录' };
    const manifest = path.join(target, 'SKILL.md');
    if (stat(manifest)?.isSymbolicLink()) item.managed = true;
    const manifestInfo = stat(manifest, true);
    if (manifestInfo?.isFile() && manifestInfo.size > 0) {
      const fd = fs.openSync(manifest, 'r');
      fs.closeSync(fd);
      item.deployed = true;
    }
    if (item.managed) return { ...item, status: item.deployed ? 'managed' : 'managed-incomplete' };
    if (!item.deployed) {
      filesIn(target);
      return { ...item, status: 'incomplete' };
    }
    const current = source && stat(path.join(source, name, 'SKILL.md'))?.isFile()
      && sameContent(path.join(source, name), target);
    return { ...item, status: current ? 'current' : 'outdated' };
  } catch (e) {
    if (e.code === 'EXTERNAL_ENTRY') return { ...item, managed: true, status: item.deployed ? 'managed' : 'managed-incomplete' };
    return { ...item, status: 'blocked', error: errorText(e) };
  }
}

function list({ home, source } = {}) {
  const h = homeDir(home);
  return TOOLS.map(tool => {
    const root = skillsRoot(h, tool);
    const skills = SKILLS.map(name => inspect(root, name, source));
    return { id: tool.id, name: tool.name, dir: tool.dir, path: root, present: fs.existsSync(path.dirname(root)),
      skills, deployed: skills.every(s => s.deployed), managed: skills.some(s => s.managed),
      upToDate: skills.every(s => s.status === 'current') };
  });
}

function selectedSkills(names) {
  if (names === undefined) return SKILLS;
  if (!Array.isArray(names) || !names.length || names.some(name => !SKILLS.includes(name))) throw new Error('请选择有效的技能');
  return [...new Set(names)];
}

// 备份保留原目录或链接本身。跨盘时普通目录复制留档，链接保留在原位置并报告失败。
function saveOriginal(target, backupRoot, tool, name) {
  fs.mkdirSync(backupRoot, { recursive: true });
  const dir = fs.mkdtempSync(path.join(backupRoot, tool + '-' + name + '-'));
  const backup = path.join(dir, name);
  try {
    fs.renameSync(target, backup);
    return { path: backup, moved: true };
  } catch (e) {
    try {
      if (e.code !== 'EXDEV' || stat(target)?.isSymbolicLink()) throw e;
      fs.cpSync(target, backup, { recursive: true, verbatimSymlinks: true });
      if (!sameContent(target, backup)) throw new Error('备份校验失败');
      return { path: backup, moved: false };
    } catch (error) {
      fs.rmSync(dir, { recursive: true, force: true });
      throw error;
    }
  }
}

function applyOne({ action, root, name, tool, source, backupRoot, repairLink }) {
  const item = inspect(root, name, source);
  const target = item.path;
  if (item.status === 'blocked') throw new Error(item.error);
  if (repairLink && item.status !== 'broken-link') throw new Error('链接状态已变化，请重新检测');
  if (item.managed && !repairLink) {
    const error = item.status === 'broken-link' ? '链接已失效，请单独修复' : '由外部工具管理';
    return { name, managed: true, skipped: true, ok: action !== 'remove' && item.deployed, error };
  }
  if (action === 'remove' ? item.status === 'missing' : item.status === 'current') return { name, skipped: true, ok: true };
  fs.mkdirSync(root, { recursive: true });
  const stage = fs.mkdtempSync(path.join(root, '.spectretta-'));
  const next = path.join(stage, 'next');
  const old = path.join(stage, 'previous');
  let backup, rollback;
  try {
    if (action !== 'remove') {
      const bundled = path.join(source, name);
      fs.cpSync(bundled, next, { recursive: true });
      if (!sameContent(bundled, next)) throw new Error('随包技能复制校验失败');
    }
    if (inspect(root, name, source).status !== item.status) throw new Error('技能状态已变化，请重新检测');
    if (item.status !== 'missing') {
      if (item.status !== 'current') backup = saveOriginal(target, backupRoot, tool, name);
      if (backup?.moved) rollback = backup.path;
      else { fs.renameSync(target, old); rollback = old; }
    }
    if (action !== 'remove') fs.renameSync(next, target);
    rollback = null;
    return { name, ok: true, ...(backup && { backup: backup.path }) };
  } catch (err) {
    if (rollback) {
      try {
        if (stat(target)) throw new Error('目标路径已占用');
        fs.renameSync(rollback, target);
        rollback = null;
      } catch { throw new Error(errorText(err) + '；原技能保存在 ' + rollback); }
    }
    throw err;
  } finally {
    if (rollback !== old) fs.rmSync(stage, { recursive: true, force: true });
  }
}

function apply(action, { home, tools, source, skills: selection, backupRoot, repairLink = false } = {}) {
  const h = homeDir(home);
  const names = selectedSkills(selection);
  const wanted = new Set(Array.isArray(tools) ? tools : []);
  if (repairLink && (action !== 'install' || wanted.size !== 1 || names.length !== 1)) throw new Error('请单独选择要修复的链接');
  const bundled = source || path.join(__dirname, '..', '..', 'skills');
  if (action === 'install') {
    if (!source) throw new Error('缺少随包技能目录');
    for (const name of names) {
      const manifest = stat(path.join(bundled, name, 'SKILL.md'));
      if (!manifest?.isFile() || !manifest.size) throw new Error('随包技能不完整：' + name);
    }
  }
  const results = [];
  for (const tool of TOOLS) {
    if (!wanted.has(tool.id)) continue;
    const root = skillsRoot(h, tool);
    if (!fs.existsSync(path.dirname(root))) {
      results.push({ id: tool.id, name: tool.name, ok: false, error: '本机没有这个工具' });
      continue;
    }
    const skills = names.map(name => {
      try { return applyOne({ action, root, name, tool: tool.id, source: bundled,
        backupRoot: backupRoot || path.join(h, '.handoff', 'backups', 'skills'), repairLink }); }
      catch (err) { return { name, ok: false, error: errorText(err) }; }
    });
    const failed = skills.filter(s => !s.ok);
    const backups = skills.filter(s => s.backup).map(s => ({ skill: s.name, path: s.backup }));
    results.push({ id: tool.id, name: tool.name, path: root, skills, ok: !failed.length,
      skipped: skills.every(s => s.skipped), managed: skills.some(s => s.managed),
      ...(backups.length && { backups }), ...(failed.length && { error: failed.map(s => s.name + '：' + s.error).join('、') }) });
  }
  return { ok: results.length > 0 && results.every(r => r.ok), results };
}

function deploy(options) { return apply('install', options); }
function remove(options) { return apply('remove', options); }

module.exports = { SKILLS, TOOLS, list, deploy, remove, skillsRoot, homeDir };