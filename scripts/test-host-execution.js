'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { runningHosts, latest, read, clearCache } = require('../src/main/host-model');

const NOW = 1_800_000_000_000;
const project = path.resolve('example');
const start = { type: 'step-start' };
const assistant = { role: 'assistant', time: { created: NOW - 1500 } };

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'spectretta-execution-'));
  const dir = path.join(home, '.zcode', 'cli', 'db');
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, 'db.sqlite'));
  t.after(() => { db.close(); fs.rmSync(home, { recursive: true, force: true }); });
  db.exec(`
    create table session(id text primary key, directory text, time_updated integer, time_deleted integer, time_archived integer);
    create table session_runtime_presence(session_id text, owner_id text, process_id integer);
    create table message(id text primary key, session_id text, time_created integer, data text);
    create index message_session_time_created_id_idx on message(session_id,time_created,id);
    create table part(id text primary key, message_id text, sequence integer, time_created integer, time_updated integer, data text);
    create index part_message_sequence_idx on part(message_id,sequence,time_created,id);
  `);
  const session = (id = 's', root = project, pid = process.pid) => {
    db.prepare('insert into session values(?,?,?,null,null)').run(id, root, NOW);
    db.prepare('insert into session_runtime_presence values(?,?,?)').run(id, 'owner', pid);
  };
  const message = (data, id = 'm', sessionId = 's', time = NOW - 1500) => {
    db.prepare('insert or replace into message values(?,?,?,?)').run(id, sessionId, time, JSON.stringify(data));
  };
  const part = (data, seq = 1, time = NOW - 1000, msg = 'm') => {
    db.prepare('insert or replace into part values(?,?,?,?,?,?)').run(msg + seq, msg, seq, time, time, JSON.stringify(data));
  };
  const scan = (options = {}) => runningHosts({ home, projectRoot: project, now: NOW, ...options });
  return { home, db, session, message, part, scan };
}

test('ZCode presence and a recent user message do not count until an actual step starts', t => {
  const f = fixture(t);
  f.session();
  assert.deepEqual(f.scan(), []);
  f.message({ role: 'user', time: { created: NOW - 2000 } });
  assert.deepEqual(f.scan(), []);
  f.message(assistant);
  assert.deepEqual(f.scan(), []);
  f.part(start);
  assert.deepEqual(f.scan(), ['zcode']);
  assert.deepEqual(f.scan({ projectRoot: path.resolve('another') }), []);
  assert.deepEqual(f.scan({ projectRoot: '' }), ['zcode']);
  assert.deepEqual(f.scan({ home: path.join(f.home, 'other'), zcodeDir: path.join(f.home, '.zcode') }), ['zcode']);
  f.part({ type: 'step-finish', reason: 'stop' }, 2);
  assert.deepEqual(f.scan(), []);
});

test('ZCode terminal messages, error, superseding user input, disconnect and crash clear immediately', t => {
  const f = fixture(t);
  f.session();
  f.part(start);
  for (const message of [
    { ...assistant, time: { created: NOW - 1500, completed: NOW } },
    { ...assistant, time: { created: NOW + 2000 } },
    { ...assistant, finish: 'tool-calls' }, { ...assistant, finish: 'stop' },
    { ...assistant, error: { name: 'MessageAbortedError' } },
  ]) {
    f.message(message);
    assert.deepEqual(f.scan(), []);
  }
  f.message(assistant);
  assert.deepEqual(f.scan(), ['zcode']);
  f.message({ role: 'user' }, 'm2', 's', NOW);
  assert.deepEqual(f.scan(), []);
  f.db.exec("delete from message where id='m2'");
  f.db.prepare('update session_runtime_presence set process_id=?').run(2147483647);
  assert.deepEqual(f.scan(), []);
  f.db.exec('delete from session_runtime_presence');
  assert.deepEqual(f.scan(), []);
});

