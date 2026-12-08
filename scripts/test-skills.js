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
  assert.match(removed.results[0].error, /外部工具管理/);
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

test('a managed handoff and a missing takeover are handled independently', (t) => {
  const { home, source, dir } = fixture(t);
  const root = path.join(home, '.zcode', 'skills');
  const thirdParty = path.join(dir, 'manager', 'handoff');
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(thirdParty, { recursive: true });
  fs.writeFileSync(path.join(thirdParty, 'SKILL.md'), 'external version');
  fs.symlinkSync(thirdParty, path.join(root, 'handoff'), 'junction');
  const statuses = () => skills.list({ home, source }).find(r => r.id === 'zcode').skills.map(s => s.status);
  assert.deepEqual(statuses(), ['managed', 'missing']);

  const added = skills.deploy({ home, source, tools: ['zcode'] });
  assert.equal(added.ok, true);
  assert.equal(added.results[0].skills[0].skipped, true);
  assert.deepEqual(statuses(), ['managed', 'current']);
  assert.equal(skills.remove({ home, source, tools: ['zcode'], skills: ['takeover'] }).ok, true);
  assert.deepEqual(statuses(), ['managed', 'missing']);
  assert.equal(fs.readFileSync(path.join(thirdParty, 'SKILL.md'), 'utf8'), 'external version');
});

test('a dangling link is replaced only by an explicit single-skill repair and its original link is saved', (t) => {
  const { home, source, dir } = fixture(t);
  const root = path.join(home, '.zcode', 'skills');
  const link = path.join(root, 'takeover');
  const missingTarget = path.join(dir, 'manager', 'missing');
  fs.mkdirSync(root, { recursive: true });
  fs.symlinkSync(missingTarget, link, 'junction');
  const original = fs.readlinkSync(link);
  const options = { home, source, tools: ['zcode'], skills: ['takeover'] };
  assert.equal(skills.list(options).find(t => t.id === 'zcode').skills[1].status, 'broken-link');
  assert.equal(skills.deploy(options).ok, false);
  assert.equal(skills.remove(options).ok, false);
  assert.throws(() => skills.deploy({ ...options, skills: undefined, repairLink: true }), /单独/);
  assert.equal(fs.readlinkSync(link), original);

  const repaired = skills.deploy({ ...options, repairLink: true });
  assert.ok(repaired.ok, JSON.stringify(repaired));
  assert.equal(fs.readlinkSync(repaired.results[0].backups[0].path), original);
  assert.equal(fs.existsSync(missingTarget), false);
  assert.equal(fs.readFileSync(path.join(link, 'SKILL.md'), 'utf8'), '# takeover');
  assert.equal(skills.deploy({ ...options, repairLink: true }).ok, false, 'stale UI cannot replace a now healthy skill');
});

test('an external skills root is read only, including its missing skills', (t) => {
  const { home, source, dir } = fixture(t);
  const tool = path.join(home, '.zcode');
  const target = path.join(dir, 'shared');
  fs.mkdirSync(tool);
  fs.mkdirSync(target);
  fs.symlinkSync(target, path.join(tool, 'skills'), 'junction');
  const options = { home, source, tools: ['zcode'] };
  assert.deepEqual(skills.list(options).find(r => r.id === 'zcode').skills.map(s => s.status),
    ['managed-incomplete', 'managed-incomplete']);
  assert.equal(skills.deploy(options).ok, false);
  assert.deepEqual(fs.readdirSync(target), []);
});

test('an unreadable skill stays intact while its sibling can deploy', (t) => {
  const { home, source } = fixture(t);
  const locked = path.join(home, '.codex', 'skills', 'handoff', 'SKILL.md');
  fs.mkdirSync(path.dirname(locked), { recursive: true });
  fs.writeFileSync(locked, 'private');
  const original = fs.lstatSync;
  t.mock.method(fs, 'lstatSync', function (file, ...args) {
    if (file === locked) throw Object.assign(new Error('denied'), { code: 'EPERM' });
    return original.call(this, file, ...args);
  });
  const options = { home, source, tools: ['codex'] };
  const row = skills.list(options).find(t => t.id === 'codex');
  assert.equal(row.skills[0].status, 'blocked');
  assert.match(row.skills[0].error, /无权/);
  assert.equal(skills.deploy(options).ok, false);
  assert.equal(skills.remove({ ...options, skills: ['handoff'] }).ok, false);
  assert.equal(fs.readFileSync(locked, 'utf8'), 'private');
  assert.equal(fs.readFileSync(path.join(home, '.codex', 'skills', 'takeover', 'SKILL.md'), 'utf8'), '# takeover');
});

test('a failed replacement restores the original and can be retried', (t) => {
  const { home, source } = fixture(t);
  const dest = path.join(home, '.codex', 'skills', 'handoff');
  fs.mkdirSync(dest, { recursive: true });
  fs.writeFileSync(path.join(dest, 'notes'), 'preserve me');
  const original = fs.renameSync;
  const mock = t.mock.method(fs, 'renameSync', function (from, to) {
    if (path.basename(from) === 'next' && to === dest) throw new Error('write failed');
    return original.call(this, from, to);
  });
  const options = { home, source, tools: ['codex'], skills: ['handoff'] };
  assert.equal(skills.list(options).find(r => r.id === 'codex').skills[0].status, 'incomplete');
  assert.equal(skills.deploy(options).ok, false);
  assert.deepEqual(treeFiles(dest), { notes: 'preserve me' });
  mock.mock.restore();
  const retry = skills.deploy(options);
  assert.equal(retry.ok, true);
  assert.deepEqual(treeFiles(retry.results[0].backups[0].path), { notes: 'preserve me' });
  assert.equal(fs.existsSync(path.join(path.dirname(dest), 'takeover')), false);
});
