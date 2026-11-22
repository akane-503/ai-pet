'use strict';
(function () {
  const $ = (selector) => document.querySelector(selector);
  const key = 'aipet.moduleRoot';

  let selection = 0;
  let manual = false;
  async function read() {
    const request = ++selection;
    const root = $('#root').value.trim();
    const host = $('#view');
    if (!root) {
      host.replaceChildren();
      const hint = document.createElement('p');
      hint.className = 'hint';
      hint.textContent = '填项目目录后读取。';
      host.append(hint);
      return;
    }
    host.textContent = '正在读取控制面…';
    try {
      const view = await window.pet.invoke('module-tree:read', root);
      if (request !== selection) return;
      try { localStorage.setItem(key, root); } catch { /* the tree still renders */ }
      host.replaceChildren(window.renderModuleTree(view, document));
    } catch (error) {
      if (request !== selection) return;
      host.textContent = '读取失败：' + error.message;
    }
  }

  $('#root').addEventListener('input', () => { manual = true; selection++; $('#source').textContent = '手选目录'; });
  $('#read').addEventListener('click', read);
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
  void followWorkspace();
})();
