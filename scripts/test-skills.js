'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const skills = require('../src/main/skills');

// 每个用例独立 home + 随包技能，避免碰到开发和测试机的真实用户目录
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-skills-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'home');
  const source = path.join(dir, 'source');
  for (const name of skills.SKILLS) {
    fs.mkdirSync(path.join(source, name), { recursive: true });
    fs.writeFileSync(path.join(source, name, 'SKILL.md'), `# ${name}`);
    fs.mkdirSync(path.join(source, name, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(source, name, 'scripts', 'run.js'), `// ${name}`);
  }
  fs.mkdirSync(home, { recursive: true });
  return { dir, home, source };
}

test('list only reports tools whose directory exists, and whether the skill is deployed', (t) => {
  const { home, source } = fixture(t);
  fs.mkdirSync(path.join(home, '.claude'));
  fs.mkdirSync(path.join(home, '.codex'));
  let list = skills.list({ home, source });
  assert.equal(list.find(x => x.id === 'claude').present, true);
  assert.equal(list.find(x => x.id === 'claude').deployed, false);
  assert.equal(list.find(x => x.id === 'zcode').present, false);
  assert.equal(list.filter(x => x.present).length, 2);

  assert.equal(skills.deploy({ home, tools: ['claude', 'zcode'], source }).results.find(r => r.id === 'zcode').ok, false);
  list = skills.list({ home, source });
  assert.equal(list.find(x => x.id === 'claude').deployed, true);
  assert.equal(list.find(x => x.id === 'claude').upToDate, true);
  assert.equal(fs.readFileSync(path.join(home, '.claude', 'skills', 'takeover', 'scripts', 'run.js'), 'utf8'), '// takeover');
  // 本机没有的工具目录不会被创建
  assert.equal(fs.existsSync(path.join(home, '.zcode')), false);
});

test('deploy is idempotent and reports outdated copies until redeployed', (t) => {
  const { home, source } = fixture(t);
  fs.mkdirSync(path.join(home, '.codex'));
  const first = skills.deploy({ home, tools: ['codex'], source });
  assert.equal(first.ok, true);
  assert.equal(skills.deploy({ home, tools: ['codex'], source }).ok, true);

  fs.writeFileSync(path.join(source, 'takeover', 'SKILL.md'), '# takeover v2');
  assert.equal(skills.list({ home, source }).find(x => x.id === 'codex').upToDate, false);
  skills.deploy({ home, tools: ['codex'], source });
  assert.equal(skills.list({ home, source }).find(x => x.id === 'codex').upToDate, true);
  assert.equal(fs.readFileSync(path.join(home, '.codex', 'skills', 'takeover', 'SKILL.md'), 'utf8'), '# takeover v2');
});

test('list reports an outdated handoff skill too, not only takeover', (t) => {
  const { home, source, dir } = fixture(t);
  const backupRoot = path.join(dir, 'skill-backups');
  fs.mkdirSync(path.join(home, '.codex'));
  skills.deploy({ home, tools: ['codex'], source, backupRoot });
  fs.writeFileSync(path.join(home, '.codex', 'skills', 'handoff', 'SKILL.md'), '# handoff outdated');
  assert.equal(skills.list({ home, source }).find(x => x.id === 'codex').upToDate, false);
  skills.deploy({ home, tools: ['codex'], source, backupRoot });
  assert.equal(skills.list({ home, source }).find(x => x.id === 'codex').upToDate, true);
});

test('remove deletes only handoff and takeover and keeps other skills', (t) => {
  const { home, source } = fixture(t);
  fs.mkdirSync(path.join(home, '.claude'));
  fs.mkdirSync(path.join(home, '.claude', 'skills', 'other'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'skills', 'other', 'SKILL.md'), '# other');
  skills.deploy({ home, tools: ['claude'], source });

  const removed = skills.remove({ home, tools: ['claude'] });
  assert.equal(removed.ok, true);
  assert.equal(fs.existsSync(path.join(home, '.claude', 'skills', 'handoff')), false);
  assert.equal(fs.existsSync(path.join(home, '.claude', 'skills', 'takeover')), false);
  assert.equal(fs.readFileSync(path.join(home, '.claude', 'skills', 'other', 'SKILL.md'), 'utf8'), '# other');
  assert.equal(skills.list({ home, source }).find(x => x.id === 'claude').deployed, false);
});

test('deploy refuses an incomplete bundled skill set and ignores unknown tool ids', (t) => {
  const { home, source } = fixture(t);
  fs.mkdirSync(path.join(home, '.claude'));
  fs.rmSync(path.join(source, 'handoff'), { recursive: true, force: true });
  assert.throws(() => skills.deploy({ home, tools: ['claude'], source }), /随包技能不完整/);
  assert.equal(skills.deploy({ home, tools: ['not-a-tool'], source: fixture(t).source }).ok, false);
});

