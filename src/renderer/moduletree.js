'use strict';
(function () {
  const $ = (selector) => document.querySelector(selector);
  const key = 'aipet.moduleRoot';
  const REFRESH_MS = 15000;

  // 状态行只说清「现在是什么模式」，不再每轮换一次文案——同一个模式重复触发时
  // 一个字都不写（保住用户在状态行里选中的文字）。
  const AUTO = '已识别当前项目 · 每 15 秒自动刷新';
  const AUTO_NONE = '未识别到当前项目，可手动选择目录 · 每 15 秒自动刷新';
  const MANUAL = '手选目录后已停止自动跟随，点「自动识别当前项目」恢复 · 每 15 秒自动刷新';

  let selection = 0;
  let manual = false;
  let recognized = false;
  let painted = false;
  let reading = false;
  let timer = null;

  function modeText() {
    if (manual) return MANUAL;
    return recognized ? AUTO : AUTO_NONE;
  }

  // T-088：文本没变就不写。无条件写 textContent 会每 15 秒换一次文本节点，
  // 让用户在里面选中的文字失效。
  function setText(node, text) {
    if (!node) return;
    const next = text || '';
    if (node.textContent !== next) node.textContent = next;
  }

  function setStatus(text, isError) {
    const node = $('#source');
    setText(node, text);
    const want = !!isError;
    if (node.classList.contains('is-error') !== want) node.classList.toggle('is-error', want);
  }

  // 错误提示条放在 #view 之外：读失败时看板节点一个都不动（展开态、焦点、选区全留）。
  function showNotice(title, hint) {
    const box = $('#notice');
    if (!box) return;
    setText($('#notice-title'), title);
    setText($('#notice-hint'), hint);
    if (box.hidden) box.hidden = false;
  }

  function hideNotice() {
    const box = $('#notice');
    if (box && !box.hidden) box.hidden = true;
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
    const label = { manager: '验收入口', log: '日志', dir: '工作树目录' }[kind];
    if (!label) return;
    setStatus('正在打开' + label + '…');
    try {
      const opened = await window.pet.invoke('module-tree:open', { kind, target });
      if (!opened) { setStatus('未能打开' + label + '。', true); return; }
      setStatus('已打开' + label + '。');
    } catch (error) {
      setStatus('打不开：' + (error && error.message ? error.message : error), true);
    }
  }

  // 轮询刷新：数据没变整块跳过；结构没变就原地补丁（保住 <details> 展开态、键盘焦点、
  // hover、滚动位置、文本选区和已解码的头像），只有空态 ↔ 看板这类结构变化才整块替换。
  // module-tree-view.js 一定先于本脚本加载，所以这里不再保留整树重建的兜底分支。
  function paint(view) {
    return window.syncTeamBoard($('#view'), view, document, { onOpen: openTarget });
  }

  async function read(quiet) {
    if (reading) return;
    const request = ++selection;
    const root = $('#root').value.trim();
    const host = $('#view');
    if (!root) {
      hideNotice();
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
      painted = true;
      hideNotice();
      setStatus(modeText());
    } catch (error) {
      if (request !== selection) return;
      const hint = (error && error.message) || '请确认项目目录和控制面可用，或稍后刷新。';
      // 读失败不整板清空：保留上一次好渲染（展开态、焦点、选区），只在看板上方给一条提示。
      // 从来没有过成功渲染时才退回空态。
      if (painted) showNotice('暂时读不到协作进度', hint);
      else host.replaceChildren(emptyState('暂时读不到协作进度', hint));
      setStatus('读取失败', true);
    } finally {
      reading = false;
    }
  }

  $('#root').addEventListener('input', () => { manual = true; selection++; setStatus(modeText()); });
  $('#read').addEventListener('click', () => { read(); });
  $('#root').addEventListener('keydown', (event) => { if (event.key === 'Enter') read(); });
  $('#pick').addEventListener('click', async () => {
    const request = ++selection;
    const dir = await window.pet.invoke('pick-directory');
    if (!dir || request !== selection) return;
    manual = true;
    const input = $('#root');
    if (input.value !== dir) input.value = dir;
    setStatus(modeText());
    read();
  });
  // 手选目录后跟随就停了；这里给一个显式入口回到自动跟随（不新增任何轮询）。
  $('#auto').addEventListener('click', () => {
    manual = false;
    void followWorkspace();
  });
  try { $('#root').value = localStorage.getItem(key) || ''; } catch { /* empty field is fine */ }
  async function followWorkspace() {
    if (manual) return;
    const request = ++selection;
    const current = await window.pet.invoke('project:workspace').catch(() => null);
    if (request !== selection) return;
    recognized = !!(current && current.project);
    // T-088：根目录与状态文本都没变就不写——每 alt-tab 一次就覆写一遍，会让状态文字
    // 在两种文案之间来回跳，也会冲掉用户选中的文字。
    const input = $('#root');
    if (current && current.project && input.value !== current.project) input.value = current.project;
    setStatus(modeText());
    // 跟随是后台行为：不闪「正在读取」，状态文案保持稳定。
    await read(true);
  }
  window.addEventListener('focus', followWorkspace);
  // 只有这一个定时器；后台轮询不闪「正在读取」，指针/焦点状态由补丁保留。
  timer = setInterval(() => { if (!document.hidden) void read(true); }, REFRESH_MS);
  window.addEventListener('beforeunload', () => { if (timer) clearInterval(timer); });
  void followWorkspace();
})();
