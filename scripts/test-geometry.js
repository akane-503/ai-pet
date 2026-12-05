'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const geometry = require('../src/shared/geometry');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { JsonStore, defaultConfig } = require('../src/main/config');

/* ---------- 共享配置加载与旧版迁移（T-092） ---------- */

test('legacy configuration tolerates malformed provider entries without losing valid settings', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't092-config-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, JSON.stringify({ providers: [null, 'invalid', { id: 'deepseek', type: 'deepseek', enabled: true }], layout: { x: 42, y: 75 } }));
  const config = new JsonStore(file, defaultConfig).load();
  assert.deepEqual(config.layout, { x: 42, y: 75, snapped: null });
  assert.equal(config.providers.find((p) => p.id === 'deepseek').enabled, true);
  assert.ok(config.providers.every((p) => p && typeof p === 'object' && !Array.isArray(p)));
});

test('invalid backup root falls back to defaults', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't092-config-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file + '.bak', JSON.stringify([{ unexpected: true }]));
  const config = new JsonStore(file, defaultConfig).load();
  assert.equal(Array.isArray(config), false);
  assert.equal(config.layout.x, null);
});

test('configuration with a UTF-8 BOM is loaded instead of treated as corrupt', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't092-config-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, '\uFEFF' + JSON.stringify({ appearance: { scale: 1.5 }, layout: { x: 12, y: 34 } }));
  const config = new JsonStore(file, defaultConfig).load();
  assert.equal(config.appearance.scale, 1.5);
  assert.deepEqual(config.layout, { x: 12, y: 34, snapped: null });
  assert.ok(!fs.readdirSync(dir).some((name) => name.startsWith('config.json.broken-')));
});

test('legacy config without components keeps its saved layout and handoff preference', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't092-config-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, JSON.stringify({
    version: 1,
    appearance: { scale: 1.5 },
    features: { handoff: true },
    layout: { x: 100, y: 200, snapped: { h: 'left', v: 'bottom' } },
    providers: [{ id: 'deepseek', type: 'deepseek', enabled: true }],
  }));
  const config = new JsonStore(file, defaultConfig).load();
  assert.deepEqual(config.layout, { x: 100, y: 200, snapped: { h: 'left', v: 'bottom' } });
  assert.deepEqual(config.components, { modelApi: false, handoff: true, pm: true });
  assert.equal(config.features.handoff, true);
  assert.equal(config.providers.find((p) => p.id === 'deepseek').enabled, true);
});
const display = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1032 } };
const bar = { displayId: 1, edge: 'bottom', visible: true, autoHide: false, rect: { left: 0, top: 1032, right: 1920, bottom: 1080 } };

test('renderer and native window use bounded scale and padding on both sides', () => {
  for (const scale of [0, -1, 0.5, 1.25, 2.2, 2.4, 100, NaN, Infinity]) {
    const size = geometry.windowSize(scale);
    assert.ok(size.base >= 130 && size.base <= 624);
    assert.ok(size.padding >= 12 && size.padding >= size.base * 0.04);
    assert.equal(size.width, size.base + size.padding * 2);
    assert.equal(size.height, size.width);
  }
});
test('fixed visible taskbar reserves space; hidden and auto-hide taskbars release stale space', () => {
  assert.deepEqual(geometry.workArea(display, [bar]), display.workArea);
  for (const changed of [{ visible: false }, { autoHide: true }, { rect: { ...bar.rect, top: 1078 } }]) {
    assert.deepEqual(geometry.workArea(display, [{ ...bar, ...changed }]), display.bounds);
  }
  assert.deepEqual(geometry.workArea(display, null), display.workArea);
});
test('visible taskbar still reserves its rectangle when Electron reports a stale full work area', () => {
  assert.deepEqual(geometry.workArea({ ...display, workArea: display.bounds }, [bar]), display.workArea);
});

test('fullscreen occlusion releases the taskbar reserve only on the covered monitor and restores it afterwards', () => {
  assert.deepEqual(geometry.workArea(display, [{ ...bar, occludedByFullscreen: true }]), display.bounds);
  assert.deepEqual(geometry.workArea(display, [{ ...bar, displayId: 2, occludedByFullscreen: true }, bar]), display.workArea);
  assert.deepEqual(geometry.workArea(display, [{ ...bar, occludedByFullscreen: false }]), display.workArea);
});

