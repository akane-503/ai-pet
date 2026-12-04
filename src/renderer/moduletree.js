'use strict';
(function () {
  const $ = (selector) => document.querySelector(selector);
  const key = 'aipet.moduleRoot';
  const REFRESH_MS = 15000;

  let selection = 0;
  let manual = false;
  let reading = false;
  let timer = null;

  function setStatus(text, isError) {
    const node = $('#source');
    node.textContent = text || '';
    node.classList.toggle('is-error', !!isError);
  }

  function emptyState(title, hint) {
    const box = document.createElement('div');
    box.className = 'tb-empty';
    const name = document.createElement('b');
    name.className = 'tb-empty-title';
    name.textContent = title;
    const note = document.createElement('p');
    note.className = 'tb-empty-hint';
    note.textContent = hint;
    box.append(name, note);
    return box;
  }

  async function openTarget(kind, target) {
    if (!target) return;
    setStatus(kind === 'log' ? '正在打开日志…' : '正在打开工作树…');
    try {
      await window.pet.invoke('module-tree:open', { kind, target });
      setStatus(kind === 'log' ? '已打开日志。' : '已打开工作树目录。');
    } catch (error) {
      setStatus('打不开：' + (error && error.message ? error.message : error), true);
    }
  }

  // 轮询刷新：结构没变就原地补丁（保住 <details> 展开态、键盘焦点、hover、滚动位置、
  // 文本选区和已解码的头像），只有空态 ↔ 看板这类结构变化才整块替换。
  function paint(view) {
    const host = $('#view');
    if (typeof window.syncTeamBoard === 'function') {
      return window.syncTeamBoard(host, view, document, { onOpen: openTarget });
    }
    host.replaceChildren(window.renderTeamBoard(view, document, { onOpen: openTarget }));
    return 'rebuilt';
  }

  async function read(quiet) {
    if (reading) return;
    const request = ++selection;
    const root = $('#root').value.trim();
    const host = $('#view');
    if (!root) {
      host.replaceChildren(emptyState('还没有选择项目', '选择项目目录后，这里会显示谁在干活、做到哪、额度还剩多少。'));
      return;
    }
    reading = true;
    if (!quiet) setStatus('正在读取协作进度…');
    try {
      const view = await window.pet.invoke('module-tree:read', root);
      if (request !== selection) return;
      try { localStorage.setItem(key, root); } catch { /* the board still renders */ }
      paint(view);
      setStatus('刚刚更新 · 每 15 秒自动刷新');
    } catch (error) {
      if (request !== selection) return;
      host.replaceChildren(emptyState('暂时读不到协作进度', (error && error.message) || '请确认项目目录和控制面可用，或稍后刷新。'));
      setStatus('读取失败', true);
    } finally {
      reading = false;
    }
  }

  $('#root').addEventListener('input', () => { manual = true; selection++; setStatus('手选目录'); });
  $('#read').addEventListener('click', () => { read(); });
  $('#root').addEventListener('keydown', (event) => { if (event.key === 'Enter') read(); });
  $('#pick').addEventListener('click', async () => {
    const request = ++selection;
    const dir = await window.pet.invoke('pick-directory');
    if (!dir || request !== selection) return;
    manual = true;
    $('#source').textContent = '手选目录';
    $('#root').value = dir;
    read();
  });
  try { $('#root').value = localStorage.getItem(key) || ''; } catch { /* empty field is fine */ }
  async function followWorkspace() {
    if (manual) return;
    const request = ++selection;
    const current = await window.pet.invoke('project:workspace').catch(() => null);
    if (request !== selection) return;
    if (current?.project) $('#root').value = current.project;
    $('#source').textContent = current?.project ? '已识别当前项目' : '未识别到当前项目，可手动选择目录';
    await read();
  }
  window.addEventListener('focus', followWorkspace);
  // 只有这一个定时器；后台轮询不闪「正在读取」，指针/焦点状态由补丁保留。
  timer = setInterval(() => { if (!document.hidden) void read(true); }, REFRESH_MS);
  window.addEventListener('beforeunload', () => { if (timer) clearInterval(timer); });
  void followWorkspace();
})();