test('only a fresh, unfinished native part counts and touching unrelated data never refreshes it', t => {
  const f = fixture(t);
  f.session();
  f.message(assistant);
  f.part(start, 1, NOW - 301000);
  assert.deepEqual(f.scan(), []);
  f.db.prepare('update session set time_updated=?').run(NOW);
  f.db.prepare('update part set time_updated=?').run(NOW);
  assert.deepEqual(f.scan(), []);
  for (const type of ['reasoning', 'text']) {
    f.part({ type, time: { start: NOW - 1500 } }, 2);
    assert.deepEqual(f.scan(), ['zcode']);
    f.part({ type, time: { start: NOW - 1500, end: NOW } }, 2);
    assert.deepEqual(f.scan(), []);
  }
  f.part({ type: 'tool', state: { status: 'running', time: { start: NOW - 1800 } } }, 3);
  assert.deepEqual(f.scan(), ['zcode']);
  assert.deepEqual(f.scan({ now: NOW + 301000 }), []);
  assert.deepEqual(f.scan({ now: NOW - 120000 }), []);
  for (const status of ['pending', 'completed', 'error']) {
    f.part({ type: 'tool', state: { status, time: { start: NOW - 800 } } }, 3);
    assert.deepEqual(f.scan(), []);
  }
});

test('another session can keep the host busy, deleted sessions and unreadable schemas fail closed', t => {
  const f = fixture(t);
  f.session();
  f.message({ ...assistant, finish: 'stop' });
  f.session('s2');
  f.message(assistant, 'second', 's2');
  f.part(start, 1, NOW, 'second');
  assert.deepEqual(f.scan(), ['zcode']);
  f.db.prepare("update session set time_archived=? where id='s2'").run(NOW);
  assert.deepEqual(f.scan(), []);
  f.db.prepare("update session set time_archived=null, time_deleted=? where id='s2'").run(NOW);
  assert.deepEqual(f.scan(), []);
  f.db.exec('update session set time_deleted=null; drop index part_message_sequence_idx');
  assert.deepEqual(f.scan(), []);
  assert.deepEqual(f.scan({ home: path.join(f.home, 'missing') }), []);
});

test('ZCode 针对同一实体目录识别双向联接、大小写和并发账户，隔离同名工程', async t => {
  const f = fixture(t);
  const real = path.join(f.home, 'projects', 'Spectretta');
  const alias = path.join(f.home, 'projects', 'ai-pet');
  const other = path.join(f.home, 'unrelated', 'Spectretta');
  fs.mkdirSync(real, { recursive: true });
  fs.mkdirSync(other, { recursive: true });
  fs.symlinkSync(real, alias, process.platform === 'win32' ? 'junction' : 'dir');
  f.session('one', real);
  f.session('unrelated', other);
  f.message({ ...assistant, modelId: 'gemini-3', providerId: 'account-A' }, 'm1', 'one');
  f.message({ ...assistant, modelId: 'gemini-3', providerId: 'other' }, 'm2', 'unrelated');
  f.part(start, 1, NOW, 'm1');
  const route = root => ({ home: f.home, projectRoot: root, now: NOW });
  // 先记录实体名，经联接查。改成记录联接名再反向查，每次清缓存以验证 SQL 路径。
  for (const [recorded, requested] of [[real, alias], [alias, real]]) {
    f.db.prepare("update session set directory=? where id='one'").run(recorded);
    clearCache();
    assert.equal(latest(route(requested)).providerId, 'account-A');
    clearCache();
    assert.equal((await read(route(requested))).providerId, 'account-A');
    assert.deepEqual(runningHosts(route(requested)), ['zcode']);
    assert.deepEqual(runningHosts(route(other)), []);
    assert.equal(latest(route(other)).providerId, 'other');
  }
  if (process.platform === 'win32') {
    clearCache();
    assert.equal(latest(route(real.toUpperCase())).providerId, 'account-A');
    assert.deepEqual(runningHosts(route(alias.toUpperCase())), ['zcode']);
  }
  // 新旧名同时记录，同一线路可以使用；两条活跃账号必须保留歧义。
  f.session('two', real);
  f.message({ ...assistant, modelId: 'gemini-3', providerId: 'account-A' }, 'm3', 'two');
  clearCache();
  assert.equal(latest(route(real)).providerId, 'account-A');
  f.message({ ...assistant, modelId: 'gemini-3', providerId: 'account-B' }, 'm3', 'two');
  for (const root of [real, alias]) {
    clearCache();
    assert.deepEqual(latest(route(root)), { ambiguous: true });
    assert.equal(await read(route(root)), null);
  }
  clearCache();
});