test('fullscreen detection requires covering all four monitor edges, not just a maximized work area', () => {
  const monitor = { left: 1920, top: -100, right: 2820, bottom: 1340 };
  assert.equal(geometry.coversMonitor({ ...monitor }, monitor), true);
  assert.equal(geometry.coversMonitor({ ...monitor, left: 1919, bottom: 1341 }, monitor), true);
  assert.equal(geometry.coversMonitor({ ...monitor, bottom: 1292 }, monitor), false);
  assert.equal(geometry.coversMonitor({ ...monitor, left: 1950 }, monitor), false);
  assert.equal(geometry.coversMonitor(null, monitor), false);
});
test('taskbar visibility is applied per monitor and preserves reservations on other edges', () => {
  assert.deepEqual(geometry.workArea(display, [{ ...bar, displayId: 2, visible: false }]), display.workArea);
  assert.deepEqual(geometry.workArea({ ...display, workArea: { x: 40, y: 0, width: 1880, height: 1032 } }, [{ ...bar, visible: false }]), { x: 40, y: 0, width: 1880, height: 1080 });
  const portrait = { id: 2, bounds: { x: -900, y: 100, width: 900, height: 1440 }, workArea: { x: -852, y: 100, width: 852, height: 1440 } };
  assert.deepEqual(geometry.workArea(portrait, [{ displayId: 2, edge: 'left', visible: false, rect: { left: -900, top: 100, right: -852, bottom: 1540 } }]), portrait.bounds);
});
test('clamping keeps all four character edges inside the selected display without resizing it', () => {
  const area = { x: -900, y: 100, width: 900, height: 1440 };
  assert.deepEqual(geometry.clampPosition({ x: -1000, y: -20, width: 200, height: 250 }, area), { x: -900, y: 100 });
  assert.deepEqual(geometry.clampPosition({ x: -50, y: 1500, width: 200, height: 250 }, area), { x: -200, y: 1290 });
  assert.deepEqual(geometry.clampPosition({ x: -500, y: 600, width: 200, height: 250 }, area), { x: -500, y: 600 });
});

test('window size lands on whole physical pixels at common DPI factors', () => {
  for (const scale of [0.7, 0.85, 1, 1.2, 1.25, 1.5, 1.8, 2.2]) {
    const { width, height, base, padding } = geometry.windowSize(scale);
    for (const dpi of [1, 1.25, 1.5, 2]) {
      assert.equal(width * dpi, Math.round(width * dpi), `width ${width}@${dpi}x`);
      assert.equal(height * dpi, Math.round(height * dpi), `height ${height}@${dpi}x`);
    }
    assert.equal((base + padding * 2) % 4, 0, 'width 为 4 的倍数，25% 步进 DPI 均为整数像素');
  }
});

/* ---------- 角色值守条（T-018） ---------- */

test('char rail picks the opposite side of the screen from the pet', () => {
  const area = { x: 0, y: 0, width: 1920, height: 1032 };
  const size = { width: 210, height: 96 };
  const left = geometry.charRailPlace({ x: 200, y: 500, width: 200, height: 240 }, area, size, 8);
  assert.equal(left.side, 'right');
  assert.equal(left.x, 200 + 200 + 8);
  assert.equal(left.y, 500 + 240 - 96 - 2);
  const right = geometry.charRailPlace({ x: 1500, y: 500, width: 200, height: 240 }, area, size, 8);
  assert.equal(right.side, 'left');
  assert.equal(right.x, 1500 - 210 - 8);
});

test('char rail clamps to the work area and stays beside the pet edge', () => {
  const area = { x: 40, y: 20, width: 900, height: 700 };
  const size = { width: 200, height: 100 };
  // 桌宠横跨右半屏时条在左；左边放不下就贴工作区左缘，并垂直夹到底边。
  const edge = geometry.charRailPlace({ x: 70, y: 650, width: 900, height: 260 }, area, size, 8);
  assert.equal(edge.side, 'left');
  assert.equal(edge.x, area.x);
  assert.equal(edge.y, area.y + area.height - size.height);
  // 负坐标的第二块显示器：按桌宠所在工作区计算，不按主屏。
  const second = { x: -1360, y: 100, width: 1360, height: 900 };
  const far = geometry.charRailPlace({ x: -1300, y: 100, width: 200, height: 240 }, second, size, 8);
  assert.equal(far.side, 'right');
  assert.equal(far.x, -1300 + 200 + 8);
  assert.equal(far.y, 100 + 240 - 100 - 2);
  assert.ok(far.x >= second.x && far.x + far.width <= second.x + second.width);
  assert.ok(far.y >= second.y && far.y + far.height <= second.y + second.height);
});