test('links owned by another manager are reported and never written through or deleted', (t) => {
  const { home, source, dir } = fixture(t);
  fs.mkdirSync(path.join(home, '.claude', 'skills'), { recursive: true });
  const managed = path.join(dir, 'managed');
  for (const name of skills.SKILLS) {
    fs.mkdirSync(path.join(managed, name), { recursive: true });
    fs.writeFileSync(path.join(managed, name, 'SKILL.md'), `# ${name}`);
  }
  for (const name of skills.SKILLS) fs.symlinkSync(path.join(managed, name), path.join(home, '.claude', 'skills', name), 'junction');

  const listed = skills.list({ home, source }).find(x => x.id === 'claude');
  assert.equal(listed.managed, true);
  assert.equal(listed.deployed, true);

  const deployed = skills.deploy({ home, tools: ['claude'], source });
  assert.equal(deployed.ok, true);
  assert.equal(deployed.results[0].skipped, true);
  assert.equal(fs.readFileSync(path.join(managed, 'takeover', 'SKILL.md'), 'utf8'), '# takeover', '链接目标内容不被覆盖');

  const removed = skills.remove({ home, tools: ['claude'] });
  assert.equal(removed.ok, false);
  assert.match(removed.results[0].error, /Skills Manager/);
  assert.equal(fs.existsSync(path.join(managed, 'handoff', 'SKILL.md')), true, '链接目标不能被删');
  assert.equal(fs.lstatSync(path.join(home, '.claude', 'skills', 'handoff')).isSymbolicLink(), true);
});

function treeFiles(root) {
  const out = {};
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const next = rel ? path.join(rel, e.name) : e.name;
      if (e.isDirectory()) walk(next);
      else if (e.isFile()) out[next] = fs.readFileSync(path.join(root, rel, e.name), 'utf8');
    }
  };
  if (fs.existsSync(root)) walk('');
  return out;
}

test('deploy backs up customized skills before overwriting', (t) => {
  const { home, source, dir } = fixture(t);
  const backupRoot = path.join(dir, 'skill-backups');
  fs.mkdirSync(path.join(home, '.codex'));
  skills.deploy({ home, tools: ['codex'], source, backupRoot });
  const custom = '# handoff user copy';
  fs.writeFileSync(path.join(home, '.codex', 'skills', 'handoff', 'SKILL.md'), custom);
  const before = treeFiles(path.join(home, '.codex', 'skills', 'handoff'));

  const redeployed = skills.deploy({ home, tools: ['codex'], source, backupRoot });
  assert.equal(redeployed.ok, true);
  const backups = redeployed.results[0].backups;
  assert.ok(backups && backups.length === 1);
  assert.equal(backups[0].skill, 'handoff');
  assert.deepEqual(treeFiles(backups[0].path), before);
  assert.equal(fs.readFileSync(path.join(home, '.codex', 'skills', 'handoff', 'SKILL.md'), 'utf8'), '# handoff');
});

test('remove backs up customized skills before deleting', (t) => {
  const { home, source, dir } = fixture(t);
  const backupRoot = path.join(dir, 'skill-backups');
  fs.mkdirSync(path.join(home, '.claude'));
  skills.deploy({ home, tools: ['claude'], source, backupRoot });
  const custom = '# takeover user copy';
  fs.writeFileSync(path.join(home, '.claude', 'skills', 'takeover', 'SKILL.md'), custom);
  const before = treeFiles(path.join(home, '.claude', 'skills', 'takeover'));

  const removed = skills.remove({ home, tools: ['claude'], source, backupRoot });
  assert.equal(removed.ok, true);
  const backups = removed.results[0].backups;
  assert.ok(backups && backups.length === 1);
  assert.equal(backups[0].skill, 'takeover');
  assert.deepEqual(treeFiles(backups[0].path), before);
  assert.equal(fs.existsSync(path.join(home, '.claude', 'skills', 'takeover')), false);
});

test('deploy replaces the managed skill tree exactly and backs up files dropped from the bundle', (t) => {
  const { home, source, dir } = fixture(t);
  const backupRoot = path.join(dir, 'skill-backups');
  fs.mkdirSync(path.join(home, '.cursor'));
  skills.deploy({ home, tools: ['cursor'], source, backupRoot });
  const extra = path.join(home, '.cursor', 'skills', 'handoff', 'notes.txt');
  fs.writeFileSync(extra, 'user note');

  const first = skills.deploy({ home, tools: ['cursor'], source, backupRoot });
  const backup = first.results[0].backups.find(b => b.skill === 'handoff');
  assert.ok(backup);
  assert.equal(fs.readFileSync(path.join(backup.path, 'notes.txt'), 'utf8'), 'user note');
  assert.equal(fs.existsSync(extra), false, '旧版本遗留文件不能留在已部署的技能里');
  assert.equal(skills.list({ home, source }).find(x => x.id === 'cursor').upToDate, true);
  const again = skills.deploy({ home, tools: ['cursor'], source, backupRoot });
  assert.equal(again.results[0].backups, undefined, '精确覆盖后重复部署不再产生备份');
});

test('deploy does not backup when bundled and target content already match', (t) => {
  const { home, source, dir } = fixture(t);
  const backupRoot = path.join(dir, 'skill-backups');
  fs.mkdirSync(path.join(home, '.cursor'));
  skills.deploy({ home, tools: ['cursor'], source, backupRoot });
  const again = skills.deploy({ home, tools: ['cursor'], source, backupRoot });
  assert.equal(again.ok, true);
  assert.equal(again.results[0].backups, undefined);
  assert.ok(!fs.existsSync(backupRoot) || fs.readdirSync(backupRoot).length === 0);
});
