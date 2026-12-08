'use strict';
(function () {
  const $ = (s) => document.querySelector(s);
  const fmtMoney = (v, cur) => (v === null || v === undefined || !Number.isFinite(v)) ? '—' : (cur === 'USD' ? '$' : cur === 'CNY' ? '¥' : (/^[A-Z]{3}$/.test(cur) ? cur + ' ' : '')) + (Math.abs(v) >= 1000 ? v.toFixed(0) : v.toFixed(2));
  const fmtLeft = (sec) => {
    if (!Number.isFinite(sec) || sec <= 0) return '';
    if (sec < 60) return '不到1分钟';
    const minutes = Math.floor(sec / 60);
    const hours = Math.floor(minutes / 60), days = Math.floor(hours / 24);
    if (days) return days + '天' + (hours % 24 ? (hours % 24) + '小时' : '');
    if (hours) return hours + '小时' + (minutes % 60 ? (minutes % 60) + '分' : '');
    return minutes + '分钟';
  };
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  // 额度源徽标：官方 harness / 模型 API / 中转。只做静态 chip，颜色来自 tokens.css。
  const BADGE_TEXT = { official: '官方', api: 'API', relay: '中转' };
  const familyKind = (family) => family === 'harness' ? 'official' : (family === 'api' || family === 'relay') ? family : null;
  const srcBadge = (kind) => (BADGE_TEXT[kind] ? `<span class="src-badge" data-kind="${kind}">${BADGE_TEXT[kind]}</span>` : '');
  // 这个源会不会渲染常规额度窗口行：合并「出路提示」行前先确认常规行真的在，
  // 免得提示跟着消失（源被停用、只剩余额行、刷新出错都各自保留提示行）。
  const quotaWindowRows = (d, providerId) => {
    const p = (d.config.providers || []).find((x) => x.id === providerId);
    if (!p) return [];
    if (d.quotaProviderIds ? !d.quotaProviderIds.includes(p.id) : !p.enabled) return [];
    const s = d.snapshots && d.snapshots[providerId];
    if (!s) return [];
    if (p.type === 'gemini' && s.source === 'api-key') return []; // 直连 API Key 没有窗口行
    if (!s.ok && !s.stale) return [];
    const official = p.type === 'gemini' && !s.relay && s.windows?.length;
    if (!official && window.PetUsage.isRelay(p, s)) return [];
    if (s.balance !== null && s.balance !== undefined) return [];
    return (official && s.geminiModelWindows?.length ? s.geminiModelWindows : window.PetUsage.quotaWindows(p, s)) || [];
  };
  const tokenColor = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const projectView = $('#project-view');
  const projectRoot = $('#project-root');
  const projectRefresh = $('#project-refresh');
  const projectMessage = $('#project-message');
  const projectSource = $('#project-source');
  const projectResults = $('#project-results');
  const projectPicks = $('#project-picks');
  const projectLock = $('#project-lock');
  const projectKey = 'aipet.projectRoot';
  const baseName = (p) => String(p || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop();
  // 菜单打开项目面板时，主进程把意图放进 URL query，首帧就能按 560 宽、项目打开的状态布局，
  // 不必先出 296 宽再靠 IPC 追着改尺寸。
  let launch = null;
  try { launch = typeof location !== 'undefined' ? new URLSearchParams(location.search) : null; } catch { launch = null; }
  const initialProject = !!launch && launch.get('project') === '1';
  const initialRoot = (launch && launch.get('root')) || '';
  const initialId = (launch && launch.get('id')) || '';
  const initialSource = (launch && launch.get('source')) || '';
  const initialLane = (launch && launch.get('lane')) || '';
  const initialKind = (launch && launch.get('kind')) || '';
  const initialReason = (launch && launch.get('reason')) || '';
  const reduceMotion = () => { try { return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; } };
  let projectSelection = 0;
  let projectOrigin = '手选目录';
  let projectDataRoot = ''; // 最近一次成功读进面板的项目根；自动轮询据此只在根变化时重读
  let projectMode = 'cockpit'; // cockpit = 六泳道驾驶舱（默认首屏）| tree = 任务树（血统）| map = Agent 架构图（血统）
  let projectWide = false;  // 拉开模式：折叠上方、面板向右扩宽
  let lastProjectData = null;
  let lastCockpit = null;
  let cockpitRoot = '';
  let cockpitTarget = null;
  // —— 只在真的变了时才写 DOM ——
  // 数据推送最快 1 次/秒、驾驶舱轮询 30 秒一次：写一个一模一样的值同样会触发样式失效与布局，
  // 所以所有「写文本 / 写根变量 / 写控件值」都先比较再写。
  const setText = (el, text) => {
    if (!el) return;
    const next = String(text ?? '');
    if (el.textContent === next) return;
    el.textContent = next;
  };
  const rootVarSync = {};
  const setRootVar = (name, value) => {
    const next = String(value ?? '');
    if (rootVarSync[name] === next) return;
    rootVarSync[name] = next;
    document.documentElement.style.setProperty(name, next);
  };
  // 项目锁定：按钮文案 + 来源行。锁定后 root 固定，来源行写「已锁定：…」；
  // 自动模式写「跟随最近输入 · 来源」，避免单窗口内切项目时误以为串项目。
  // 锁定语义（本轮定稿）：锁定后 #project-root 变只读，手输不再能覆盖锁定根；
  // 想换目录先点「解除锁定」。30 秒轮询每轮都会走到这里，所以值没变就一个字节都不写。
  const lockSync = { on: null, text: '', title: '' };
  function applyProjectLock(locked, root) {
    if (!projectLock) return;
    const on = !!locked;
    const text = on ? '🔓 解除锁定' : '🔒 锁定当前项目';
    const title = on
      ? '已锁定：' + (root || projectRoot.value.trim())
      : '锁定当前项目，不再跟随最近真实输入';
    if (lockSync.on !== on) {
      lockSync.on = on;
      if (projectLock.dataset) projectLock.dataset.locked = on ? '1' : '0';
      // 离屏测试桩只有 setAttribute；真实 DOM 同时保留 dataset 供点击回调读取。
      if (typeof projectLock.setAttribute === 'function') {
        projectLock.setAttribute('data-locked', on ? '1' : '0');
        projectLock.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
      projectRoot.readOnly = on;
      projectRoot.title = on ? '已锁定当前项目；解除锁定后才能改目录' : '';
    }
    if (lockSync.text !== text) { lockSync.text = text; projectLock.textContent = text; }
    if (lockSync.title !== title) { lockSync.title = title; projectLock.title = title; }
  }
  const projectSourceText = (root) => projectOrigin.startsWith('已锁定')
    ? '已锁定：' + (root || projectRoot.value.trim())
    : projectOrigin + (root ? '\n' + root : '');
  // 首次显示要等数据/项目读取都落地；之后不再重播入场动画，重复点菜单也不会重新拉数据。
  let panelDataReady = false;
  let panelRevealed = false;
  let projectSettled = !initialProject;
  let projectLoadFailed = false;
  let projectOpenSignature = initialProject
    ? (initialRoot && (initialKind === 'acceptance' || (initialId && initialSource))
      ? [initialRoot, initialId, initialSource, initialLane, initialKind, initialReason].join('|') : 'menu')
    : '';
  // 面板高度只按上限申请，内容再多也由面板内部滚动，不把窗口撑出屏幕。
  const PANEL_MAX_H = 720;
  const applyWide = () => { try { document.querySelector('.panel').classList.toggle('pm-focus', projectWide); } catch {} };
  const playPanelIn = () => {
    if (panelRevealed || reduceMotion()) return;
    try {
      const panel = document.querySelector('.panel');
      if (!panel || !panel.classList) return;
      panel.classList.remove('panel-in');
      void panel.offsetWidth;
      panel.classList.add('panel-in');
    } catch {}
  };
  const canReveal = () => panelDataReady && (!projectView.open || projectSettled);
  // 面板高度只在内容真的变了（或需要 reveal）时才重新量：量 scrollHeight 是一次强制同步布局，
  // 1Hz 的数据推送里绝大多数帧内容一字未改，不该为此把整棵面板重排一遍。
  let sizeDirty = true;
  const markDirty = () => { sizeDirty = true; };
  // reveal=true 只在首次真正显示时发一次；主进程收到后才 show()，避免先露出骨架/窄面板。
  const resize = (reveal) => requestAnimationFrame(() => {
    const show = !!reveal && !panelRevealed && canReveal();
    if (show) { playPanelIn(); panelRevealed = true; }
    if (!show && !sizeDirty) return;
    sizeDirty = false;
    window.pet.send('panel:size', {
      h: Math.min(PANEL_MAX_H, Math.ceil(document.querySelector('.panel').scrollHeight) + 16),
      w: projectWide ? 560 : 296,
      reduce: reduceMotion(),
      reveal: show,
    });
  });
  try { projectRoot.value = localStorage.getItem(projectKey) || ''; } catch {}

  function appendReference(parent, id) {
    if (typeof id !== 'string' || !/^[TE]-[a-z0-9-]{1,48}$/i.test(id)) return;
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.textContent = '复制编号';
    copy.setAttribute('aria-label', '复制编号 ' + id);
    copy.addEventListener('click', () => {
      try { copy.textContent = window.projectPanel.copyReference(id) ? '已复制' : '复制失败'; }
      catch { copy.textContent = '复制失败'; }
    });
    parent.append(copy);
  }

  function projectGroup(title, rows) {
    const heading = document.createElement('h2');
    heading.textContent = title;
    projectResults.append(heading);
    const list = document.createElement('ul');
    for (const { text, id } of rows) {
      const item = document.createElement('li');
      item.textContent = text;
      appendReference(item, id);
      list.append(item);
    }
    projectResults.append(list);
  }

  // 任务树：图形化竖向树——根卡片（进度环）→ 角色节点（头像）→ 任务卡（状态点/彩条），
  // 左侧竖轨 + 肘形连线，点任务卡展开执行细节。纯 CSS 连线，展开收起不用重新测量。
  function projectTasks(project) {
    const heading = document.createElement('h2');
    heading.textContent = 'PM 任务树';
    projectResults.append(heading);
    const wrap = document.createElement('div');
    wrap.className = 'gt';
    wrap.id = 'project-task-tree';
    projectResults.append(wrap);
    const labels = { open: '待办', assigned: '已分派', working: '进行中', ready: '待验收',
      blocked: '阻塞', waiting: '等待处理', failed: '失败', done: '已完成', ended: '已结束' };
    const tone = (s) => ['done', 'ended'].includes(s) ? 'done' : ['blocked', 'failed'].includes(s) ? 'blocked'
      : s === 'ready' ? 'ready' : s === 'working' ? 'working' : 'open';
    const AVATAR = { L1_pm: '👑', L2_workstream: '🧭', L3_executor: '⚡' };
    const ROLE = { L1_pm: '项目管理', L2_workstream: '工作线', L3_executor: '执行' };
    const nodes = project.org || [];
    const tickets = project.tickets || [];

    const ring = (done, total) => {
      const size = 30, r = 12, c = 2 * Math.PI * r;
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('width', size); svg.setAttribute('height', size); svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
      const bg = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      bg.setAttribute('cx', size / 2); bg.setAttribute('cy', size / 2); bg.setAttribute('r', r);
      bg.setAttribute('fill', 'none'); bg.setAttribute('class', 'gt-ring-track'); bg.setAttribute('stroke-width', 3.5);
      const fg = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      fg.setAttribute('cx', size / 2); fg.setAttribute('cy', size / 2); fg.setAttribute('r', r);
      fg.setAttribute('fill', 'none'); fg.setAttribute('class', 'gt-ring-fill'); fg.setAttribute('stroke-width', 3.5);
      fg.setAttribute('stroke-linecap', 'round');
      fg.setAttribute('stroke-dasharray', `${Math.round(c * (total ? done / total : 0))} ${Math.round(c)}`);
      fg.setAttribute('transform', `rotate(-90 ${size / 2} ${size / 2})`);
      const label = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      label.setAttribute('x', size / 2); label.setAttribute('y', size / 2 + 3); label.setAttribute('text-anchor', 'middle');
      label.textContent = total ? done : '—';
      svg.append(bg, fg, label);
      return svg;
    };

    const done = tickets.filter((t) => ['done', 'ended'].includes(t.status)).length;
    const busy = tickets.filter((t) => t.status === 'working').length;
    const stuck = tickets.filter((t) => ['blocked', 'failed'].includes(t.status)).length;
    const root = document.createElement('div');
    root.className = 'gt-root';
    root.append(ring(done, tickets.length));
    const name = document.createElement('b');
    name.className = 'gt-name';
    name.textContent = project.name || '项目';
    name.title = project.goal || project.name || '';
    root.append(name);
    if (tickets.length) {
      const chip = (text, cls) => { const s = document.createElement('span'); s.className = 'pm-chip ' + cls; s.textContent = text; return s; };
      if (busy) root.append(chip(busy + ' 进行中', 'st-working'));
      if (stuck) root.append(chip(stuck + ' 卡住', 'st-blocked'));
    }
    wrap.append(root);
    const tree = document.createElement('ul');
    tree.className = 'gt-branch';
    wrap.append(tree);
    const rendered = new Set();

    function taskRow(ticket, parent) {
      const row = document.createElement('li');
      row.className = 'gt-item';
      const st = tone(ticket.status);
      const card = document.createElement('details');
      card.className = 'gt-task st-' + st;
      const summary = document.createElement('summary');
      const dot = document.createElement('span');
      dot.className = 'gt-dot' + (ticket.status === 'working' ? ' pulse' : '');
      summary.append(dot);
      const id = document.createElement('span');
      id.className = 'gt-id';
      id.textContent = ticket.id;
      summary.append(id);
      const title = document.createElement('span');
      title.className = 'gt-title';
      title.textContent = ticket.title || '';
      title.title = ticket.id + ' · ' + (ticket.title || '');
      summary.append(title);
      const status = document.createElement('span');
      status.className = 'pm-chip st-' + st;
      status.textContent = ticket.rawStatus || labels[ticket.status] || '状态未知';
      summary.append(status);
      card.append(summary);
      const assignment = ticket.assignment;
      const facts = [
        'Agent · ' + (assignment?.workerId || (assignment ? '未知' : '未分派')),
        '会话 · ' + (assignment?.sessionLabel
          ? assignment.sessionLabel + (assignment.sessionId ? ' · ' + assignment.sessionId : '')
          : assignment?.sessionId || (assignment ? '未知' : '未分派')),
        '工作树 · ' + (assignment?.worktree
          ? assignment.worktree + (assignment.worktreeRegistered ? '（Git 已登记）' : '（未核实 Git 登记）')
          : '未关联'),
      ];
      if (assignment?.branch) facts.push('分支 · ' + assignment.branch);
      if (ticket.lease) facts.push('租约 · ' + (ticket.lease.active ? '有效' : '已过期') + ' · ' + new Date(ticket.lease.expiresAt).toLocaleString());
      if (ticket.evidence) facts.push('最近验证 · ' + (ticket.evidence.exit === 0 ? '通过' : '结果未知或失败')
        + (ticket.evidence.head ? ' · ' + ticket.evidence.head.slice(0, 8) : ''));
      if (ticket.summary) facts.push('报告 · ' + ticket.summary);
      for (const text of facts) {
        const fact = document.createElement('p');
        fact.className = 'task-meta';
        fact.textContent = text;
        card.append(fact);
      }
      appendReference(card, ticket.id);
      row.append(card);
      parent.append(row);
    }
    function nodeRow(node, parent) {
      if (rendered.has(node.id)) return;
      rendered.add(node.id);
      const row = document.createElement('li');
      row.className = 'gt-item';
      const card = document.createElement('div');
      card.className = 'gt-node';
      const avatar = document.createElement('span');
      avatar.className = 'gt-avatar';
      avatar.textContent = AVATAR[node.role] || '🧩';
      avatar.title = ROLE[node.role] || '未标注角色';
      card.append(avatar);
      const title = document.createElement('b');
      title.className = 'gt-node-name';
      title.textContent = node.sessionLabel || node.title || node.id;
      title.title = node.title || '';
      card.append(title);
      const role = document.createElement('span');
      role.className = 'pm-chip';
      role.textContent = ROLE[node.role] || node.role || '角色未知';
      card.append(role);
      row.append(card);
      const children = document.createElement('ul');
      children.className = 'gt-branch';
      row.append(children);
      parent.append(row);
      for (const ticket of tickets.filter((ticket) => ticket.nodeId === node.id)) taskRow(ticket, children);
      for (const child of nodes.filter((child) => child.parentId === node.id)) nodeRow(child, children);
    }
    for (const node of nodes.filter((node) => !node.parentId || !nodes.some((parent) => parent.id === node.id))) nodeRow(node, tree);
    for (const node of nodes) nodeRow(node, tree);
    for (const ticket of tickets.filter((ticket) => !nodes.some((node) => node.id === ticket.nodeId))) taskRow(ticket, tree);
    if (!nodes.length && !tickets.length) {
      const empty = document.createElement('li');
      empty.className = 'gt-item';
      const card = document.createElement('div');
      card.className = 'gt-node';
      card.textContent = '暂无 PM 任务';
      empty.append(card);
      tree.append(empty);
    }
  }

  // 六泳道驾驶舱：顶部一句「现在 N 个 Agent 在干 · M 项等你确认」→ 六条泳道卡片 →
  // 工作树四组计数。卡片点开看血统轨（main 上的合入点）、分支、工单详情与日志入口；
  // 「等你确认」卡片直接写本地验收台账（通过 / 有问题，问题必须填一行原因）。
  function cpChip(text, cls) {
    const chip = document.createElement('span');
    chip.className = 'cp-badge' + (cls ? ' ' + cls : '');
    chip.textContent = text;
    return chip;
  }

  function cpMeta(text, cls) {
    const span = document.createElement('span');
    span.className = 'cp-meta-item' + (cls ? ' ' + cls : '');
    span.textContent = text;
    return span;
  }

  function cpFact(parent, label, value) {
    if (!value) return;
    const row = document.createElement('p');
    row.className = 'cp-fact';
    const key = document.createElement('span');
    key.className = 'cp-k';
    key.textContent = label;
    const val = document.createElement('span');
    val.className = 'cp-v';
    val.textContent = value;
    row.append(key, val);
    parent.append(row);
  }

  function cpEmpty(title, hint) {
    const box = document.createElement('div');
    box.className = 'cp-empty';
    const name = document.createElement('b');
    name.textContent = title;
    const text = document.createElement('p');
    text.textContent = hint;
    box.append(name, text);
    return box;
  }

  async function cpOpen(kind, target) {
    if (!window.cockpit || !target) return;
    try {
      const ok = await window.cockpit.open({ kind, target });
      if (!ok) setText(projectMessage, '打不开这个位置，可能已经被移动。');
    } catch {
      setText(projectMessage, '打不开这个位置。');
    }
  }

  function cpAckBox(card) {
    const box = document.createElement('div');
    box.className = 'cp-ack';
    const ok = document.createElement('button');
    ok.type = 'button';
    ok.className = 'cp-ack-ok';
    ok.dataset.ack = 'ok';
    ok.textContent = '通过';
    const issue = document.createElement('button');
    issue.type = 'button';
    issue.className = 'cp-ack-issue';
    issue.dataset.ack = 'issue';
    issue.textContent = '有问题';
    issue.setAttribute('aria-expanded', 'false');
    const reason = document.createElement('div');
    reason.className = 'cp-reason';
    reason.hidden = true;
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'cp-reason-input';
    input.maxLength = 80;
    input.placeholder = '一行原因（必填）';
    input.setAttribute('aria-label', '问题原因');
    const send = document.createElement('button');
    send.type = 'button';
    send.className = 'cp-reason-send';
    send.textContent = '提交';
    send.disabled = true;
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'cp-reason-cancel';
    cancel.textContent = '取消';
    input.addEventListener('input', () => { send.disabled = !input.value.trim(); });
    const closeReason = () => {
      reason.hidden = true;
      issue.setAttribute('aria-expanded', 'false');
      input.value = '';
      send.disabled = true;
      issue.focus();
    };
    issue.addEventListener('click', () => {
      reason.hidden = false;
      issue.setAttribute('aria-expanded', 'true');
      input.focus();
    });
    cancel.addEventListener('click', closeReason);
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.isComposing && !send.disabled) {
        event.preventDefault();
        send.click();
      }
      if (event.key === 'Escape' && !cancel.disabled) {
        event.preventDefault();
        event.stopPropagation();
        closeReason();
      }
    });
    ok.addEventListener('click', () => { void cpSubmitAck(card, 'ok', '', box); });
    send.addEventListener('click', () => {
      if (!input.value.trim()) { input.focus(); return; }
      void cpSubmitAck(card, 'issue', input.value.trim(), box);
    });
    reason.append(input, send, cancel);
    box.append(ok, issue, reason);
    return box;
  }

  async function cpSubmitAck(card, decision, note, box) {
    if (!window.cockpit || !cockpitRoot) return;
    const buttons = [...box.querySelectorAll('button')];
    const wasDisabled = buttons.map((button) => button.disabled);
    const focus = box.contains(document.activeElement) ? document.activeElement : null;
    for (const button of buttons) button.disabled = true;
    let error = box.querySelector('.cp-ack-error');
    if (!error) {
      error = document.createElement('p');
      error.className = 'cp-ack-error';
      error.setAttribute('role', 'status');
      box.append(error);
    }
    error.textContent = decision === 'ok' ? '正在记录…' : '正在提交…';
    try {
      const result = await window.cockpit.ack({ root: cockpitRoot, id: card.id, decision, note, head: card.head });
      if (!result || !result.model) throw new Error('台账已写，但雷达没读回来。');
      lastCockpit = result.model;
      renderCockpit();
      markDirty();
      resize();
      setText(projectMessage, decision === 'ok'
        ? '已通过 ' + card.id
        : '已记下 ' + card.id + ' 的问题');
      // 重渲染会把「通过 / 有问题」按钮一起换掉。卡片可能已经换泳道（通过→已落地、
      // 有问题→卡住）：优先把焦点放回同一张卡；找不到时把状态行变成可聚焦元素，
      // 不让焦点掉到 body，也不要跳到另一张待确认卡上。
      if (focus && document.activeElement === document.body) {
        const acked = findCockpitCard({ id: card.id, source: card.source });
        const summary = acked && acked.querySelector('summary');
        if (summary) summary.focus({ preventScroll: true });
        else { projectMessage.tabIndex = -1; projectMessage.focus(); }
      }
    } catch (caught) {
      buttons.forEach((button, index) => { button.disabled = wasDisabled[index]; });
      if (focus && document.activeElement === document.body) focus.focus();
      error.textContent = String((caught && caught.message) || '写入失败')
        .replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
    }
  }

  // 验收卡最后一行：现在该做什么。雷达没有「下一步」字段，只按卡片已有事实推导，不编状态。
  function cpNextStep(card) {
    if (card.ack?.decision === 'ok') {
      return card.lineage?.merged ? '已确认；需要返工时点「有问题」写一行原因。' : '已确认；分支还没合入 main，交给 PM 合入。';
    }
    if (card.ack?.decision === 'issue') return '按缺口改完重新提交，再看一次。';
    if (card.canAck) return '对照交付物看实际效果，点「通过」，或点「有问题」写一行原因。';
    if (card.needsHuman) return '等你看过实际效果后确认；证据在下面按需展开。';
    return '等 PM 验收，不需要你操作。';
  }

  function cpCard(card) {
    const detail = document.createElement('details');
    detail.className = 'cp-card cp-' + card.lane;
    detail.dataset.id = card.id;
    detail.dataset.source = card.source;
    const summary = document.createElement('summary');
    const dot = document.createElement('span');
    dot.className = 'cp-dot';
    summary.append(dot);
    const id = document.createElement('span');
    id.className = 'cp-id';
    id.textContent = card.id;
    summary.append(id);
    const title = document.createElement('span');
    title.className = 'cp-title';
    title.textContent = card.title;
    summary.append(title);
    const isReview = card.lane === 'confirm' || card.lane === 'review' || !!card.ack;
    if (!isReview) {
      title.title = card.id + ' · ' + card.title;
      for (const badge of card.badges) {
        summary.append(cpChip(badge, badge.includes('main') ? 'cp-badge-ok' : ''));
      }
      const meta = document.createElement('span');
      meta.className = 'cp-meta';
      meta.append(cpMeta(card.hostLabel));
      meta.append(cpMeta('最后动作 · ' + card.lastActivityLabel));
      if (card.worktreeName) meta.append(cpMeta('工作树 · ' + card.worktreeName));
      if (card.stageLabel) meta.append(cpMeta(card.stageLabel));
      summary.append(meta);
    }
    detail.append(summary);

    const body = document.createElement('div');
    body.className = 'cp-body';
    const outcome = document.createElement('div');
    outcome.className = 'cp-outcome';
    cpFact(outcome, '结论', card.summary);
    cpFact(outcome, '缺口', card.gap);
    if (card.ack?.decision === 'issue') cpFact(outcome, '验收问题', card.ack.note);
    if (card.ack?.decision === 'ok') cpFact(outcome, '验收通过', card.ack.at || '已记录');
    if (card.source === 'pm' || card.deliverablePath) cpFact(outcome, '交付物', card.deliverablePath || card.deliverable);
    if (card.deliverablePath && window.cockpit?.openAcceptanceDeliverable) {
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'cp-deliverable-open';
      open.textContent = '打开交付物';
      const notice = document.createElement('span');
      notice.setAttribute('role', 'status');
      open.addEventListener('click', async () => {
        notice.textContent = '';
        open.disabled = true;
        try {
          const result = await window.cockpit.openAcceptanceDeliverable({
            root: cockpitRoot, id: card.id, source: card.source, head: card.head,
          });
          if (!result) notice.textContent = '交付物打不开，请刷新后重试。';
        } catch {
          notice.textContent = '交付物打不开，请刷新后重试。';
        } finally {
          open.disabled = false;
        }
      });
      outcome.append(open, notice);
    }
    if (isReview) cpFact(outcome, '下一步', cpNextStep(card));
    if (outcome.childElementCount) body.append(outcome);
    if (card.canAck) body.append(cpAckBox(card));
    if (isReview) {
      const evidence = document.createElement('details');
      evidence.className = 'cp-evidence';
      const heading = document.createElement('summary');
      heading.textContent = '查看证据';
      evidence.append(heading, cpEvidence(card));
      body.append(evidence);
    } else {
      body.append(cpEvidence(card));
    }
    detail.append(body);
    // 增量渲染的身份证：同一张卡（source + id）跨渲染复用这个 <details>，内容签名变了才换内部。
    detail.__cpKey = cpKey(card);
    detail.__cpSig = cpSig(card);
    return detail;
  }

  function cpEvidence(card) {
    const body = document.createElement('div');
    body.className = 'cp-evidence-body';
    // 血统轨：分支 tip → main 上的合入点。只画雷达给的事实，不猜提交号。
    const lineage = document.createElement('div');
    lineage.className = 'cp-lineage';
    const railLabel = document.createElement('span');
    railLabel.className = 'cp-lineage-label';
    railLabel.textContent = '合入记录';
    const rail = document.createElement('span');
    rail.className = 'cp-rail';
    const branch = document.createElement('b');
    branch.className = 'cp-rail-branch';
    branch.textContent = card.branch || '未记录分支';
    rail.append(branch);
    if (card.head) {
      const head = document.createElement('i');
      head.className = 'cp-rail-head';
      head.textContent = card.head.slice(0, 7);
      rail.append(head);
    }
    const arrow = document.createElement('span');
    arrow.className = 'cp-rail-arrow';
    arrow.textContent = '→';
    rail.append(arrow);
    const main = document.createElement('b');
    main.className = 'cp-rail-main' + (card.lineage && card.lineage.merged ? ' on' : '');
    main.textContent = 'main';
    rail.append(main);
    lineage.append(railLabel, rail);
    body.append(lineage);
    const verdict = document.createElement('p');
    verdict.className = 'cp-verdict' + (card.lineage && card.lineage.merged ? ' ok' : '');
    verdict.textContent = 'main 上的合入点 · ' + card.landedLabel
      + (card.lineage && card.lineage.note ? '（' + card.lineage.note + '）' : '');
    body.append(verdict);
    cpFact(body, '工单', card.id + ' · ' + (card.stageLabel || card.laneLabel)
      + ' · ' + (card.source === 'pm' ? 'PM 工单' : '旧任务板'));
    cpFact(body, '分支', card.branch);
    if (card.lastActivityAt) {
      const at = Date.parse(card.lastActivityAt);
      cpFact(body, '最后动作', (Number.isFinite(at) ? new Date(at).toLocaleString() : card.lastActivityAt)
        + ' · ' + card.lastActivityLabel);
    } else cpFact(body, '最后动作', '还没有运行记录');
    if (card.evidenceAt) cpFact(body, '最近证据', card.evidenceAt);
    cpFact(body, '工作树', card.worktreeName ? card.worktreeName + (card.worktree ? ' · ' + card.worktree : '') : '');
    if (card.source === 'legacy') cpFact(body, '涉及文件', card.deliverable);
    const actions = document.createElement('div');
    actions.className = 'cp-actions';
    if (card.run && card.run.log) {
      const log = document.createElement('button');
      log.type = 'button';
      log.textContent = '打开日志';
      log.addEventListener('click', () => { void cpOpen('log', card.run.log); });
      actions.append(log);
    }
    const dir = card.run && card.run.cwd ? card.run.cwd : card.worktree;
    if (dir) {
      const tree = document.createElement('button');
      tree.type = 'button';
      tree.textContent = '打开工作树';
      tree.addEventListener('click', () => { void cpOpen('dir', dir); });
      actions.append(tree);
    }
    appendReference(actions, card.id);
    if (actions.childElementCount) body.append(actions);
    return body;
  }

  // —— 驾驶舱增量渲染的身份与比对粒度 ——
  // 三层：整体签名（数据一字未改 → 直接返回，零 DOM 写入）→ 泳道（key 复用 section）→
  // 卡片（source:id 复用 <details> 本身，内容签名变了才换内部）。容器节点常驻，所以
  // .cp-scroll 滚动位置、展开态、选中态与键盘焦点都能跨渲染存活。
  const cpKey = (card) => String(card.source || '') + ':' + String(card.id || '');
  const cpSig = (card) => JSON.stringify(card);
  const cpSourcesText = (model) => '数据 · PM ' + (model.sources.pm === 'ok' ? '已读' : '读不到')
    + ' · 旧板 ' + (model.sources.legacy === 'ok' ? '已读' : '没有')
    + ' · git ' + model.sources.git;
  // 「还有 N 条」被点开过的泳道，之后每次渲染都整条铺开（跨渲染存活）。
  const laneExpanded = new Set();
  function lanePlan(lane) {
    const limit = 5;
    if (laneExpanded.has(lane.key)) return { initial: lane.items.slice(), rest: [] };
    const initial = lane.items.slice(0, limit);
    const rest = lane.items.slice(limit);
    const targetIndex = rest.findIndex((card) => cockpitTarget?.id === card.id && cockpitTarget?.source === card.source);
    if (targetIndex >= 0) initial.push(rest.splice(targetIndex, 1)[0]);
    return { initial, rest };
  }
  function cpMoreButton(lane, rest, cards, refs) {
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'cp-more';
    more.textContent = '还有 ' + rest.length + ' 条';
    more.addEventListener('click', () => {
      laneExpanded.add(lane.key);
      for (const card of rest) cards.append(cpCard(card));
      if (more.parentNode) more.parentNode.removeChild(more);
      refs.more = null;
    });
    return more;
  }

  function cpLane(lane) {
    const section = document.createElement('section');
    section.className = 'cp-lane cp-lane-' + lane.key;
    section.dataset.lane = lane.key;
    const head = document.createElement('div');
    head.className = 'cp-lane-head';
    const name = document.createElement('b');
    name.className = 'cp-lane-name';
    name.textContent = lane.label;
    const count = document.createElement('span');
    count.className = 'cp-lane-count';
    count.textContent = String(lane.count);
    head.append(name, count);
    section.append(head);
    // 增量 patch 用的节点引用：patch 时不 querySelector，直接改这几个节点。
    const refs = { name, count, cards: null, empty: null, more: null };
    section.__cp = refs;
    if (!lane.items.length) {
      const empty = document.createElement('p');
      empty.className = 'cp-lane-empty';
      empty.textContent = '没有';
      refs.empty = empty;
      section.append(empty);
      return section;
    }
    const cards = document.createElement('div');
    cards.className = 'cp-cards';
    refs.cards = cards;
    const { initial, rest } = lanePlan(lane);
    for (const card of initial) cards.append(cpCard(card));
    section.append(cards);
    if (rest.length) {
      refs.more = cpMoreButton(lane, rest, cards, refs);
      section.append(refs.more);
    }
    return section;
  }

  function cpWorktrees(worktrees) {
    const detail = document.createElement('details');
    detail.className = 'cp-worktrees';
    const summary = document.createElement('summary');
    summary.className = 'cp-wt-summary';
    const title = document.createElement('b');
    title.textContent = '工作树';
    const totals = document.createElement('span');
    totals.className = 'cp-wt-total';
    totals.textContent = '共 ' + worktrees.summary.total + ' 个 · 可清理 ' + worktrees.summary.cleanable + ' 个';
    const counts = document.createElement('span');
    counts.className = 'cp-wt-counts';
    for (const group of worktrees.groups) {
      const chip = document.createElement('span');
      chip.className = 'cp-wt-count';
      chip.dataset.group = group.key;
      chip.textContent = group.label + ' ' + group.count;
      counts.append(chip);
    }
    summary.append(title, totals, counts);
    detail.append(summary);
    const body = document.createElement('div');
    body.className = 'cp-wt-body';
    const grid = document.createElement('div');
    grid.className = 'cp-wt-groups';
    for (const group of worktrees.groups) {
      const box = document.createElement('div');
      box.className = 'cp-wt-group cp-wt-' + group.key;
      box.dataset.group = group.key;
      const top = document.createElement('div');
      top.className = 'cp-wt-top';
      const name = document.createElement('b');
      name.textContent = group.label;
      const count = document.createElement('span');
      count.className = 'cp-wt-count';
      count.textContent = String(group.count);
      top.append(name, count);
      if (group.key === 'landed') {
        const clean = document.createElement('span');
        clean.className = 'cp-wt-clean';
        clean.textContent = '可清理 ' + worktrees.summary.cleanable;
        top.append(clean);
      }
      box.append(top);
      const list = document.createElement('ul');
      list.className = 'cp-wt-list';
      for (const tree of group.items.slice(0, 4)) {
        const item = document.createElement('li');
        item.textContent = tree.name
          + (tree.branch ? ' · ' + tree.branch : '')
          + (tree.dirty > 0 ? ' · ' + tree.dirty + ' 个改动' : '');
        item.title = tree.path;
        list.append(item);
      }
      if (group.items.length > 4) {
        const more = document.createElement('li');
        more.className = 'cp-wt-more';
        more.textContent = '还有 ' + (group.items.length - 4) + ' 个';
        list.append(more);
      }
      if (!group.items.length) {
        const none = document.createElement('li');
        none.className = 'cp-wt-none';
        none.textContent = '没有';
        list.append(none);
      }
      box.append(list);
      grid.append(box);
    }
    body.append(grid);
    const hint = document.createElement('p');
    hint.className = 'cp-hint';
    hint.textContent = '只显示，不自动删除任何工作树。';
    body.append(hint);
    detail.append(body);
    return detail;
  }

  function cpExternalCard(item) {
    const card = document.createElement('div');
    card.className = 'cp-external-card' + (item.active ? ' on' : '') + (item.hasTeam ? '' : ' no-team');
    const head = document.createElement('div');
    head.className = 'cp-external-head';
    const host = cpChip('Claude Code', 'cp-badge-host');
    const project = document.createElement('b');
    project.className = 'cp-external-project';
    project.textContent = item.projectName || baseName(item.project) || 'Claude Code 项目';
    project.title = item.project;
    const state = document.createElement('span');
    state.className = 'cp-external-state';
    state.textContent = item.active ? '活跃' : item.stale ? '已过期' : '最近';
    head.append(host, project, state);
    card.append(head);
    const title = document.createElement('p');
    title.className = 'cp-external-title';
    title.textContent = item.title;
    card.append(title);
    const meta = document.createElement('div');
    meta.className = 'cp-meta';
    meta.append(cpMeta('最近真人输入 · ' + item.lastActivityLabel));
    if (item.degraded === 'large-transcript') meta.append(cpMeta('大会话已降级读取'));
    else if (item.degraded === 'tail-limited') meta.append(cpMeta('尾部窗口没有真人输入'));
    if (!item.hasTeam) meta.append(cpMeta('没有 .team，不能读 PM 状态'));
    card.append(meta);
    if (item.tickets.length) {
      const tickets = document.createElement('p');
      tickets.className = 'cp-external-tickets';
      tickets.textContent = '项目内工单 · ' + item.tickets
        .map((ticket) => ticket.id + '（' + (ticket.status || '状态未知') + '）').join(' · ');
      card.append(tickets);
    } else {
      const none = document.createElement('p');
      none.className = 'cp-external-tickets';
      none.textContent = item.hasTeam ? '项目内没有可见的进行中工单' : '外部会话 · 未关联工单';
      card.append(none);
    }
    if (item.hasTeam) {
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'cp-external-open';
      open.textContent = '切到项目';
      open.addEventListener('click', () => {
        projectSelection++;
        cockpitTarget = null;
        projectMode = 'cockpit';
        projectRoot.value = item.project;
        projectOrigin = '来自 Claude 会话';
        void readProject();
      });
      card.append(open);
    }
    return card;
  }

  function cpExternal(model) {
    const section = document.createElement('section');
    section.className = 'cp-external';
    const head = document.createElement('div');
    head.className = 'cp-external-band';
    const title = document.createElement('b');
    title.textContent = '外部执行会话';
    const count = document.createElement('span');
    count.textContent = String(model.length);
    head.append(title, count);
    section.append(head);
    const grid = document.createElement('div');
    grid.className = 'cp-external-grid';
    for (const item of model.slice(0, 4)) grid.append(cpExternalCard(item));
    section.append(grid);
    return section;
  }

  // —— 驾驶舱渲染：首帧整棵建，之后按签名增量 patch ——
  let cockpitTree = null;
  const cockpitSync = { sig: null };
  const resetCockpitTree = () => { cockpitTree = null; cockpitSync.sig = null; };

  function buildCockpit(model) {
    projectResults.replaceChildren();
    const tabs = projectModeTabs();
    projectResults.append(tabs);
    const top = document.createElement('div');
    top.className = 'cp-top';
    const headline = document.createElement('p');
    headline.className = 'cp-headline';
    headline.textContent = model.summary.headline;
    top.append(headline);
    // 六泳道计数固定在顶部，不随下面的卡片一起滚走。
    const counts = document.createElement('div');
    counts.className = 'cp-counts';
    for (const lane of model.lanes) {
      const chip = document.createElement('span');
      chip.className = 'cp-count cp-count-' + lane.key;
      chip.dataset.lane = lane.key;
      chip.textContent = lane.label + ' ' + lane.count;
      counts.append(chip);
    }
    top.append(counts);
    const empty = model.empty ? cpEmpty('现在没有任务在跑', '派工或打开一个带 .team 的项目后，六条泳道会自动更新。') : null;
    if (empty) top.append(empty);
    projectResults.append(top);
    const scroll = document.createElement('div');
    scroll.className = 'cp-scroll';
    const external = Array.isArray(model.external) && model.external.length ? cpExternal(model.external) : null;
    if (external) { external.__cpSig = JSON.stringify(model.external || []); scroll.append(external); }
    const lanes = document.createElement('div');
    lanes.className = 'cp-lanes';
    for (const lane of model.lanes) lanes.append(cpLane(lane));
    scroll.append(lanes);
    projectResults.append(scroll);
    const worktrees = cpWorktrees(model.worktrees);
    worktrees.__cpSig = JSON.stringify(model.worktrees);
    projectResults.append(worktrees);
    const sources = document.createElement('p');
    sources.className = 'cp-sources';
    sources.textContent = cpSourcesText(model);
    projectResults.append(sources);
    cockpitTree = { tabs, top, headline, counts, empty, scroll, external, lanes, worktrees, sources };
  }

  // 卡片内容换了但 <details> 本身留着：展开态、选中态不丢，焦点也不掉回 body。
  function refillCard(node, card) {
    const fresh = cpCard(card);
    const open = node.open;
    const selected = node.classList.contains('selected');
    const focused = node.contains && document.activeElement && node.contains(document.activeElement)
      ? document.activeElement : null;
    // 用 firstElementChild 而非 firstChild：<details> 的直系子节点都是元素（summary/body），
    // 语义一致且与测试桩的节点级 mock DOM 同口径。
    while (node.firstElementChild) node.removeChild(node.firstElementChild);
    while (fresh.firstElementChild) node.appendChild(fresh.firstElementChild);
    node.open = open;
    node.classList.toggle('selected', selected);
    if (selected) node.setAttribute('aria-current', 'true');
    else node.removeAttribute('aria-current');
    if (focused) {
      const summary = node.firstElementChild;
      if (summary) summary.focus({ preventScroll: true });
    }
  }

  // 泳道内的卡片列表：按 source:id 复用节点，只增删真正变化的那些。
  function syncLaneCards(cards, want) {
    const next = new Map(want.map((card) => [cpKey(card), card]));
    const live = new Map();
    for (const node of Array.from(cards.children)) {
      const key = node.__cpKey;
      if (!key || !next.has(key) || live.has(key)) { cards.removeChild(node); continue; }
      live.set(key, node);
    }
    let ref = cards.firstElementChild;
    for (const card of want) {
      const key = cpKey(card);
      let node = live.get(key);
      if (node) {
        const sig = cpSig(card);
        if (node.__cpSig !== sig) { node.__cpSig = sig; refillCard(node, card); }
      } else node = cpCard(card);
      if (node === ref) ref = ref.nextElementSibling;
      else cards.insertBefore(node, ref);
    }
  }

  function patchLane(section, lane) {
    const refs = section.__cp;
    setText(refs.name, lane.label);
    setText(refs.count, String(lane.count));
    const { initial, rest } = lanePlan(lane);
    if (!initial.length) {
      if (refs.cards) { section.removeChild(refs.cards); refs.cards = null; }
      if (refs.more) { section.removeChild(refs.more); refs.more = null; }
      if (!refs.empty) {
        const empty = document.createElement('p');
        empty.className = 'cp-lane-empty';
        empty.textContent = '没有';
        refs.empty = empty;
        section.append(empty);
      }
      return;
    }
    if (refs.empty) { section.removeChild(refs.empty); refs.empty = null; }
    if (!refs.cards) {
      const cards = document.createElement('div');
      cards.className = 'cp-cards';
      refs.cards = cards;
      section.insertBefore(cards, refs.more || null);
    }
    syncLaneCards(refs.cards, initial);
    if (!rest.length) {
      if (refs.more) { section.removeChild(refs.more); refs.more = null; }
      return;
    }
    if (!refs.more) { refs.more = cpMoreButton(lane, rest, refs.cards, refs); section.append(refs.more); }
    else setText(refs.more, '还有 ' + rest.length + ' 条');
  }

  // 工作树：<details> 自己留着（展开态不丢），只有数据变了才换内部。
  function patchWorktrees(detail, worktrees) {
    const sig = JSON.stringify(worktrees);
    if (detail.__cpSig === sig) return;
    detail.__cpSig = sig;
    const fresh = cpWorktrees(worktrees);
    while (detail.firstElementChild) detail.removeChild(detail.firstElementChild);
    while (fresh.firstElementChild) detail.appendChild(fresh.firstElementChild);
  }

  function patchCockpit(model) {
    const tree = cockpitTree;
    for (const entry of tree.tabs.__modes) {
      const want = entry.mode === projectMode ? 'on' : '';
      if (entry.button.className !== want) entry.button.className = want;
    }
    setText(tree.headline, model.summary.headline);
    // 顶部计数：泳道 key 复用 chip，只改文字。
    const staleChips = new Map(Array.from(tree.counts.children).map((chip) => [chip.dataset.lane, chip]));
    let ref = tree.counts.firstElementChild;
    for (const lane of model.lanes) {
      let chip = staleChips.get(lane.key);
      if (chip) staleChips.delete(lane.key);
      else {
        chip = document.createElement('span');
        chip.className = 'cp-count cp-count-' + lane.key;
        chip.dataset.lane = lane.key;
      }
      setText(chip, lane.label + ' ' + lane.count);
      if (chip === ref) ref = ref.nextElementSibling;
      else tree.counts.insertBefore(chip, ref);
    }
    for (const chip of staleChips.values()) tree.counts.removeChild(chip);
    // 空态盒：有就留着，没有才建 / 删。
    if (model.empty && !tree.empty) {
      tree.empty = cpEmpty('现在没有任务在跑', '派工或打开一个带 .team 的项目后，六条泳道会自动更新。');
      tree.top.append(tree.empty);
    } else if (!model.empty && tree.empty) {
      tree.top.removeChild(tree.empty);
      tree.empty = null;
    }
    // 外部执行会话带：整条带数据变了才换（内部卡片少，且带自己的「切到项目」动作）。
    const external = Array.isArray(model.external) ? model.external : [];
    const externalSig = JSON.stringify(external);
    if (tree.external && tree.external.__cpSig !== externalSig) {
      tree.scroll.removeChild(tree.external);
      tree.external = null;
    }
    if (!tree.external && external.length) {
      tree.external = cpExternal(external);
      tree.external.__cpSig = externalSig;
      tree.scroll.insertBefore(tree.external, tree.lanes);
    }
    // 六泳道：key 复用 section，只改计数与卡片列表。
    const staleLanes = new Map(Array.from(tree.lanes.children).map((node) => [node.dataset.lane, node]));
    ref = tree.lanes.firstElementChild;
    for (const lane of model.lanes) {
      let section = staleLanes.get(lane.key);
      if (section) { staleLanes.delete(lane.key); patchLane(section, lane); }
      else section = cpLane(lane);
      if (section === ref) ref = ref.nextElementSibling;
      else tree.lanes.insertBefore(section, ref);
    }
    for (const section of staleLanes.values()) tree.lanes.removeChild(section);
    patchWorktrees(tree.worktrees, model.worktrees);
    setText(tree.sources, cpSourcesText(model));
  }

  function renderCockpit() {
    if (!lastCockpit) return;
    const model = lastCockpit;
    const sig = JSON.stringify(model);
    // 数据一字未改：零 DOM 写入 —— 滚动位置、展开态、焦点一个字节都不碰。
    if (cockpitTree && sig === cockpitSync.sig) return;
    if (cockpitTree) patchCockpit(model);
    else buildCockpit(model);
    cockpitSync.sig = sig;
    markDirty();
  }

  // 项目区视图切换：驾驶舱（默认首屏）/ 任务树 / 架构图（后两者是血统视图）；「大图」在独立窗口打开
  function projectModeTabs() {
    const tabs = document.createElement('div'); tabs.className = 'pm-viewtabs';
    tabs.__modes = [];
    const make = (id, label, mode) => {
      const b = document.createElement('button');
      b.type = 'button'; b.id = id; b.textContent = label;
      b.className = mode === projectMode ? 'on' : '';
      b.title = mode === 'cockpit' ? '默认首屏：六泳道驾驶舱' : '血统视图：' + label;
      b.addEventListener('click', () => {
        if (projectMode === mode) return;
        projectMode = mode;
        // 架构图信息密度高，首次切入自动拉开
        if (mode === 'map' && !projectWide) { projectWide = true; applyWide(); }
        readProject();
      });
      tabs.__modes.push({ button: b, mode });
      return b;
    };
    tabs.append(make('project-mode-cockpit', '驾驶舱', 'cockpit'));
    const bloodline = document.createElement('span');
    bloodline.className = 'pm-viewhint';
    bloodline.textContent = '血统';
    tabs.append(bloodline);
    tabs.append(make('project-mode-tree', '任务树', 'tree'));
    tabs.append(make('project-mode-map', '架构图', 'map'));
    // 「大图」不是视图切换而是动作：把 Agent 架构页（含 git 提交图谱与在途智能体）开成独立窗口。
    // 只发送 main.js 里已存在的 open-agent-map IPC，本任务不改 main.js。
    const big = document.createElement('button');
    big.type = 'button'; big.id = 'project-open-agentmap'; big.className = 'pm-bigmap';
    big.textContent = '独立窗口';
    big.title = '在独立窗口打开 Agent 架构图（含提交图谱）';
    big.setAttribute('aria-label', '在独立窗口打开 Agent 架构大图');
    big.addEventListener('click', () => { window.pet.send('open-agent-map'); });
    tabs.append(big);
    return tabs;
  }

  // 视图切换条在驾驶舱首屏也渲染（放在 #project-results 里、泳道之前）——
  // 否则默认视图下没有任何 UI 路径能切到任务树 / 架构图 / Agent 大图。
  // 节点跟着 cockpitTree 常驻：30 秒轮询只 patch 数据，不重建它。

  // 面板版 Agent 架构图：面向用户——先看到谁在忙、忙什么、最新一句进展；PM 细节（编号/工作树/租约）收进展开层
  function projectAgentMap(project) {
    const org = Array.isArray(project.org) ? project.org.filter((o) => o && o.id) : [];
    const tickets = Array.isArray(project.tickets) ? project.tickets : [];
    const statusLabels = { open: '未开始', assigned: '已分派', working: '工作中', ready: '待验收',
      blocked: '卡住了', waiting: '等人', failed: '失败了', done: '已完成', ended: '已结束' };
    const tone = (s) => ['done', 'ended'].includes(s) ? 'done' : ['blocked', 'failed'].includes(s) ? 'blocked' : s === 'ready' ? 'ready' : s === 'working' ? 'working' : 'open';
    const rank = (s) => s === 'working' ? 0 : s === 'ready' ? 1 : ['blocked', 'failed'].includes(s) ? 2 : ['done', 'ended'].includes(s) ? 4 : 3;
    const chip = (text, cls) => { const s = document.createElement('span'); s.className = 'pm-chip' + (cls ? ' ' + cls : ''); s.textContent = text; return s; };
    const factLine = (parent, text, sub) => { const p = document.createElement('p'); if (sub) p.className = 'sub'; p.textContent = text; parent.append(p); };
    const cleanName = (raw) => { const s = String(raw || '').trim(); if (!s) return ''; const parts = s.split('·'); return parts.length > 1 ? parts[parts.length - 1].trim() : s; };
    const nodes = new Map();
    for (const o of org) nodes.set(o.id, { data: o, parent: null, children: [] });
    for (const n of nodes.values()) {
      const p = n.data.parentId && n.data.parentId !== n.data.id ? nodes.get(n.data.parentId) : null;
      if (p) { n.parent = p; p.children.push(n); }
    }
    // 环保护：祖先链异常的节点拉回根层
    for (const n of nodes.values()) {
      let seen = 0, a = n.parent;
      while (a && seen <= nodes.size) { seen++; a = a.parent; }
      if (seen > nodes.size) { n.parent = null; n.children = []; }
    }
    const byNode = new Map();
    for (const t of tickets) {
      const key = t.nodeId && nodes.has(t.nodeId) ? t.nodeId : '__stray__';
      if (!byNode.has(key)) byNode.set(key, []);
      byNode.get(key).push(t);
    }
    let roots = [...nodes.values()].filter((n) => !n.parent);
    if (!roots.length) roots = [{ data: { id: '__root__', title: project.name || '项目', role: 'L1_pm' }, parent: null, children: [] }];
    if (byNode.has('__stray__')) roots[0].children.push({ data: { id: '__stray__', title: '未归属', role: '' }, parent: roots[0], children: [] });
    // 只画有动静的节点：没任务、没阻塞、后代也没动静的 PM 骨架直接折叠掉
    const active = (n) => (byNode.get(n.data.id) || []).length > 0 || !!n.data.blocker || n.children.some(active);
    const alive = (n) => ({ data: n.data, parent: n.parent, children: n.children.filter(active).map(alive).sort((a, b) => {
      const ra = (byNode.get(a.data.id) || []).reduce((m, t) => Math.min(m, rank(t.status)), 9);
      const rb = (byNode.get(b.data.id) || []).reduce((m, t) => Math.min(m, rank(t.status)), 9);
      return ra - rb;
    }) });
    const pruned = roots.map(alive).filter(active);

    const wrap = document.createElement('div'); wrap.className = 'pm-map-wrap';
    // 根卡片：项目名 + 总进度，一眼看到全局
    const done = tickets.filter((t) => ['done', 'ended'].includes(t.status)).length;
    const busy = tickets.filter((t) => t.status === 'working').length;
    const stuck = tickets.filter((t) => ['blocked', 'failed'].includes(t.status)).length;
    const root = document.createElement('div'); root.className = 'pm-root-card';
    const rname = document.createElement('b'); rname.textContent = project.name || '项目';
    root.append(rname);
    if (tickets.length) {
      const bar = document.createElement('span'); bar.className = 'pm-progress';
      const fill = document.createElement('i'); fill.setAttribute('style', 'width:' + Math.round(done / tickets.length * 100) + '%');
      bar.append(fill); root.append(bar);
      root.append(chip(done + '/' + tickets.length + ' 完成', 'ok'));
      if (busy) root.append(chip(busy + ' 项进行中', 'st-working'));
      if (stuck) root.append(chip(stuck + ' 项卡住', 'st-blocked'));
    } else root.append(chip('暂无任务'));
    wrap.append(root);

    let seq = 0;
    const list = document.createElement('ul'); list.className = 'pm-map';
    const nodeEl = (node) => {
      const li = document.createElement('li');
      li.setAttribute('style', '--i:' + seq++);
      const items = (byNode.get(node.data.id) || []).slice().sort((a, b) => rank(a.status) - rank(b.status));
      const current = items[0];
      const stateWord = node.data.blocker ? '卡住了' : current ? (statusLabels[current.status] || current.status) : '';
      const st = current ? tone(current.status) : 'blocked';
      const detail = document.createElement('details'); detail.className = 'pm-ag st-' + st + (items.length || node.data.blocker ? '' : ' pm-empty');
      const summary = document.createElement('summary');
      const row = document.createElement('span'); row.className = 'pm-node-row';
      const dot = document.createElement('span'); dot.className = 'pm-dot' + (st === 'working' ? ' pulse' : '') + (st === 'blocked' ? ' alert' : '');
      row.append(dot);
      const name = document.createElement('b');
      name.textContent = cleanName(node.data.sessionLabel) || cleanName(node.data.title) || node.data.id;
      name.title = node.data.title || '';
      row.append(name);
      if (stateWord) row.append(chip(stateWord, 'st-' + st));
      for (const t of items.slice(0, 2)) row.append(chip(t.id, 'mm-task'));
      if (items.length > 2) row.append(chip('+' + (items.length - 2)));
      summary.append(row);
      detail.append(summary);
      // 一眼能读懂的直接铺开：在忙什么 + 最新一句进展
      if (items.length) {
        const brief = document.createElement('p'); brief.className = 'pm-brief';
        const doing = items.find((t) => ['working', 'assigned', 'ready'].includes(t.status)) || items[0];
        brief.textContent = (doing.summary || doing.title || '').replace(/\s+/g, ' ').slice(0, 110);
        detail.append(brief);
      }
      if (node.data.blocker) { const p = document.createElement('p'); p.className = 'pm-brief alert'; p.textContent = '阻塞：' + node.data.blocker; detail.append(p); }
      if (items.length) {
        const facts = document.createElement('div'); facts.className = 'task-meta';
        for (const t of items) {
          factLine(facts, t.id + ' · ' + (t.title || '') + ' · ' + (statusLabels[t.status] || t.status));
          const a = t.assignment;
          if (a?.workerId || a?.sessionLabel) factLine(facts, '执行 · ' + (a.workerId || '未知') + (a.sessionLabel ? '（' + a.sessionLabel + '）' : ''), true);
          if (a?.worktree) factLine(facts, '工作树 · ' + a.worktree + (a.worktreeRegistered ? '（已登记）' : '（未核实）'), true);
          if (a?.branch) factLine(facts, '分支 · ' + a.branch, true);
          if (t.lease) factLine(facts, '租约 · ' + (t.lease.active ? '有效' : '已过期'), true);
          if (t.evidence) factLine(facts, '最近验证 · ' + (t.evidence.exit === 0 ? '通过' : '失败或未知') + (t.evidence.head ? ' · ' + t.evidence.head.slice(0, 8) : ''), true);
          if (t.summary) factLine(facts, '报告 · ' + t.summary.slice(0, 110), true);
        }
        detail.append(facts);
      }
      li.append(detail);
      if (node.children.length) {
        const ul = document.createElement('ul');
        for (const c of node.children) ul.append(nodeEl(c));
        li.append(ul);
      }
      return li;
    };
    for (const r of pruned) list.append(nodeEl(r));
    if (!list.children.length) {
      const li = document.createElement('li'); li.textContent = tickets.length ? '当前没有进行中的工作，都在收档里。' : '这个项目还没有可显示的任务。';
      list.append(li);
    }
    wrap.append(list);
    return wrap;
  }

  // 从值守条点进来：把目标卡展开、高亮并滚到可视区。
  // 卡片比滚动区高时优先保证「通过 / 有问题」操作在视野里，而不是只露出标题。
  let cardFocusWatch = null;
  function stopCardFocusWatch() {
    const watch = cardFocusWatch;
    if (!watch) return;
    cardFocusWatch = null;
    clearTimeout(watch.timer);
    window.removeEventListener('resize', watch.place);
    watch.scroll.removeEventListener('wheel', watch.stop);
    watch.scroll.removeEventListener('pointerdown', watch.stop);
  }

  function findCockpitCard(target) {
    if (!target) return null;
    return Array.from(projectResults.querySelectorAll('.cp-card'))
      .find((node) => node.dataset.id === target.id && node.dataset.source === target.source) || null;
  }

  function selectCockpitCard(card) {
    card.open = true;
    card.classList.add('selected');
    card.setAttribute('aria-current', 'true');
    const summary = card.querySelector('summary');
    if (summary) {
      summary.setAttribute('aria-current', 'true');
      summary.focus({ preventScroll: true });
    }
    const scroll = card.closest('.cp-scroll');
    if (!scroll) return;
    const place = () => {
      if (!card.isConnected) return;
      const view = scroll.getBoundingClientRect();
      const box = card.getBoundingClientRect();
      const lane = card.closest('.cp-lane');
      const laneBox = lane ? lane.getBoundingClientRect() : null;
      const ack = card.querySelector('.cp-ack');
      const ackBox = ack ? ack.getBoundingClientRect() : null;
      let top;
      if (laneBox && laneBox.height <= view.height - 12) {
        // 泳道能整条放下：从泳道标题开始滚，标题和卡片一起进入视野。
        top = scroll.scrollTop + laneBox.top - view.top - 6;
      } else if (box.height <= view.height - 12) {
        top = scroll.scrollTop + box.top - view.top - 6;
      } else if (ackBox) {
        // 卡片本身比滚动区高：优先把「通过 / 有问题」留在视野底部。
        top = scroll.scrollTop + ackBox.bottom - view.bottom + 6;
      } else {
        top = scroll.scrollTop + box.top - view.top - 6;
      }
      scroll.scrollTop = Math.max(0, top);
    };
    // 面板首次打开时还是 296×400 的隐藏窄窗，内容落地后主进程才拉到最终尺寸。
    // 重排会改变卡片在内容里的位置，光靠两帧测完可能把选中卡/操作顶出视野；
    // 所以在窗口尺寸变化时补定位。用户自己滚动或点按后立即停手，不抢滚动条。
    stopCardFocusWatch();
    const watch = { scroll, place, timer: 0 };
    watch.stop = () => { if (cardFocusWatch === watch) stopCardFocusWatch(); };
    cardFocusWatch = watch;
    window.addEventListener('resize', place);
    scroll.addEventListener('wheel', watch.stop, { passive: true });
    scroll.addEventListener('pointerdown', watch.stop, { passive: true });
    watch.timer = setTimeout(watch.stop, 2500);
    // 展开 details 后布局要等一帧；第二次量测兜住字体/换行造成的最后几像素。
    requestAnimationFrame(() => { place(); requestAnimationFrame(place); });
  }

  async function readCockpit() {
    if (projectRefresh.disabled) return;
    const root = projectRoot.value.trim();
    setText(projectSource, projectSourceText(root));
    if (!root) {
      setText(projectMessage, '输入包含 .team 的项目目录。');
      resetCockpitTree();
      projectResults.replaceChildren();
      projectSettled = true;
      markDirty();
      resize(!panelRevealed);
      return;
    }
    // 老环境（预加载没有 cockpit 桥）退回任务树，不把整个项目区卡死。
    if (!window.cockpit) {
      projectMode = 'tree';
      return readProjectView();
    }
    cockpitRoot = root;
    projectRoot.disabled = projectRefresh.disabled = true;
    setText(projectMessage, '正在读取驾驶舱…');
    // 读取期间保留上一帧：不再 replaceChildren —— 面板不闪白，滚动位置 / 展开态 / 焦点都不丢。
    markDirty();
    resize();
    try {
      const model = await window.cockpit.read(root);
      // 目录在读取途中被改过：直接返回。上一帧内容原样留着（不会留一个空白容器），
      // finally 会去读新目录。
      if (projectRoot.value.trim() !== root) return;
      try { localStorage.setItem(projectKey, root); } catch {}
      lastCockpit = model;
      projectDataRoot = root;
      renderCockpit();
      setText(projectMessage, ((model.project && model.project.name) || '项目') + ' · 驾驶舱');
      if (cockpitTarget?.root === root) {
        const target = cockpitTarget;
        cockpitTarget = null;
        if (target.reason) setText(projectMessage, projectMessage.textContent + ' · ' + target.reason);
        if (target.id) {
          const card = findCockpitCard(target);
          if (card) selectCockpitCard(card);
          else setText(projectMessage, projectMessage.textContent + ' · 该工单已不在当前列表');
        }
      }
    } catch (error) {
      projectLoadFailed = true;
      if (projectRoot.value.trim() === root) setText(projectMessage, error.message || '驾驶舱读取失败。');
    } finally {
      projectRoot.disabled = projectRefresh.disabled = false;
      projectSettled = true;
      // 读取途中目录被改过就别急着显示，等对新目录的那次读取落地。
      markDirty();
      resize(!panelRevealed && projectRoot.value.trim() === root);
      if (projectView.open && projectRoot.value.trim() !== root) void readProject();
    }
  }

  async function readProject(force) {
    projectLoadFailed = false;
    if (projectMode === 'cockpit') return readCockpit();
    return readProjectView(force);
  }

  async function readProjectView(force) {
    if (projectRefresh.disabled) return;
    const root = projectRoot.value.trim();
    setText(projectSource, projectSourceText(root));
    if (!root) {
      setText(projectMessage, '输入包含 .team 的项目目录。');
      resetCockpitTree();
      projectResults.replaceChildren();
      projectSettled = true;
      markDirty();
      resize(!panelRevealed);
      return;
    }
    projectRoot.disabled = projectRefresh.disabled = true;
    setText(projectMessage, '正在读取项目…');
    // 同驾驶舱：读取期间不清空，结果落地后一次性换掉整棵树。
    markDirty();
    resize();
    try {
      const project = await window.projectPanel.read(root, force ? { force: true } : undefined);
      if (projectRoot.value.trim() !== root) return;
      try { localStorage.setItem(projectKey, root); } catch {}
      lastProjectData = project;
      projectDataRoot = root;
      setText(projectMessage, project.name || '项目进度');
      // 工作树明细在「架构图」视图里看，这里只留一行指引
      if (project.worktrees?.length) setText(projectMessage, projectMessage.textContent + ` · 工作树 ${project.worktrees.length} 个（切「架构图」视图）`);
      else setText(projectMessage, projectMessage.textContent + ' · 未检测到 Git 工作树');
      resetCockpitTree();
      projectResults.replaceChildren();
      if (project.root && project.currentRoot && project.root !== project.currentRoot) {
        const control = document.createElement('p');
        control.className = 'project-path';
        control.textContent = '控制仓 · ' + project.root;
        projectResults.append(control);
      }
      if (project.compatibility === 'legacy') setText(projectMessage, projectMessage.textContent + ' · 旧版 PM 状态');
      const done = project.tickets.filter((ticket) => ticket.status === 'done');
      const ended = project.tickets.filter((ticket) => ticket.status === 'ended');
      const counts = document.createElement('p');
      counts.id = 'project-counts';
      counts.textContent = '共 ' + project.tickets.length + ' 项 · 已完成 ' + done.length + ' · 已结束 ' + ended.length;
      projectResults.append(counts);
      projectResults.append(projectModeTabs());
      if (projectMode === 'map') {
        projectResults.append(projectAgentMap(project));
        return;
      }
      projectTasks(project);
      const attention = project.attention.filter(({ kind }) => !kind.startsWith('engage-') && !kind.startsWith('ticket-'));
      if (attention.length) projectGroup('待处理 · ' + attention.length, attention.map(({ summary, id }) => ({ text: summary, id })));
      if (project.engagements.length) projectGroup('外包 · ' + project.engagements.length,
        project.engagements.map(({ id, title, host, state, returnedAt }) => {
          const label = state === 'delivered' ? '待验收' : returnedAt ? '已交回' : state === 'in_progress' ? '接包处理中' : '已派出';
          return { text: [id, title, host, label].filter(Boolean).join(' · '), id };
        }));
      if (!project.tickets.length && !attention.length && !project.engagements.length) setText(projectMessage, projectMessage.textContent + ' · 暂无任务');
    } catch (error) {
      projectLoadFailed = true;
      if (projectRoot.value.trim() === root) setText(projectMessage, error.message || '项目读取失败。');
    } finally {
      projectRoot.disabled = projectRefresh.disabled = false;
      projectSettled = true;
      // 任务树模式没有驾驶舱卡片可展开：目标已消费，别让它把 finally 变成重复读取。
      if (cockpitTarget && cockpitTarget.root === root) cockpitTarget = null;
      markDirty();
      resize(!panelRevealed && projectRoot.value.trim() === root);
      if (projectView.open && (projectRoot.value.trim() !== root || cockpitTarget)) void readProject();
    }
  }
  // Claude Code 项目/会话候选：按最近真人输入排序；只切到真有 .team 的项目，无 .team/过期/大会话明确降级提示。
  function pickAge(at) {
    const ms = Date.parse(at || '');
    if (!Number.isFinite(ms)) return '';
    const minutes = Math.max(0, Math.round((Date.now() - ms) / 60000));
    if (minutes < 1) return '刚刚';
    if (minutes < 60) return minutes + ' 分钟前';
    const hours = Math.round(minutes / 60);
    if (hours < 24) return hours + ' 小时前';
    return Math.round(hours / 24) + ' 天前';
  }

  function renderProjectPicks(data) {
    if (!projectPicks) return;
    const list = data && Array.isArray(data.candidates) ? data.candidates : [];
    projectPicks.replaceChildren();
    if (!list.length) { projectPicks.hidden = true; return; }
    projectPicks.hidden = false;
    const label = document.createElement('span');
    label.className = 'project-picks-label';
    label.textContent = 'Claude 会话';
    projectPicks.append(label);
    for (const pick of list) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'project-pick'
        + (projectRoot.value.trim() && pick.project && projectRoot.value.trim().toLowerCase() === pick.project.toLowerCase() ? ' on' : '')
        + (pick.hasTeam ? '' : ' no-team')
        + (pick.stale ? ' stale' : '');
      const title = pick.latestTitle || (pick.sessions && pick.sessions[0] && pick.sessions[0].title) || 'Claude Code 会话';
      const shortTitle = Array.from(title).length > 28 ? Array.from(title).slice(0, 27).join('') + '…' : title;
      button.textContent = [pick.projectName || baseName(pick.project), shortTitle, pickAge(pick.at)].filter(Boolean).join(' · ');
      const bits = [pick.project, title,
        pick.sessionCount + ' 个会话',
        pick.hasTeam ? 'PM 项目' : '没有 .team，不能读 PM 状态',
        pick.stale ? '超过 24 小时没有真人输入' : '',
        pick.degraded === 'large-transcript' ? '大会话已降级读取' : pick.degraded === 'tail-limited' ? '尾部窗口没有真人输入' : '']
        .filter(Boolean);
      button.title = bits.join('\n');
      button.setAttribute('aria-label', bits.join(' · '));
      button.addEventListener('click', () => {
        if (!pick.hasTeam) {
          setText(projectMessage, '「' + (pick.projectName || baseName(pick.project)) + '」没有 .team，无法读取 PM 状态。');
          return;
        }
        projectSelection++;
        cockpitTarget = null;
        projectMode = 'cockpit';
        projectRoot.value = pick.project;
        projectOrigin = '来自 Claude 会话' + (pick.sessionCount > 1 ? ' · ' + pick.sessionCount + ' 个会话' : '');
        void readProject();
      });
      projectPicks.append(button);
    }
    markDirty();
    resize();
  }

  async function loadProjectPicks() {
    if (!projectPicks || !window.projectPanel?.candidates) return;
    try {
      const data = await window.projectPanel.candidates();
      if (!projectView.open) return;
      renderProjectPicks(data);
    } catch {
      projectPicks.hidden = true;
    }
  }

  // T-060：项目视图跟随当前项目。自动识别/暂不可用等自动来源每 30 秒重读一次；
  // 用户手选目录或从 Claude 会话/值守条跳进来后停止自动刷新，避免覆盖手动选择。
  const autoProjectOrigin = () => projectOrigin.startsWith('自动识别')
    || projectOrigin.startsWith('正在识别当前项目')
    || projectOrigin.startsWith('当前工具工作区')
    || projectOrigin.startsWith('未识别到当前项目')
    || projectOrigin.startsWith('已锁定');

  async function readCurrentProject(options = {}) {
    const quiet = !!options.quiet;
    const selection = ++projectSelection;
    if (!quiet) setText(projectSource, '正在识别当前项目…');
    try {
      const current = await window.pet.invoke('project:workspace');
      if (selection !== projectSelection || !projectView.open) return;
      const nextRoot = typeof current?.project === 'string' ? current.project : '';
      const locked = current?.locked === true;
      const lockRoot = typeof current?.lockRoot === 'string' ? current.lockRoot : '';
      // 按钮状态先跟主进程同步：锁定失效被自动清空时，轮询也要把「解除锁定」还原。
      applyProjectLock(locked, lockRoot || nextRoot);
      // 自动轮询：识别不到 PM 项目就保持现状；同一个项目静默跳过，不闪、不重读。
      if (quiet && !nextRoot) return;
      if (quiet && nextRoot === projectRoot.value.trim() && projectDataRoot === nextRoot) return;
      if (nextRoot) {
        // 主进程只返回目录里真有 .team 的项目；否则不切换，保留上次有效目录。
        projectRoot.value = nextRoot;
        if (locked) {
          // 锁定优先：来源行明确写「已锁定」，30 秒自动刷新也不覆盖。
          projectOrigin = '已锁定当前项目';
          if (projectSource.textContent !== '已锁定：' + nextRoot) projectSource.textContent = '已锁定：' + nextRoot;
        } else {
          projectOrigin = '跟随最近输入' + (current.source ? ' · ' + current.source : '');
          setText(projectSource, projectOrigin + '\n' + nextRoot);
        }
      } else if (current?.skipped?.project) {
        projectOrigin = '当前工具工作区「' + baseName(current.skipped.project) + '」不是 PM 项目（没有 .team），保留上次目录';
      } else if (current?.stale?.project) {
        const mins = Math.max(0, Math.round((Date.now() - Number(current.stale.at || 0)) / 60000));
        const age = mins >= 1440 ? Math.round(mins / 1440) + ' 天' : mins >= 60 ? Math.round(mins / 60) + ' 小时' : Math.max(1, mins) + ' 分钟';
        projectOrigin = '当前工具工作区「' + baseName(current.stale.project) + '」已 ' + age + '没有新输入，保留上次目录';
      } else projectOrigin = '未识别到当前项目，保留原目录';
    } catch {
      if (selection !== projectSelection || !projectView.open) return;
      // 自动轮询失败不打扰当前视图，等下一轮；手动打开时给出原因。
      if (quiet) return;
      projectOrigin = '自动识别暂不可用，保留原目录';
    }
    if (selection === projectSelection && projectView.open) void readProject();
  }
  // 浏览器环境才有 window.setInterval；离屏/测试桩没有时直接跳过。
  // 面板不可见时整条定时器停掉（该窗不会被系统节流，hidden 也照跑就是白烧 CPU）；
  // 任何时刻只保留一个定时器：重新起之前先把旧的清掉。
  let projectPoll = null;
  const stopProjectPoll = () => {
    if (projectPoll === null) return;
    if (typeof window.clearInterval === 'function') window.clearInterval(projectPoll);
    projectPoll = null;
  };
  const startProjectPoll = () => {
    stopProjectPoll();
    if (typeof window.setInterval !== 'function') return;
    projectPoll = window.setInterval(() => {
      if (!projectView.open || document.hidden || !autoProjectOrigin()) return;
      void readCurrentProject({ quiet: true });
    }, 30000);
  };
  startProjectPoll();
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { stopProjectPoll(); return; }
    // 恢复可见：立刻补一次刷新，再把 30 秒定时器接上（startProjectPoll 内部先清旧的）。
    if (projectView.open && autoProjectOrigin()) void readCurrentProject({ quiet: true });
    startProjectPoll();
  });
  projectRoot.addEventListener('input', () => {
    projectSelection++;
    cockpitTarget = null;
    // 锁定后目录只读：手输不再能覆盖锁定根（见 applyProjectLock）。
    if (!projectRoot.readOnly) projectOrigin = '手选目录';
    setText(projectSource, projectOrigin + '\n' + projectRoot.value.trim());
  });
  if (projectLock) projectLock.addEventListener('click', async () => {
    const locked = projectLock.dataset.locked === '1';
    const root = projectRoot.value.trim();
    if (!locked && !root) {
      setText(projectSource, '先识别或输入项目目录，再锁定。');
      return;
    }
    projectLock.disabled = true;
    try {
      // 空 root = 解除锁定；主进程校验绝对路径 + .team 后才写配置。
      const result = await window.pet.invoke('project:lock', { root: locked ? '' : root });
      if (!result || !result.ok) {
        setText(projectSource, (result && result.error) || '锁定失败，请重试。');
        return;
      }
      projectSelection++;
      applyProjectLock(!!result.locked, result.project);
      if (result.locked) {
        projectRoot.value = result.project;
        projectOrigin = '已锁定当前项目';
        setText(projectSource, '已锁定：' + result.project);
        void readProject();
      } else {
        projectOrigin = '跟随最近输入';
        setText(projectSource, projectOrigin);
        void readCurrentProject();
      }
    } catch {
      setText(projectSource, '锁定失败，请重试。');
    } finally {
      projectLock.disabled = false;
    }
  });
  $('#project-form').addEventListener('submit', (event) => {
    event.preventDefault();
    projectSelection++;
    if (!projectRoot.readOnly) projectOrigin = '手选目录';
    void readProject(true);
  });
  projectView.addEventListener('toggle', () => {
    // 打开项目管理就拉开：折叠上方、面板向右扩宽；收起还原
    projectWide = projectView.open;
    applyWide();
    if (projectView.open) {
      projectSettled = false;
      void loadProjectPicks();
      if (cockpitTarget || (projectOrigin === '来自验收提醒' && projectRoot.value.trim())) void readProject();
      else void readCurrentProject();
    } else {
      projectSelection++;
      cockpitTarget = null;
      projectOpenSignature = '';
      projectLoadFailed = false;
    }
    markDirty();
    resize(!panelRevealed);
  });
  // —— 额度列表增量更新 ——
  // 30 秒轮询 + 每次刷新都会推数据；整表 innerHTML 重写会合上展开中的下拉、抹掉 hover/tooltip、
  // 丢文本选区、把 #info 滚动位置归零。改成按稳定 key 复用行节点，只补丁真正变化的字段：
  // 数据一字未改就完全不碰 DOM，行集合增删时才增删节点。
  // role / tabindex 让「点击领取」整行可聚焦（panel.html 里那条 .info .row.claim:focus-visible 规则随之生效）。
  const INFO_ATTRS = ['data-claim', 'data-detail', 'aria-expanded', 'title', 'role', 'tabindex'];
  const infoRow = (key, cls, k, v, attrs) => ({ key, cls, attrs: attrs || {}, k, v: v || null });
  const attrText = (attrs) => INFO_ATTRS
    .filter((name) => attrs && attrs[name] !== undefined)
    .map((name) => ' ' + name + '="' + esc(attrs[name]) + '"').join('');
  const infoRowHtml = (row) => '<div class="' + row.cls + '"' + attrText(row.attrs) + '><span class="k">' + row.k + '</span>'
    + (row.v ? '<span class="' + row.v.cls + '"' + attrText(row.v.attrs) + '>' + row.v.html + '</span>' : '') + '</div>';
  const infoSync = { html: null };
  // 离屏/测试桩只有 innerHTML，没有节点级 API：退回整表写入，真实 DOM 才走增量补丁。
  const canPatchRows = (el) => !!el && typeof el.insertBefore === 'function' && typeof el.removeChild === 'function'
    && typeof el.appendChild === 'function' && 'firstElementChild' in el;
  const writeAttrs = (el, attrs) => {
    for (const name of INFO_ATTRS) {
      const want = attrs && attrs[name] !== undefined ? String(attrs[name]) : null;
      const cur = typeof el.getAttribute === 'function' ? el.getAttribute(name) : null;
      if (want === cur) continue;
      if (want === null) { if (typeof el.removeAttribute === 'function') el.removeAttribute(name); }
      else el.setAttribute(name, want);
    }
  };
  const createInfoRow = (row) => {
    const node = document.createElement('div');
    node.className = row.cls; node.__cls = row.cls; node.__rowKey = row.key;
    writeAttrs(node, row.attrs);
    const k = document.createElement('span');
    k.className = 'k'; k.innerHTML = row.k; k.__html = row.k;
    node.appendChild(k); node.__k = k;
    if (row.v) {
      const v = document.createElement('span');
      v.className = row.v.cls; v.__cls = row.v.cls; v.innerHTML = row.v.html; v.__html = row.v.html;
      writeAttrs(v, row.v.attrs);
      node.appendChild(v); node.__v = v;
    }
    return node;
  };
  const patchInfoRow = (node, row) => {
    if (node.__cls !== row.cls) { node.className = row.cls; node.__cls = row.cls; }
    writeAttrs(node, row.attrs);
    if (node.__k.__html !== row.k) { node.__k.innerHTML = row.k; node.__k.__html = row.k; }
    if (!row.v) return;
    if (node.__v.__cls !== row.v.cls) { node.__v.className = row.v.cls; node.__v.__cls = row.v.cls; }
    writeAttrs(node.__v, row.v.attrs);
    if (node.__v.__html !== row.v.html) { node.__v.innerHTML = row.v.html; node.__v.__html = row.v.html; }
  };
  function syncInfo(container, rows) {
    const html = rows.map(infoRowHtml).join('');
    // 数据一字未改：零 DOM 写入。
    if (html === infoSync.html) return;
    infoSync.html = html;
    if (!canPatchRows(container)) { container.innerHTML = html; return; }
    const next = new Map(rows.map((row) => [row.key, row]));
    const live = new Map();
    for (const node of Array.from(container.children)) {
      const key = node.__rowKey;
      // 认不出的节点（外部塞进来的 / 重复 key / 已下线的行）直接摘掉。
      if (!key || !next.has(key) || live.has(key)) { container.removeChild(node); continue; }
      live.set(key, node);
    }
    let ref = container.firstElementChild;
    for (const row of rows) {
      let node = live.get(row.key);
      // 同一 key 的行结构变了（有/无 .v）：换新节点。
      if (node && !!node.__v !== !!row.v) {
        if (node === ref) ref = node.nextElementSibling;
        container.removeChild(node);
        node = null;
      }
      if (node) patchInfoRow(node, row); else node = createInfoRow(row);
      if (node === ref) ref = ref.nextElementSibling;
      else container.insertBefore(node, ref);
    }
  }
  // 「角色」下拉：只有可选项集合真的变了才重建，展开中的下拉框不会被合上；选中值单独同步。
  const charSync = { html: null };
  // 启动按钮的「放不放得下」测量按名字缓存：名字没变就不再读 scrollWidth / clientWidth。
  const launchSync = { name: null, short: false };
  // 数据推送的指纹：同一份 payload 再推一次就不重新量面板高度。
  let lastDataSig = null;
  const dataSignature = (d) => { try { return JSON.stringify(d); } catch { return String(Date.now()); } };
  // 用户刚拖过的控件：推送里的配置值还没追上来时先别覆盖（不跟正在拖的滑块抢）。
  const userTouched = new Map();
  const held = (key, next) => {
    const touched = userTouched.get(key);
    if (touched === undefined) return false;
    if (touched === next) { userTouched.delete(key); return false; }
    return true;
  };
  const expandedQuota = new Set();
  let latestPanelData = null;
  function disclosure(key) {
    return { 'data-detail': key, 'aria-expanded': String(expandedQuota.has(key)), role: 'button', tabindex: '0' };
  }
  function openQuotaDetail(key) {
    if (!latestPanelData) return;
    if (expandedQuota.has(key)) expandedQuota.delete(key);
    else expandedQuota.add(key);
    markDirty();
    render(latestPanelData);
  }
  function snapshotDetail(s) {
    return s?.stale ? ' <span class="k">' + esc(window.PetUsage.recordTime(s)) + '</span>' : '';
  }
  // 只折叠同一约束下的时间窗。各模型、各资源池和独立赠送额度保留自己的行。
  function windowScope(p, w) {
    if (p.type === 'antigravity') return w.pool || '';
    if (p.type === 'codex' && ['primary', 'secondary'].includes(w.key)) return 'codex';
    if (p.type === 'minimax' && ['5h', 'weekly'].includes(w.key)) return 'plan';
    if (p.type === 'zhipu' && w.windowMinutes) return /(?:积分|Token|MCP|额度)$/i.exec(w.label)?.[0] || '';
    return '';
  }
  function quotaWindowGroups(p, windows) {
    const groups = new Map();
    for (const [i, w] of windows.entries()) {
      const scope = windowScope(p, w) || 'window:' + i;
      if (!groups.has(scope)) groups.set(scope, []);
      groups.get(scope).push({ w, i });
    }
    for (const group of groups.values()) {
      group.sort((a, b) => {
        const used = window.PetUsage;
        if (used.windowUnavailable(a.w) && used.windowUnavailable(b.w)) {
          const until = (b.w.resetsAt || 0) - (a.w.resetsAt || 0);
          if (until) return until;
        }
        return (used.remainingPercent(a.w) ?? Infinity) - (used.remainingPercent(b.w) ?? Infinity)
          || (b.w.windowMinutes || 0) - (a.w.windowMinutes || 0);
      });
    }
    return groups;
  }
  function relayRows(sources, d, origin) {
    const usage = window.PetUsage;
    const first = sources[0];
    const name = usage.relayOrigin(first).replace(/^https?:\/\//, '') || first.name;
    const key = 'site:' + (origin || first.id);
    const accounts = new Map();
    for (const p of sources) {
      const id = usage.walletIdentity(p, d.snapshots[p.id]) || 'route:' + p.id;
      if (!accounts.has(id)) accounts.set(id, []);
      accounts.get(id).push(p);
    }
    const rows = [];
    function readRoute(p) {
      const s = d.snapshots[p.id];
      const error = s && !s.unconfigured && !s.ok && !s.stale && s.error ? usage.errorKind(s.error) : null;
      const metric = usage.relayMetric(s);
      const available = !!(s?.ok || s?.stale) && metric.kind !== 'unknown';
      return { p, s, metric, available, error: error?.kind === 'missing' ? null : error };
    }
    const readings = new Map(sources.map(p => [p.id, readRoute(p)]));
    const values = [...readings.values()];
    if (!values.some(r => r.available || r.error)) return rows;
    function walletRow(routes, rowKey, label, attrs = {}) {
      const ranked = routes.map(p => readings.get(p.id)).sort((a, b) => {
        const rank = r => r.available ? (r.s.stale ? 2 : 3) : r.error ? 1 : 0;
        return rank(b) - rank(a) || (b.s?.at || 0) - (a.s?.at || 0);
      });
      const { p, s, metric, available, error } = ranked[0];
      if (!available && !error) {
        rows.push(infoRow(rowKey, 'row q-detail', esc(label)));
        return;
      }
      const zero = available && metric.kind === 'balance' && metric.value === 0;
      const value = error ? error.label : zero ? '余额为零' : metric.label + ' ' + fmtMoney(metric.value, metric.currency);
      const state = error ? 'q-' + error.kind : s.stale ? 'q-stale' : metric.kind === 'balance' && metric.value <= 0 ? 'q-empty' : 'q-ok';
      const hint = error ? error.advice : s.stale ? usage.staleNote(s, p) : metric.hint;
      if (hint) attrs.title = hint;
      rows.push(infoRow(rowKey, 'row ' + state, esc(label),
        { cls: error ? 'v err' : 'v', html: esc(value) + snapshotDetail(s) }, attrs));
    }
    const routeLabel = (p) => {
      const tools = Object.entries(d.quotaRoutes || {}).filter(([, route]) => route?.id === p.id && route.mode === 'matched').map(([tool]) => tool);
      const name = tools.join('、') || p.name;
      return name && (tools.length || sources.filter(source => source.name === name).length === 1)
        ? name : '线路 ' + (sources.indexOf(p) + 1);
    };
    if (accounts.size === 1) {
      walletRow(sources, key, name, sources.length > 1 ? disclosure(key) : {});
      if (sources.length > 1 && expandedQuota.has(key)) {
        if (values.some(r => r.error || r.s?.stale)) {
          for (const p of sources) walletRow([p], key + ':' + p.id, routeLabel(p));
        } else rows.push(infoRow(key + ':routes', 'row q-detail', esc(sources.map(routeLabel).join('、'))));
      }
    } else {
      // Identical fresh readings can share a display value. Account identity and per-route records stay independent.
      const firstSnapshot = values[0].s;
      const sameAmount = /^[A-Z]{3}$/.test(firstSnapshot?.currency || '') && values.every(({ s }) => s?.ok && !s.stale && !s.error &&
        Number.isFinite(s.balance) && s.currency === firstSnapshot.currency && s.balance === firstSnapshot.balance);
      if (sameAmount) {
        walletRow([first], key, name, disclosure(key));
      } else {
        const issue = values.find(r => r.error);
        const empty = values.some(r => r.available && !r.s.stale && r.metric.kind === 'balance' && r.metric.value <= 0);
        rows.push(infoRow(key, 'row ' + (issue ? 'q-' + issue.error.kind : empty ? 'q-empty' : 'q-group'), esc(name),
          { cls: issue ? 'v err' : 'v', html: esc(issue?.error.label || (empty ? '含余额不足线路' : sources.length + ' 条线路')) }, disclosure(key)));
      }
      if (expandedQuota.has(key)) {
        for (const routes of accounts.values()) walletRow(routes, key + ':' + routes[0].id, routes.map(routeLabel).join('、'));
      }
    }
    return rows;
  }
  function render(d) {
    latestPanelData = d;
    const ap = d.config.appearance; const rows = [];
    const pal = d.colors || ['--color-primary', '--color-text', '--color-hint'].map(tokenColor);
    // 三个根变量是整文档样式失效：值没变就不写。
    setRootVar('--line', pal[0]); setRootVar('--text', pal[1]); setRootVar('--hint', pal[2]);
    // 快捷面板只留当前活动，已匹配的来源放进悬停说明。
    const bound = d.quotaRoute?.mode === 'matched' && (d.config.providers || []).find(p => p.enabled && p.id === d.quotaRoute.id);
    const why = String(d.why || '').replace(/^最近用过 /, '最近使用 ').replace(/^前台是 /, '当前窗口 ');
    setText($('#why'), why);
    $('#why').title = bound ? '额度来源 ' + (bound.name || bound.id) : '';
    const families = d.providerFamilies || {};
    const badgeFor = (p) => srcBadge(familyKind(d.providerFamilyById && p.id in d.providerFamilyById
      ? d.providerFamilyById[p.id] : families[p.type]));
    const nowSec = Date.now() / 1000;
    // 送额度待领取 / 额度卡住的出路提示：点一下标记已读，停止重复提醒
    // 卡住提示与常规额度行指向同一个源时不再单起一行（同一个源两行、口径还会打架）；
    // 出路建议改挂在常规行的悬停提示上，信息不丢。
    // 合并进常规行的这行自己就是「标记已读」入口（data-claim），不然出路提示一合并就没人能停提醒了。
    const stuckClaim = new Map();
    for (const c of d.giftClaims || []) {
      const stuck = c.kind === 'stuck';
      const wins = stuck ? quotaWindowRows(d, c.providerId) : [];
      const win = wins.find((x) => (x.key || x.group || '') === (c.windowKey || ''));
      // 出路文案在才合并进常规额度行；升级前的旧登记没有文案，提示行留着，别把出路吞掉。
      if (win && c.advice) {
        // 同一个组窗口可能有多行（gemini 官方模型窗口）：已读入口只挂该组 usedPercent 最高的那一行，
        // 其余同组行只留出路文案，免得点了没用完的行也停掉提醒、还多一个 Tab 停靠点。
        let idx = -1;
        for (let i = 0; i < wins.length; i++) {
          if ((wins[i].key || wins[i].group || '') !== (c.windowKey || '')) continue;
          if (idx < 0 || (Number(wins[i].usedPercent) || 0) > (Number(wins[idx].usedPercent) || 0)) idx = i;
        }
        stuckClaim.set(c.providerId + '|' + (win.key || win.group || ''), { claim: c, idx });
        continue;
      }
      const val = stuck
        ? (c.resetsAt > nowSec ? fmtLeft(c.resetsAt - nowSec) + '后' + (c.resetsAtLabel || (win && win.resetsAtLabel) || '重置') : '点击知道了')
        : (Number.isFinite(c.remaining) ? '剩 ' + c.remaining.toLocaleString() + ' · ' : '') + (c.resetsAt > nowSec ? fmtLeft(c.resetsAt - nowSec) + '后过期' : '点击领取');
      rows.push(infoRow('claim:' + c.key, 'row claim ' + (stuck ? 'claim-stuck' : 'claim-gift'),
        (stuck ? '💡' : '🎁') + ' ' + esc(c.providerName) + ' ' + (stuck ? esc(c.label) + '用完了' : '待领取'),
        { cls: 'v', html: val },
        { 'data-claim': c.key, title: '点一下标记已读，停止提醒', role: 'button', tabindex: '0' }));
    }
    const visible = (d.config.providers || []).filter(p => d.quotaProviderIds ? d.quotaProviderIds.includes(p.id) : p.enabled);
    const sites = new Map();
    for (const p of visible) {
      if (!window.PetUsage.isRelay(p, d.snapshots[p.id])) continue;
      const site = window.PetUsage.relayOrigin(p) || p.id;
      if (!sites.has(site)) sites.set(site, []);
      sites.get(site).push(p);
    }
    for (const p of visible) {
      if (window.PetUsage.isRelay(p, d.snapshots[p.id])) {
        const site = window.PetUsage.relayOrigin(p) || p.id;
        const sources = sites.get(site);
        if (sources) rows.push(...relayRows(sources, d, site));
        sites.delete(site);
        continue;
      }
      if (['kimi', 'antigravity'].includes(p.type) && !window.PetUsage.quotaWindows(p, d.snapshots[p.id]).length) continue;
      const s = d.snapshots[p.id]; const led = d.ledgers[p.id];
      const badge = badgeFor(p);
      const rowKey = 'p:' + p.id;
      if (!s || (p.type === 'gemini' && s.source === 'api-key')) continue;
      if (!s.ok && !s.stale) {
        const error = window.PetUsage.errorKind(s.error);
        if (!s.error || error.kind === 'missing') continue;
        if (!s.unconfigured) rows.push(infoRow(rowKey, 'row q-' + error.kind, badge + esc(p.name),
          { cls: 'v err', html: esc(error.label) }, { title: error.advice }));
        continue;
      }
      if (Number.isFinite(s.balance)) {
        const state = s.stale ? 'q-stale' : s.balance <= 0 ? 'q-empty' : 'q-ok';
        const value = s.balance === 0 ? '余额为零' : fmtMoney(s.balance, s.currency);
        rows.push(infoRow(rowKey, 'row ' + state, badge + esc(p.name), { cls: 'v', html: esc(value) + snapshotDetail(s)
          + (led?.todayUsage ? ' <span class="k">今日消耗 ' + esc(fmtMoney(led.todayUsage, s.currency)) + '</span>' : '') },
          s.stale ? { title: window.PetUsage.staleNote(s, p) } : {}));
        continue;
      }
      const windows = quotaWindowRows(d, p.id);
      const geminiOfficial = p.type === 'gemini' && !s.relay;
      const packs = p.type === 'qoder' ? (s.extra?.dedicated || []).filter(q => q?.available && Number.isFinite(q.remaining)) : [];
      if (p.type === 'qoder' && s.extra?.addOn?.available && Number.isFinite(s.extra.addOn.remaining)) {
        packs.unshift({ ...s.extra.addOn, name: '加量包' });
      }
      for (const [scope, group] of quotaWindowGroups(p, windows)) {
        const detailKey = rowKey + ':' + scope;
        const canExpand = group.length > 1 || packs.length > 0;
        const open = expandedQuota.has(detailKey);
        for (const [position, item] of group.entries()) {
          const { w, i } = item;
          if (position && !open) continue;
          const left = window.PetUsage.remainingPercent(w);
          if (left === null) continue;
          const exhausted = window.PetUsage.windowUnavailable(w);
          const hot = !exhausted && 100 - left >= (Number(p.warnPercent) || 90);
          const state = s.stale ? 'q-stale' : exhausted ? 'q-empty' : hot ? 'q-hot' : 'q-ok';
          const pct = (geminiOfficial || p.type === 'antigravity') ? '剩 ' + Math.round(left) + '%' : '已用 ' + Math.round(100 - left) + '%';
          const observed = exhausted ? (left === 0 ? '已用尽' : '不可用') : pct;
          const value = p.type === 'antigravity' && s.stale ? '上次' + observed : observed;
          const recovery = w.resetsAt > nowSec ? fmtLeft(w.resetsAt - nowSec) + '后' + (w.resetsAtLabel || '重置') : '';
          const entry = stuckClaim.get(p.id + '|' + (w.key || w.group || ''));
          const claim = entry?.idx === i ? entry.claim : null;
          const tip = [pct, Number.isFinite(w.remaining) ? '剩余 ' + w.remaining.toLocaleString() : '',
            entry?.claim.advice, s.stale ? window.PetUsage.staleNote(s, p) : ''].filter(Boolean).join(' · ');
          const attrs = !position && canExpand ? disclosure(detailKey) : {};
          if (tip) attrs.title = tip;
          let action = '';
          if (claim) {
            const actionText = '点一下标记已读，停止提醒';
            if (attrs['data-detail']) {
              if (open) action = '<button type="button" data-claim="' + esc(claim.key) + '">标记已读</button>';
            } else {
              Object.assign(attrs, { 'data-claim': claim.key, role: 'button', tabindex: '0', title: tip + ' · ' + actionText });
            }
          }
          const detail = [!s.stale && Number.isFinite(w.remaining) && !exhausted ? '剩 ' + w.remaining.toLocaleString() : '',
            s.stale ? window.PetUsage.recordTime(s) : recovery].filter(Boolean).join(' · ');
          const windowKey = canExpand && !position ? detailKey + ':summary' : rowKey + ':w' + i;
          rows.push(infoRow(windowKey, 'row ' + state, (position ? '' : badge + esc(p.name) + ' ') + esc(w.label),
            { cls: 'v' + (exhausted ? ' exhausted' : hot ? ' hot' : ''), html: esc(value) + (detail ? ' <span class="k">' + esc(detail) + '</span>' : '') }, attrs));
          if (action) rows.push(infoRow(rowKey + ':ack:' + i, 'row q-detail', action));
        }
        if (open) packs.forEach((q, i) => rows.push(infoRow(rowKey + ':pack:' + i, 'row q-detail',
          esc(q.name || '专属包'), { cls: 'v', html: '剩 ' + q.remaining.toLocaleString() })));
      }
    }
    syncInfo($('#info'), rows.length ? rows : [infoRow('empty', 'row', visible.length ? '暂无额度数据' : '还没有启用的数据源', null)]);
    // 「角色」下拉与托盘「🎭 角色」子菜单同口径：按主进程推送的 availableCharacters（menuCharacters 过滤）渲染，
    // auto 永远在列；选中的角色被隐藏时下拉安全回落到「自动」（配置回退由主进程统一完成）。
    const availChars = d.availableCharacters || d.characters || [];
    const sel = $('[data-cfg=character]');
    const charOptions = '<option value="auto">自动（跟随工具）</option>' + availChars.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
    // 可选项集合没变就不重建（展开中的下拉框不被合上）；选中值单独同步，值也没变就完全不碰。
    if (charOptions !== charSync.html) { sel.innerHTML = charOptions; charSync.html = charOptions; }
    const wantChar = (!ap.character || ap.character === 'auto' || availChars.some((c) => c.id === ap.character)) ? (ap.character || 'auto') : 'auto';
    if (sel.value !== wantChar) sel.value = wantChar;
    // 用户正在拖的控件不覆盖：推送里的配置值还没追上用户刚拖到的位置时，.value 与旁边读数一起跳过；
    // 配置值追上来（相等）就放行并清掉标记。
    const scaleNext = String(ap.scale);
    if (!held('scale', scaleNext)) {
      const scaleEl = $('[data-cfg=scale]');
      if (scaleEl.value !== scaleNext) scaleEl.value = scaleNext;
      setText($('#scale-val'), Math.round(ap.scale * 100) + '%');
    }
    const volumeNext = String(ap.volume);
    if (!held('volume', volumeNext)) {
      const volumeEl = $('[data-cfg=volume]');
      if (volumeEl.value !== volumeNext) volumeEl.value = volumeNext;
    }
    const soundNext = String(ap.sound);
    const soundEl = $('[data-cfg=sound]');
    if (soundEl.value !== soundNext) soundEl.value = soundNext;
    const peakNext = String(ap.peakMode);
    const peakEl = $('[data-cfg=peakMode]');
    if (peakEl.value !== peakNext) peakEl.value = peakNext;
    for (const k of ['bubbleOn', 'quipsOn', 'snapWindows', 'alwaysOnTop']) {
      const box = $(`[data-cfg=${k}]`);
      const want = !!ap[k];
      if (box.checked !== want) box.checked = want;
    }
    // 启动按钮独占一行，正常长度都能完整显示；名字特别长时先省掉「打开」，再不行才省略号 + 悬停看全称
    const handoffEnabled = d.capabilities?.handoff ?? !d.quotaOnly;
    const pmEnabled = d.capabilities?.pm ?? !d.quotaOnly;
    const transferBtn = $('#transfer-btn');
    if (transferBtn.hidden !== !handoffEnabled) transferBtn.hidden = !handoffEnabled;
    const viewHidden = !pmEnabled || !window.projectPanel;
    if (projectView.hidden !== viewHidden) projectView.hidden = viewHidden;
    if (projectView.hidden && projectView.open) projectView.open = false;
    if (cockpitTarget && !projectView.hidden && !projectView.open) projectView.open = true;
    const lb = $('#launch-btn');
    if (lb) {
      if (lb.hidden !== !handoffEnabled) lb.hidden = !handoffEnabled;
      const display = handoffEnabled ? '' : 'none';
      if (lb.style.display !== display) lb.style.display = display;
      const name = d.launchLabel || '工具';
      // 先算后写：名字没变就既不写也不量（读 scrollWidth 是强制同步布局）；
      // 名字变了才量一次放不放得下，之后只写最终文案。
      if (launchSync.name !== name) {
        launchSync.name = name;
        lb.textContent = '打开 ' + name;
        launchSync.short = lb.scrollWidth > lb.clientWidth;
      }
      setText(lb, launchSync.short ? name : '打开 ' + name);
      const title = '打开 ' + name + '（双击角色也可以）';
      if (lb.title !== title) lb.title = title;
    }
    // 内容高度上报，主进程据此调整窗口高度；首次真正显示也等这里的数据落地。
    panelDataReady = true;
    // 数据一字未改就不量高度（见 sizeDirty）；真的变了才让 resize 量一次。
    const sig = dataSignature(d);
    if (sig !== lastDataSig) { lastDataSig = sig; markDirty(); }
    resize(!panelRevealed);
  }
  // 退出是危险操作（app.quit() 不可逆）：先在原地换成「确认退出 / 取消」，第二次点击才真正退出。
  // 不用定时器：点别处、按 Esc 都会收回武装状态。
  const quitBtn = $('#quit-btn');
  const quitCancel = $('#quit-cancel');
  let quitArmed = false;
  function setQuitArmed(on) {
    quitArmed = !!on;
    if (quitBtn) {
      setText(quitBtn, quitArmed ? '确认退出' : '退出');
      if (quitBtn.classList) quitBtn.classList.toggle('quit-armed', quitArmed);
      quitBtn.setAttribute('aria-label', quitArmed ? '确认退出 Spectretta' : '退出 Spectretta');
    }
    if (quitCancel) quitCancel.hidden = !quitArmed;
  }
  function requestQuit() {
    if (!quitArmed) { setQuitArmed(true); return; }
    setQuitArmed(false);
    window.pet.send('quit');
  }
  setQuitArmed(false);
  document.addEventListener('change', (e) => { const k = e.target.dataset.cfg; if (!k) return; let v = e.target.type === 'checkbox' ? e.target.checked : e.target.value; if (k === 'scale' || k === 'volume') v = Number(v); window.pet.send('appearance:set', { [k]: v }); });
  document.addEventListener('input', (e) => {
    const k = e.target.dataset.cfg;
    if (!k) return;
    // 记下用户刚拖到的位置：配置值还没推回来之前，render() 不许把控件拽回去。
    userTouched.set(k, String(e.target.value));
    if (k === 'scale') setText($('#scale-val'), Math.round(e.target.value * 100) + '%');
  });
  document.addEventListener('focusout', (e) => { const k = e.target && e.target.dataset && e.target.dataset.cfg; if (k) userTouched.delete(k); });
  document.addEventListener('click', (e) => { const a = e.target.closest('[data-act]'); if (!a) return; const act = a.dataset.act; if (act === 'launch') { window.pet.send('launch'); window.pet.send('panel:close'); } else if (act === 'transfer') window.pet.send('transfer:open'); else if (act === 'refresh') window.pet.send('refresh'); else if (act === 'settings') { window.pet.send('open-settings', 'providers'); window.pet.send('panel:close'); } else if (act === 'quit') requestQuit(); else if (act === 'quit-cancel') setQuitArmed(false); });
  // 点别处就收回「确认退出」：不靠定时器，面板失焦关闭时也不会留下一个武装状态。
  document.addEventListener('click', (e) => {
    if (!quitArmed) return;
    const a = e.target.closest ? e.target.closest('[data-act]') : null;
    if (a && (a.dataset.act === 'quit' || a.dataset.act === 'quit-cancel')) return;
    setQuitArmed(false);
  });
  document.addEventListener('click', (e) => {
    const claim = e.target.closest('[data-claim]');
    if (claim) { window.pet.send('gift:claim', claim.dataset.claim); return; }
    const toggle = e.target.closest('[data-detail]');
    if (toggle) openQuotaDetail(toggle.dataset.detail);
  });
  // 「点击领取」整行是 role=button：键盘 Enter / Space 与点击等价。
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
    const c = e.target?.closest?.('[data-claim]');
    const toggle = e.target?.closest?.('[data-detail]');
    if (c?.getAttribute('role') === 'button') {
      e.preventDefault();
      window.pet.send('gift:claim', c.dataset.claim);
    } else if (toggle) {
      e.preventDefault();
      openQuotaDetail(toggle.dataset.detail);
    }
  });
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') { setQuitArmed(false); window.pet.send('panel:close'); } });
  window.pet.on('data', render);
  // 托盘「N 项等你确认」/ 角色气泡点进来：直接展开项目进度（默认驾驶舱首屏）。
  window.pet.on('project:open', (target) => {
    const externalTarget = !!(target && target.kind === 'external' && target.root);
    const acceptanceTarget = target?.kind === 'acceptance' && !!target.root;
    const hasTarget = externalTarget || acceptanceTarget || !!(target && target.root && target.id && target.source);
    const signature = hasTarget
      ? [target.root, target.id, target.source, target.lane, target.kind, target.reason].join('|') : 'menu';
    // 同名工单可能同时挂在两个项目上：只有当前驾驶舱读的就是这个根目录，
    // 才允许复用卡片；换过目录后必须重新读取，不能选中另一个项目的同名卡片。
    const sameRoot = !hasTarget || cockpitRoot === target.root;
    const same = projectView.open && signature === projectOpenSignature && !projectLoadFailed && sameRoot;
    // 同一个入口连点：面板已经在驾驶舱且上次读取成功时只重新选中，不重新清空结果/重播尺寸补间。
    // 但停在其他视图时仍要回到驾驶舱，否则点了确认卡却看不到「通过 / 有问题」。
    if (same) {
      if (!hasTarget) return;
      if (externalTarget || (acceptanceTarget && !target.id && projectMode === 'cockpit')) return;
      if (projectMode === 'cockpit') {
        const card = findCockpitCard(target);
        if (card) { selectCockpitCard(card); return; }
      }
    }
    projectOpenSignature = signature;
    if (hasTarget) {
      projectSelection++;
      cockpitTarget = externalTarget ? null : target;
      projectMode = 'cockpit';
      projectRoot.value = target.root;
      projectOrigin = externalTarget ? '来自 Claude 会话' : acceptanceTarget ? '来自验收提醒' : '来自角色值守条';
    }
    if (projectView.hidden) return;
    if (!projectView.open) projectView.open = true;
    else void readProject();
    void loadProjectPicks();
  });
  // 菜单路径的首次打开：query 里带着「打开项目」的意图，页面在数据落地前保持隐藏；
  // 这里先展开项目区，让首次 size 上报就是 560 宽。
  if (initialProject) {
    if (initialRoot) projectRoot.value = initialRoot;
    if (initialRoot && (initialKind === 'acceptance' || (initialId && initialSource))) {
      cockpitTarget = { root: initialRoot, id: initialId, source: initialSource, lane: initialLane, reason: initialReason };
    }
    projectOrigin = initialKind === 'acceptance' ? '来自验收提醒' : cockpitTarget ? '来自角色值守条' : '来自项目菜单';
    projectSettled = false;
    projectView.open = true;
    void loadProjectPicks();
  }
  window.pet.send('panel:ready');
})();