test('char rail hugs the visible character box, not the transparent window edge', () => {
  const area = { x: 0, y: 0, width: 1920, height: 1032 };
  const size = { width: 220, height: 96 };
  // 实机：petWin 外框 x=1593..1933，角色本体 petRect.x≈1734；条要贴着角色本体外侧。
  const petBody = { x: 1734, y: 700, width: 180, height: 260 };
  const left = geometry.charRailPlace(petBody, area, size, 2);
  assert.equal(left.side, 'left');
  assert.equal(left.x + left.width, petBody.x - 2, 'rail.right = petRect.x - 2');
  assert.ok(left.x + left.width <= petBody.x);
  assert.equal(left.y + left.height, petBody.y + petBody.height - 2, 'rail.bottom = petRect.bottom - 2');
  // 桌宠在左半屏：条贴着角色本体右侧，gap 相同。
  const leftBody = { x: 200, y: 700, width: 180, height: 260 };
  const right = geometry.charRailPlace(leftBody, area, size, 2);
  assert.equal(right.side, 'right');
  assert.equal(right.x, leftBody.x + leftBody.width + 2);
  assert.ok(right.x >= leftBody.x + leftBody.width);
});

/* ---------- 桌宠右键自绘菜单定位（T-105） ---------- */
const petGeo = require('../src/main/geometry');

test('petMenuPlace 右侧放得下：贴右缘 + 6，顶部对齐 anchor.y - 24', () => {
  const workArea = { x: 0, y: 0, width: 1920, height: 1032 };
  const pet = { x: 200, y: 600, width: 180, height: 260 };
  const r = petGeo.petMenuPlace({ anchor: { x: 380, left: 200, y: 665 }, size: { width: 220, height: 300 }, workArea, pet });
  assert.equal(r.side, 'right');
  assert.equal(r.x, 386);
  assert.equal(r.y, 641);
});

test('petMenuPlace 右侧放不下翻到左侧：贴可见左缘 - 6 - 宽', () => {
  const workArea = { x: 0, y: 0, width: 1920, height: 1032 };
  const pet = { x: 1720, y: 400, width: 180, height: 260 };
  const r = petGeo.petMenuPlace({ anchor: { x: 1900, left: 1720, y: 465 }, size: { width: 220, height: 300 }, workArea, pet });
  assert.equal(r.side, 'left');
  assert.equal(r.x, 1720 - 6 - 220);
  assert.equal(r.y, 465 - 24);
});

test('petMenuPlace 顶部与底部夹进工作区，上下各留 8px', () => {
  const workArea = { x: 0, y: 0, width: 1920, height: 1032 };
  const size = { width: 220, height: 300 };
  const top = petGeo.petMenuPlace({ anchor: { x: 100, left: 0, y: 10 }, size, workArea, pet: { x: 0, y: 0, width: 100, height: 200 } });
  assert.equal(top.y, 8, '顶部贴到工作区上沿留 8px');
  const bottom = petGeo.petMenuPlace({ anchor: { x: 100, left: 0, y: 2000 }, size, workArea, pet: { x: 0, y: 780, width: 100, height: 252 } });
  assert.equal(bottom.y, 1032 - 300 - 8, '底部贴到工作区下沿留 8px');
});

test('petMenuPlace 翻边后仍与桌宠相交时水平推开，绝不盖住桌宠', () => {
  const workArea = { x: 0, y: 0, width: 500, height: 800 };
  const pet = { x: 200, y: 300, width: 200, height: 200 };
  const size = { width: 300, height: 200 };
  const r = petGeo.petMenuPlace({ anchor: { x: 400, left: 200, y: 350 }, size, workArea, pet });
  assert.equal(r.x, 401, '右侧推不开就水平推到最近非重叠位置');
  assert.ok(r.x >= pet.x + pet.width || r.x + size.width <= pet.x, '菜单矩形不与桌宠矩形相交');
});

test('petMenuPlace 工作区比菜单还窄：仍返回不压桌宠的位置，不抛异常', () => {
  const workArea = { x: 0, y: 0, width: 100, height: 800 };
  const pet = { x: 0, y: 300, width: 100, height: 200 };
  const size = { width: 200, height: 200 };
  const r = petGeo.petMenuPlace({ anchor: { x: 100, left: 0, y: 350 }, size, workArea, pet });
  assert.equal(r.y, 326, '纵向仍按 anchor.y - 24');
  assert.ok(r.x >= pet.x + pet.width || r.x + size.width <= pet.x, '菜单不与桌宠相交');
});
