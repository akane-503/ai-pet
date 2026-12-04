'use strict';
(function () {
  // ───────────── T-076：提交图谱泳道布局（纯函数，不依赖 DOM） ─────────────
  // 几何常量放在函数外，渲染层与单测共用同一套数字。
  const LANE_W = 22, ROW_H = 26, PAD_X = 18, PAD_Y = 16, NODE_R = 5, LABEL_GAP = 18, LABEL_W = 330;
  const SVG_NS = 'http://www.w3.org/2000/svg';

  // buildGraph(commits) → { nodes, edges, lanes, slots, rows, labelX, width, height }
  // 提交先做稳定拓扑排序（git log 默认按日期排，日期可能乱序），保证子提交永远在父提交之上；
  // 再按「泳道等待哪个提交」分配泳道，merge 的第二个父提交另开泳道。
  // 跨泳道的连线走独立的竖直通道（channel），通道在经过的每一行都必须是空的，
  // 因此连线不会穿过任何无关节点。
  function buildGraph(commits) {
    const input = (Array.isArray(commits) ? commits : []).filter((c) => c && typeof c.hash === 'string' && c.hash);
    const byHash = new Map();
    for (const c of input) if (!byHash.has(c.hash)) byHash.set(c.hash, c);
    const unique = [...byHash.values()];
    const known = new Set(unique.map((c) => c.hash));
    const parentsOf = (c) => (Array.isArray(c.parents) ? c.parents : []).filter((p) => known.has(p) && p !== c.hash);

    // 稳定拓扑排序：无「已知子提交」的先出，父提交在其子提交全部出完后出。
    const pending = new Map(unique.map((c) => [c.hash, 0]));
    for (const c of unique) for (const p of parentsOf(c)) pending.set(p, pending.get(p) + 1);
    const queue = unique.filter((c) => pending.get(c.hash) === 0).map((c) => c.hash);
    const emitted = new Set();
    const order = [];
    for (let head = 0; head < queue.length; head++) {
      const hash = queue[head];
      if (emitted.has(hash)) continue;
      emitted.add(hash);
      order.push(hash);
      for (const p of parentsOf(byHash.get(hash))) {
        pending.set(p, pending.get(p) - 1);
        if (pending.get(p) === 0) queue.push(p);
      }
    }
    // 环保护：理论上不该发生，剩下按输入顺序补齐。
    for (const c of unique) if (!emitted.has(c.hash)) { emitted.add(c.hash); order.push(c.hash); }
    const sorted = order.map((hash) => byHash.get(hash));

    const lanes = [];            // lanes[i] = 该泳道正在等待的提交哈希，或 null
    const reservedFrom = [];     // 该泳道最近一次被占用的起始行
    const nodes = [];
    const nodeByHash = new Map();
    const rawEdges = [];
    const laneOf = (hash) => { for (let i = 0; i < lanes.length; i++) if (lanes[i] === hash) return i; return -1; };
    const freeLane = () => { for (let i = 0; i < lanes.length; i++) if (lanes[i] === null) return i; lanes.push(null); return lanes.length - 1; };

    sorted.forEach((commit, row) => {
      const waiting = [];
      for (let i = 0; i < lanes.length; i++) if (lanes[i] === commit.hash) waiting.push(i);
      let lane;
      if (waiting.length) {
        lane = waiting[0];
        for (const extra of waiting.slice(1)) { lanes[extra] = null; reservedFrom[extra] = -1; }
      } else {
        lane = freeLane();
      }
      const parents = parentsOf(commit);
      const node = {
        hash: commit.hash,
        short: commit.short || commit.hash.slice(0, 7),
        subject: commit.subject || '',
        date: commit.date || '',
        refs: Array.isArray(commit.refs) ? commit.refs.slice() : [],
        taskIds: Array.isArray(commit.taskIds) ? commit.taskIds.slice() : [],
        head: !!commit.head,
        merge: (Array.isArray(commit.parents) ? commit.parents.length : 0) > 1,
        lane, row, x: 0, y: 0,
      };
      nodes.push(node);
      nodeByHash.set(node.hash, node);
      lanes[lane] = parents.length ? parents[0] : null;
      reservedFrom[lane] = parents.length ? row : -1;
      for (const parent of parents.slice(1)) {
        if (laneOf(parent) >= 0) continue;
        const extra = freeLane();
        lanes[extra] = parent;
        reservedFrom[extra] = row;
      }
      parents.forEach((parent, index) => rawEdges.push({ from: commit.hash, to: parent, merge: index > 0 }));
    });

    for (const node of nodes) {
      node.x = PAD_X + node.lane * LANE_W;
      node.y = PAD_Y + node.row * ROW_H + ROW_H / 2;
    }

    // busy[row] = 该行已被占用的 x 槽位（节点本身 + 泳道竖线 + 已分配的通道）。
    const busy = new Map();
    const mark = (row, slot) => { if (!busy.has(row)) busy.set(row, new Set()); busy.get(row).add(slot); };
    const isFree = (rows, slot) => rows.every((row) => !busy.get(row)?.has(slot));
    for (const node of nodes) mark(node.row, node.lane);
    // 同泳道竖线：泳道被占用期间经过的行都算忙，通道就不会与之重叠。
    for (const edge of rawEdges) {
      const a = nodeByHash.get(edge.from), b = nodeByHash.get(edge.to);
      if (a.lane !== b.lane) continue;
      for (let row = a.row + 1; row < b.row; row++) mark(row, a.lane);
    }

    let slotCount = lanes.length;
    const edges = [];
    const seen = new Set();
    for (const edge of rawEdges) {
      const a = nodeByHash.get(edge.from), b = nodeByHash.get(edge.to);
      const key = a.hash + '>' + b.hash;
      if (seen.has(key)) continue;
      seen.add(key);
      const record = { from: a.hash, to: b.hash, kind: edge.merge ? 'merge' : 'parent', fromLane: a.lane, toLane: b.lane, channel: -1, d: '' };
      if (a.lane === b.lane) {
        record.d = `M ${a.x} ${a.y} V ${b.y}`;
      } else {
        const y1 = a.y + ROW_H / 2;   // 源行下边界
        const y2 = b.y - ROW_H / 2;   // 目标行上边界
        const between = [];
        for (let row = a.row + 1; row < b.row; row++) between.push(row);
        if (!between.length) {
          record.d = `M ${a.x} ${a.y} V ${y1} H ${b.x} V ${b.y}`;
        } else {
          let slot = 0;
          while (slot < lanes.length + 64 && !isFree(between, slot)) slot++;
          record.channel = slot;
          for (const row of between) mark(row, slot);
          if (slot + 1 > slotCount) slotCount = slot + 1;
          const cx = PAD_X + slot * LANE_W;
          record.d = `M ${a.x} ${a.y} V ${y1} H ${cx} V ${y2} H ${b.x} V ${b.y}`;
        }
      }
      edges.push(record);
    }

    const labelX = PAD_X + slotCount * LANE_W + LABEL_GAP;
    return {
      nodes, edges,
      lanes: lanes.length,
      slots: slotCount,
      rows: nodes.length,
      labelX,
      width: labelX + LABEL_W + PAD_X,
      height: PAD_Y * 2 + nodes.length * ROW_H,
    };
  }

  // node 里直接 require 本文件时只导出纯函数，不碰 DOM。
  if (typeof document === 'undefined') {
    if (typeof module === 'object' && module && module.exports) module.exports = { buildGraph };
    return;
  }

  const $ = (s) => document.querySelector(s);
  const agentsKey = 'aipet.projectRoot';
  const agentStatusLabels = { open: '待办', assigned: '已分派', working: '进行中', ready: '待验收',
    blocked: '阻塞', waiting: '等待处理', failed: '失败', done: '已完成', ended: '已结束' };
  const agentRoleLabels = { L1_pm: '决策', L2_workstream: '工作线', L3_executor: '执行' };
  const ticketTone = (status) => ['done', 'ended'].includes(status) ? 'done'
    : ['blocked', 'failed'].includes(status) ? 'blocked' : status === 'ready' ? 'ready' : 'working';
  let lastLayout = null;

  // ───────────── T-087：局部重排 ─────────────
  // null = 下一次 measure() 全量重测；非 null = 只重测被标记的节点。
  // 展开/收起一张卡片只改这一张卡片的高度，所以只重测它，其余节点沿用上次实测值。
  let dirtyNodes = null;
  function markDirtyNode(node) { if (!dirtyNodes) dirtyNodes = new Set(); dirtyNodes.add(node); }

  function mmChip(text, cls) { const s = document.createElement('span'); s.className = 'mm-chip' + (cls ? ' ' + cls : ''); s.textContent = text; return s; }
  function mmLine(parent, text, sub) { const p = document.createElement('p'); if (sub) p.className = 'mm-sub'; p.textContent = text; parent.append(p); }

  // 节点聚合状态：阻塞 > 进行 > 待验收 > 完成 > 空闲，决定侧条颜色和连线路径样式
  function nodeStateOf(tickets, data) {
    if (data.blocker) return 'blocked';
    const sts = tickets.map((t) => t.status);
    if (sts.some((s) => ['blocked', 'failed'].includes(s))) return 'blocked';
    if (sts.some((s) => ['working', 'assigned', 'waiting'].includes(s))) return 'working';
    if (sts.some((s) => s === 'ready')) return 'ready';
    if (sts.length && sts.every((s) => ['done', 'ended'].includes(s))) return 'done';
    if (data.state === 'ready') return 'ready';
    return 'idle';
  }
  const ROLE_AVATAR = { L1_pm: '👑', L2_workstream: '🧭', L3_executor: '⚡' };
  const ROLE_TITLE = { L1_pm: '决策：拍板与验收', L2_workstream: '工作线：拆解与跟进', L3_executor: '执行：干活的人' };

  // 根节点进度环：一圈看完成度，比横条更像「仪表」
  function rootRing(stats) {
    const size = 38, r = 15, c = 2 * Math.PI * r;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'mm-ring'); svg.setAttribute('width', size); svg.setAttribute('height', size);
    svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
    const bg = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    bg.setAttribute('cx', size / 2); bg.setAttribute('cy', size / 2); bg.setAttribute('r', r);
    bg.setAttribute('fill', 'none'); bg.setAttribute('class', 'mm-ring-track'); bg.setAttribute('stroke-width', 4);
    const fg = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    fg.setAttribute('cx', size / 2); fg.setAttribute('cy', size / 2); fg.setAttribute('r', r);
    fg.setAttribute('fill', 'none'); fg.setAttribute('class', 'mm-ring-fill'); fg.setAttribute('stroke-width', 4);
    fg.setAttribute('stroke-linecap', 'round');
    fg.setAttribute('stroke-dasharray', `${Math.round(c * (stats.total ? stats.done / stats.total : 0))} ${Math.round(c)}`);
    fg.setAttribute('transform', `rotate(-90 ${size / 2} ${size / 2})`);
    const label = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    label.setAttribute('x', size / 2); label.setAttribute('y', size / 2 + 3.5); label.setAttribute('text-anchor', 'middle');
    label.textContent = stats.total ? `${stats.done}/${stats.total}` : '—';
    svg.append(bg, fg, label);
    return svg;
  }

  function agentsNodeEl(node, tickets, relayout) {
    const state = nodeStateOf(tickets, node.data);
    const card = document.createElement('div');
    card.className = 'mm-node' + (node.depth === 0 ? ' root' : '') + ' s-' + state;
    const head = document.createElement('div'); head.className = 'mm-head';
    const avatar = document.createElement('span'); avatar.className = 'mm-avatar';
    avatar.textContent = node.data.id === '__stray__' ? '📦' : (ROLE_AVATAR[node.data.role] || '🧩');
    avatar.title = ROLE_TITLE[node.data.role] || '未标注角色';
    head.append(avatar);
    if (node.stats) head.append(rootRing(node.stats));
    const title = document.createElement('p'); title.className = 'mm-title';
    title.textContent = node.data.sessionLabel || node.data.title || node.data.id;
    title.title = node.data.title || '';
    head.append(title);
    card.append(head);
    const chips = document.createElement('div'); chips.className = 'mm-chips';
    if (node.data.role) chips.append(mmChip(agentRoleLabels[node.data.role] || node.data.role, 'role'));
    if (node.data.blocker) chips.append(mmChip('阻塞', 'st-blocked'));
    else if (node.data.state) chips.append(mmChip(node.data.state === 'ready' ? '就绪' : node.data.state, node.data.state === 'ready' ? 'ok' : ''));
    for (const t of tickets.slice(0, 3)) chips.append(mmChip(t.id + ' · ' + (agentStatusLabels[t.status] || t.status || '状态未知'), 'mm-task st-' + ticketTone(t.status)));
    if (tickets.length > 3) chips.append(mmChip('+' + (tickets.length - 3) + ' 项'));
    card.append(chips);
    if (tickets.length || node.data.blocker) {
      const detail = document.createElement('div'); detail.className = 'mm-detail'; detail.hidden = true;
      if (node.data.blocker) mmLine(detail, '阻塞原因 · ' + node.data.blocker);
      for (const t of tickets) {
        mmLine(detail, t.id + ' · ' + (t.title || '') + ' · ' + (agentStatusLabels[t.status] || t.status || '状态未知'));
        const a = t.assignment;
        if (a?.workerId || a?.sessionLabel) mmLine(detail, '执行 · ' + (a.workerId || '未知') + (a.sessionLabel ? '（' + a.sessionLabel + '）' : ''), true);
        if (a?.worktree) mmLine(detail, '工作树 · ' + a.worktree + (a.worktreeRegistered ? '（已登记）' : '（未核实）'), true);
        if (a?.branch) mmLine(detail, '分支 · ' + a.branch, true);
        if (t.lease) mmLine(detail, '租约 · ' + (t.lease.active ? '有效' : '已过期') + ' · ' + new Date(t.lease.expiresAt).toLocaleString(), true);
        if (t.evidence) mmLine(detail, '最近验证 · ' + (t.evidence.exit === 0 ? '通过' : '失败或未知') + (t.evidence.head ? ' · ' + t.evidence.head.slice(0, 8) : ''), true);
        if (t.summary) mmLine(detail, '报告 · ' + t.summary.slice(0, 140), true);
      }
      card.append(detail);
      // T-087：可点卡片必须是键盘可达的按钮语义（与同文件 .gn 的做法一致）。
      // detail 里只有文本，没有可点子元素，所以不存在「按钮里嵌按钮」的交互嵌套。
      card.className += ' mm-toggle';
      card.setAttribute('role', 'button');
      card.setAttribute('tabindex', '0');
      const nodeName = node.data.sessionLabel || node.data.title || node.data.id;
      const roleName = node.data.role ? (agentRoleLabels[node.data.role] || node.data.role) : '';
      card.setAttribute('aria-label', nodeName + (roleName ? ' · ' + roleName : '')
        + ` · ${tickets.length} 项任务 · 回车或空格展开或收起详情`);
      card.setAttribute('aria-expanded', 'false');
      const toggle = () => {
        detail.hidden = !detail.hidden;
        card.classList.toggle('open', !detail.hidden);
        card.setAttribute('aria-expanded', detail.hidden ? 'false' : 'true');
        markDirtyNode(node);   // 只重测这一张卡片，不再整图强制重排
        relayout();
      };
      card.addEventListener('click', toggle);
      card.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        toggle();
      });
    }
    return card;
  }

  function agentsGraph(view) {
    const wrap = document.createElement('div'); wrap.className = 'mm-wrap';
    const graph = document.createElement('div'); graph.className = 'mm-graph';
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    graph.append(svg);
    const tickets = Array.isArray(view.tickets) ? view.tickets : [];
    const org = Array.isArray(view.org) ? view.org.filter((o) => o && o.id) : [];
    const nodes = new Map();
    for (const o of org) nodes.set(o.id, { data: o, parent: null, children: [], depth: 0 });
    for (const n of nodes.values()) {
      const p = n.data.parentId && n.data.parentId !== n.data.id ? nodes.get(n.data.parentId) : null;
      if (p) { n.parent = p; n.depth = p.depth + 1; p.children.push(n); }
    }
    // 环保护：祖先链异常的节点拉回根层
    for (const n of nodes.values()) {
      let seen = 0, a = n.parent;
      while (a && seen <= nodes.size) { seen++; a = a.parent; }
      if (seen > nodes.size) { n.parent = null; n.depth = 0; }
    }
    const byNode = new Map();
    for (const t of tickets) {
      const key = t.nodeId && nodes.has(t.nodeId) ? t.nodeId : '__stray__';
      if (!byNode.has(key)) byNode.set(key, []);
      byNode.get(key).push(t);
    }
    let roots = [...nodes.values()].filter((n) => !n.parent);
    if (!roots.length) {
      const pseudo = { data: { id: '__root__', title: view.name || '项目', role: 'L1_pm' }, parent: null, children: [], depth: 0 };
      nodes.set('__root__', pseudo); roots = [pseudo];
    }
    const all = [...nodes.values()];
    const holder = byNode.get('__stray__') ? {
      data: { id: '__stray__', title: '未归属', role: '' }, parent: roots[0], children: [], depth: roots[0].depth + 1,
    } : null;
    if (holder) { roots[0].children.push(holder); all.push(holder); }
    roots[0].stats = { done: tickets.filter((t) => ['done', 'ended'].includes(t.status)).length, total: tickets.length };
    for (const n of all) {
      const own = n === holder ? byNode.get('__stray__') : (byNode.get(n.data.id) || []);
      n.state = nodeStateOf(own, n.data);
      n.el = agentsNodeEl(n, own, () => layout(true));
    }
    for (const n of all) graph.append(n.el);

    const NODE_W = 280, COL_GAP = 76, SIB_GAP = 18;
    // 量宽高会强制 reflow，所以只在必要时量一次：首次布局、节点展开/收起后、字体就绪后。
    // T-087：展开/收起只量被标记的那一张卡片（markDirtyNode），不再整图读 offsetWidth/offsetHeight。
    // T-096：首次测量必须全量，且只认可「量到非零高度」的结果；元素还没挂进文档时
    // offsetHeight 是 0，那一次不置 measured，等挂载后的补测全量重来，避免叶子节点按 0 高排布重叠。
    dirtyNodes = null;
    let measured = false;
    function measure() {
      if (!measured) {
        // 首次全量：忽略 dirtyNodes（局部测量只能在首次全量完成之后才生效）。
        let complete = true;
        for (const n of all) {
          n.w = n.el.offsetWidth || NODE_W;
          n.h = n.el.offsetHeight || 0;
          if (!n.h) complete = false;
        }
        dirtyNodes = null;
        if (complete) measured = true;
        return;
      }
      const targets = dirtyNodes ? [...dirtyNodes] : all;
      for (const n of targets) {
        n.w = n.el.offsetWidth || NODE_W;
        n.h = n.el.offsetHeight || 0;
      }
      dirtyNodes = null;
    }
    // 连线元素只建一次；之后每次 layout 只改真正变了的 d / class，不再整块 replaceChildren。
    const linkEls = new Map();
    let arrowReady = false;
    function syncLinks(colX, colW) {
      if (!arrowReady) {
        // 箭头指向执行方向；有任务在跑的连线虚线、完成的连线实线变绿
        const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
        const marker = document.createElementNS('http://www.w3.org/2000/svg', 'marker');
        marker.setAttribute('id', 'mm-arrow'); marker.setAttribute('viewBox', '0 0 8 8');
        marker.setAttribute('refX', 6.5); marker.setAttribute('refY', 4); marker.setAttribute('markerWidth', 7); marker.setAttribute('markerHeight', 7);
        marker.setAttribute('orient', 'auto-start-reverse');
        const arrowPath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        arrowPath.setAttribute('d', 'M0,0.8 L7,4 L0,7.2 z'); arrowPath.setAttribute('class', 'mm-arrow-head');
        marker.append(arrowPath); defs.append(marker); svg.append(defs);
        arrowReady = true;
      }
      for (const n of all) {
        if (!n.parent || !n.parent.el) continue;
        // 起点用父节点实测宽度，终点用本列实测列宽，连线不会穿进节点里。
        const px = colX.get(n.parent.depth) + (n.parent.w || colW.get(n.parent.depth)), py = n.parent.cy;
        const cx = colX.get(n.depth) - 3, cy = n.cy, mid = (px + cx) / 2;
        const d = `M ${px} ${py} C ${mid} ${py}, ${mid} ${cy}, ${cx} ${cy}`;
        const st = n.state || 'idle';
        const cls = st === 'working' || st === 'ready' ? 'lk-active'
          : st === 'blocked' ? 'lk-blocked' : st === 'done' ? 'lk-done' : 'lk-idle';
        let path = linkEls.get(n);
        if (!path) {
          path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
          path.setAttribute('marker-end', 'url(#mm-arrow)');
          linkEls.set(n, path);
          svg.append(path);
        }
        if (path.getAttribute('d') !== d) path.setAttribute('d', d);
        if (path.getAttribute('class') !== cls) path.setAttribute('class', cls);
      }
    }
    function layout(remeasure) {
      if (!measured || remeasure) measure();
      const depths = [...new Set(all.map((n) => n.depth))].sort((a, b) => a - b);
      // 列宽取该层实测最大宽度：宽于 280px 的节点不再压到下一列。
      const colW = new Map();
      for (const d of depths) {
        let widest = 0;
        for (const n of all) if (n.depth === d && n.w > widest) widest = n.w;
        colW.set(d, widest || NODE_W);
      }
      let x = 12; const colX = new Map();
      for (const d of depths) { colX.set(d, x); x += colW.get(d) + COL_GAP; }
      let cursor = 12;
      const place = (n) => {
        if (!n.children.length) { n.cy = cursor + n.h / 2; cursor += n.h + SIB_GAP; return; }
        for (const c of n.children) place(c);
        n.cy = (n.children[0].cy + n.children[n.children.length - 1].cy) / 2;
      };
      for (const r of roots) place(r);
      for (const n of all) if (n.cy === undefined) { n.cy = cursor + n.h / 2; cursor += n.h + SIB_GAP; }
      for (const n of all) {
        const left = colX.get(n.depth) + 'px';
        const top = Math.max(8, n.cy - n.h / 2) + 'px';
        if (n.el.style.left !== left) n.el.style.left = left;
        if (n.el.style.top !== top) n.el.style.top = top;
      }
      const gw = x + 'px', gh = cursor + 'px';
      if (graph.style.width !== gw) graph.style.width = gw;
      if (graph.style.height !== gh) graph.style.height = gh;
      if (svg.getAttribute('width') !== String(x)) svg.setAttribute('width', x);
      if (svg.getAttribute('height') !== String(cursor)) svg.setAttribute('height', cursor);
      syncLinks(colX, colW);
    }
    layout();
    lastLayout = layout;
    wrap.append(graph);
    // T-096：首帧量到的高度是 0（画布这时还没挂进文档）。挂载后补一次全量重测，
    // 用完即止，不起循环；若首帧已量到真实高度（如测试桩直接模拟已连入）则跳过。
    const postMount = () => { if (!measured) layout(true); };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(postMount);
    else if (typeof queueMicrotask === 'function') queueMicrotask(postMount);
    else Promise.resolve().then(postMount);
    const legend = document.createElement('div'); legend.className = 'mm-legend';
    legend.append('图例 · ');
    legend.append(mmChip('👑 决策', 'role'), mmChip('🧭 工作线', 'role'), mmChip('⚡ 执行', 'role'));
    legend.append(mmChip('进行中', 'st-working'), mmChip('待验收', 'st-ready'), mmChip('已完成', 'st-done'), mmChip('阻塞', 'st-blocked'));
    legend.append(` · 虚线＝有任务在跑 · ${org.length || roots.length} 个节点 · ${tickets.length} 项任务 · 读取于 ${new Date().toLocaleTimeString()}`);
    wrap.append(legend);
    return wrap;
  }

  // ───────────── T-076：git 提交图谱区 ─────────────
  const graphTime = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '时间未知' : d.toLocaleString(); };
  const taskToneOf = (taskIds) => { let sum = 0; for (const id of taskIds) for (const ch of String(id)) sum = (sum * 31 + ch.charCodeAt(0)) % 9973; return sum % 6; };

  function gitGraphSvg(graph, inspect) {
    const layout = buildGraph(graph.commits);
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'git-graph');
    svg.setAttribute('width', layout.width); svg.setAttribute('height', layout.height);
    svg.setAttribute('viewBox', `0 0 ${layout.width} ${layout.height}`);
    svg.setAttribute('role', 'group');
    svg.setAttribute('aria-label', `git 提交图谱：${layout.nodes.length} 个提交，${graph.branchCount} 个分支`);
    for (const edge of layout.edges) {
      const path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', edge.d);
      path.setAttribute('class', edge.kind === 'merge' ? 'ge ge-merge' : 'ge ge-parent');
      svg.append(path);
    }
    for (const node of layout.nodes) {
      const label = `${node.subject || '（无标题）'} · ${graphTime(node.date)} · ${node.short}`
        + (node.taskIds.length ? ' · 属于 ' + node.taskIds.join('、') : '')
        + (node.head ? ' · 当前 HEAD' : '')
        + (node.merge ? ' · 合并提交' : '');
      const g = document.createElementNS(SVG_NS, 'g');
      let cls = 'gn';
      if (node.merge) cls += ' gn-merge';
      if (node.taskIds.length) cls += ' gn-task t' + taskToneOf(node.taskIds);
      if (node.head) cls += ' gn-head';
      g.setAttribute('class', cls);
      g.setAttribute('tabindex', '0');
      g.setAttribute('role', 'button');
      g.setAttribute('aria-label', label);
      const tip = document.createElementNS(SVG_NS, 'title');
      tip.textContent = label;
      g.append(tip);
      const dot = document.createElementNS(SVG_NS, 'circle');
      dot.setAttribute('cx', node.x); dot.setAttribute('cy', node.y);
      dot.setAttribute('r', node.head ? NODE_R + 1.5 : NODE_R);
      g.append(dot);
      const text = document.createElementNS(SVG_NS, 'text');
      text.setAttribute('x', layout.labelX); text.setAttribute('y', node.y + 4);
      text.setAttribute('class', 'gn-label');
      text.textContent = (node.taskIds.length ? node.taskIds.join('、') + ' · ' : '') + (node.subject || '（无标题）');
      g.append(text);
      g.addEventListener('mouseenter', () => inspect(node, label));
      g.addEventListener('focus', () => inspect(node, label));
      g.addEventListener('click', () => copyShortHash(node, inspect));
      g.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        copyShortHash(node, inspect);
      });
      svg.append(g);
    }
    return svg;
  }

  // 复制短哈希：优先剪贴板 API，file:// 下不可用时退回隐藏文本框 + execCommand。
  function copyShortHash(node, inspect) {
    const report = (ok) => inspect(node, (ok ? '已复制短哈希 ' : '复制失败，') + node.short + ' · ' + (node.subject || '（无标题）'));
    const fallback = () => {
      const box = document.createElement('textarea');
      box.className = 'graph-copy';
      box.value = node.short;
      box.setAttribute('readonly', '');
      document.body.append(box);
      box.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch { ok = false; }
      box.remove();
      report(ok);
    };
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(node.short).then(() => report(true), fallback);
      return;
    }
    fallback();
  }

  function gitGraphSection(view) {
    const sect = document.createElement('section'); sect.className = 'sect'; sect.id = 'git-graph';
    const head = document.createElement('div'); head.className = 'sect-head';
    const title = document.createElement('h2'); title.textContent = 'git 提交图谱';
    // T-087 A1：图谱与标题栏「读取」调同一个 renderMap，不再留第二个功能重复的按钮；
    // 命中 60 秒缓存时把「这次读到的是缓存」写出来，并给出一个「强制重读」入口
    // （点击走 project:read 的 force 通道，绕开缓存重新读 git 与控制面）。
    head.append(title);
    const note = document.createElement('span'); note.className = 'sect-note';
    note.textContent = '随上方「读取」一起更新';
    head.append(note);
    const graph = view.gitGraph;
    if (graph && graph.cached) {
      const force = document.createElement('button');
      force.type = 'button'; force.id = 'graph-force'; force.textContent = '强制重读';
      force.title = '绕开 60 秒缓存，重新读取 git 提交图谱与控制面';
      force.setAttribute('aria-label', '强制重读 git 提交图谱');
      force.addEventListener('click', () => renderMap(true));
      head.append(force);
    }
    const desc = document.createElement('p'); desc.className = 'sect-desc';
    sect.append(head, desc);
    if (!graph) {
      desc.textContent = '拿不到 git 图谱：这个目录不是 git 仓库、没有登记的工作树，或 .team 控制面读不到。';
      return sect;
    }
    const lines = graph.branches.filter((branch) => branch.taskId).map((branch) => branch.name + ' → ' + branch.taskId);
    desc.textContent = `只画 main + 在途任务分支，共 ${graph.branchCount} 个分支（上限 12）`
      + (graph.truncated ? `，在途分支共 ${graph.totalBranches} 个，按最近活动只取前 12` : '')
      + ` · ${graph.commitCount} 个提交` + (graph.commitTruncated ? `（已到 ${graph.maxCount} 条上限）` : '')
      + (lines.length ? ' · 在途分支：' + lines.join('、') : ' · 没有在途任务分支')
      + ` · 读取于 ${new Date(graph.generatedAt).toLocaleTimeString()}`
      + (graph.cached ? ' · 图谱为 60 秒内缓存，未重新读取 git' : '')
      + ' · 手动读取，不轮询。';
    const scroller = document.createElement('div'); scroller.className = 'graph-scroll';
    const inspector = document.createElement('p'); inspector.className = 'graph-inspect'; inspector.id = 'graph-inspect';
    inspector.textContent = '悬停或用 Tab 聚焦任一提交，看完整标题、时间与短哈希；点击或回车复制短哈希。';
    const inspect = (node, text) => { inspector.textContent = text; };
    scroller.append(gitGraphSvg(graph, inspect));
    sect.append(scroller, inspector);
    return sect;
  }

  // ───────────── T-076：此刻在干活 ─────────────
  function liveSection(view) {
    const sect = document.createElement('section'); sect.className = 'sect'; sect.id = 'live-agents';
    const head = document.createElement('div'); head.className = 'sect-head';
    const title = document.createElement('h2'); title.textContent = '此刻在干活';
    head.append(title);
    const desc = document.createElement('p'); desc.className = 'sect-desc';
    sect.append(head, desc);
    const rows = Array.isArray(view.inFlight) ? view.inFlight : [];
    if (!rows.length) {
      desc.textContent = '现在没有在途任务：没有租约，也没有进行中或已分派的任务。点上面的「读取」再读一次。';
      return sect;
    }
    desc.textContent = `${rows.length} 个在途任务 · 随「读取」手动更新，不轮询 · 读取于 ${new Date().toLocaleTimeString()}`;
    const list = document.createElement('ul'); list.className = 'live-list';
    for (const row of rows) {
      const li = document.createElement('li'); li.className = 'live-row';
      const top = document.createElement('p'); top.className = 'live-top';
      top.append(mmChip(row.id, 'mm-task'));
      const name = document.createElement('span'); name.className = 'live-title';
      name.textContent = row.title || '（无标题）';
      top.append(name, mmChip(agentStatusLabels[row.status] || row.status || '状态未知', 'st-' + ticketTone(row.status)));
      if (!row.worktreeRegistered) top.append(mmChip('工作树未登记', 'st-blocked'));
      li.append(top);
      mmLine(li, '执行 · ' + (row.workerId || row.sessionLabel || '未标注执行者') + (row.workerId && row.sessionLabel ? '（' + row.sessionLabel + '）' : ''), true);
      mmLine(li, '工作树 · ' + (row.worktree || '未登记') + ' · 分支 ' + (row.branch || '未知'), true);
      const doing = row.latest
        ? (row.latest.subject ? row.latest.subject + ' · ' + graphTime(row.latest.date) : '图谱窗口内没有该分支的提交 · 工作树 HEAD ' + row.latest.short)
        : '读不到该分支的最近提交';
      mmLine(li, '在干什么 · ' + doing, true);
      mmLine(li, row.lease
        ? `租约 · ${row.lease.paths} 条路径 · ${row.lease.active ? '有效' : '已过期'} · 到期 ${graphTime(row.lease.expiresAt)}`
        : '租约 · 无', true);
      list.append(li);
    }
    sect.append(list);
    return sect;
  }

  // ───────────── T-077：额度与转接 ─────────────
  // 纯展示：数据来自 project:read 的 quota / hosts / reroutes，不轮询，随「读取」手动更新。
  const quotaTime = (value) => { const d = new Date(value); return Number.isNaN(d.getTime()) ? '时间未知' : d.toLocaleString(); };
  const money = (value, currency) => (value === null || value === undefined ? '余额未知' : value + (currency ? ' ' + currency : ''));
  // 旧板用中文状态；新控制面用英文键。两种都要能读。
  const receptionStatusLabels = { 待认领: '待认领', 进行中: '进行中', 待验收: '待验收', 已集成: '已集成',
    已完成: '已完成', 关闭: '关闭', 阻塞: '阻塞', 等人: '等人', 待仲裁: '待仲裁', 驳回: '驳回' };
  const receptionTone = (status) => ['已完成', '关闭', '已集成'].includes(status) ? 'done'
    : ['阻塞', '待仲裁', '驳回', '等人'].includes(status) ? 'blocked' : status === '待验收' ? 'ready' : 'working';

  function subLine(parent, text) { const p = document.createElement('p'); p.className = 'rc-sub'; p.textContent = text; parent.append(p); }

  function quotaSection(view) {
    const sect = document.createElement('section'); sect.className = 'sect'; sect.id = 'quota-reroute';
    const head = document.createElement('div'); head.className = 'sect-head';
    const title = document.createElement('h2'); title.textContent = '额度与转接';
    head.append(title);
    const desc = document.createElement('p'); desc.className = 'sect-desc';
    sect.append(head, desc);
    const quota = view.quota && typeof view.quota === 'object' ? view.quota : { sources: [], at: null };
    const sources = Array.isArray(quota.sources) ? quota.sources : [];
    const hosts = Array.isArray(view.hosts) ? view.hosts : [];
    const reroutes = Array.isArray(view.reroutes) ? view.reroutes : [];
    if (!sources.length && !hosts.length && !reroutes.length) {
      desc.textContent = '没有读到额度与转接：.team/quota-history.json、.team/hosts.json 与 .team/engagements.json 都不存在或读不到。点上面的「读取」再读一次。';
      return sect;
    }
    const exhausted = sources.filter((item) => item.exhausted);
    desc.textContent = `${sources.length} 个额度源` + (exhausted.length ? `，${exhausted.length} 个已用尽（${exhausted.map((item) => item.source).join('、')}）` : '，没有用尽的源')
      + ` · ${reroutes.length} 条转接记录 · 采样于 ${quota.at ? quotaTime(quota.at) : '时间未知'} · 随「读取」手动更新，不轮询。`;
    const list = document.createElement('ul'); list.className = 'q-list';
    for (const item of sources) {
      const li = document.createElement('li'); li.className = 'q-row' + (item.exhausted ? ' q-out' : '');
      const top = document.createElement('p'); top.className = 'q-top';
      const dot = document.createElement('span'); dot.className = 'q-dot' + (item.exhausted ? ' q-dot-out' : '');
      const name = document.createElement('span'); name.className = 'q-name'; name.textContent = item.source || '（未命名源）';
      top.append(dot, name, mmChip(item.exhausted ? '已用尽' : '可用', item.exhausted ? 'st-blocked' : 'ok'));
      li.append(top);
      subLine(li, item.exhausted
        ? '已用尽 · 重置 ' + quotaTime(item.resetAt)
        : (item.usedPercent === null || item.usedPercent === undefined
          ? '窗口用量未知' + (item.resetAt ? ' · 重置 ' + quotaTime(item.resetAt) : '')
          : `已用 ${item.usedPercent}% · 重置 ${item.resetAt ? quotaTime(item.resetAt) : '时间未知'}`));
      subLine(li, '余额 · ' + money(item.balance, item.currency));
      list.append(li);
    }
    for (const host of hosts) {
      const li = document.createElement('li'); li.className = 'q-row' + (host.exhausted ? ' q-out' : '');
      const top = document.createElement('p'); top.className = 'q-top';
      const dot = document.createElement('span'); dot.className = 'q-dot' + (host.exhausted ? ' q-dot-out' : '');
      const name = document.createElement('span'); name.className = 'q-name'; name.textContent = host.label || host.id;
      top.append(dot, name, mmChip(host.exhausted ? '额度源已用尽' : '额度源可用', host.exhausted ? 'st-blocked' : 'ok'));
      if (host.parallel !== null && host.parallel !== undefined) top.append(mmChip('并行 ' + host.parallel, 'mm-task'));
      li.append(top);
      subLine(li, `宿主 · ${host.id} · 额度源 ${host.quotaSource || host.provider || '未知'}`);
      if (host.price) {
        const price = host.price;
        subLine(li, '单价 · ' + (price.model ? price.model + ' · ' : '')
          + `入 ${price.inPrice === null ? '未知' : price.inPrice} / 出 ${price.outPrice === null ? '未知' : price.outPrice}`
          + (price.currency ? ' ' + price.currency : '') + (price.unit ? ' / ' + price.unit : ''));
      }
      list.append(li);
    }
    for (const item of reroutes) {
      const li = document.createElement('li'); li.className = 'q-row';
      const top = document.createElement('p'); top.className = 'q-top';
      if (item.id) top.append(mmChip(item.id, 'mm-task'));
      if (item.taskId) top.append(mmChip(item.taskId, 'mm-task'));
      const name = document.createElement('span'); name.className = 'q-name'; name.textContent = item.title || '（无标题）';
      top.append(name, mmChip(item.status || '状态未知', 'st-working'));
      li.append(top);
      subLine(li, `转接 · ${item.fromLabel || item.fromHost || '未知来源'} → ${item.toLabel || item.toHost || '未知目标'}`);
      subLine(li, '开始 · ' + (item.startedAt ? quotaTime(item.startedAt) : '时间未知')
        + ' · 交回 · ' + (item.returnedAt ? quotaTime(item.returnedAt) : '未交回'));
      list.append(li);
    }
    sect.append(list);
    return sect;
  }

  // ───────────── T-077：任务接收情况 ─────────────
  function receptionSection(view) {
    const sect = document.createElement('section'); sect.className = 'sect'; sect.id = 'task-reception';
    const head = document.createElement('div'); head.className = 'sect-head';
    const title = document.createElement('h2'); title.textContent = '任务接收情况';
    head.append(title);
    const desc = document.createElement('p'); desc.className = 'sect-desc';
    sect.append(head, desc);
    const rows = Array.isArray(view.reception) ? view.reception : [];
    if (!rows.length) {
      desc.textContent = '没有读到任务接收情况：.team/local/board.json 不存在或读不到。点上面的「读取」再读一次。';
      return sect;
    }
    const attention = rows.filter((row) => row.attention);
    const waiting = attention.filter((row) => row.waiting);
    desc.textContent = `${rows.length} 项任务 · ${attention.length} 项需要人处理 · 其中 ${waiting.length} 项在等人确认`
      + ' · 需要人处理的排在最前，其余按任务号 · 随「读取」手动更新，不轮询。';
    const list = document.createElement('ul'); list.className = 'rc-list';
    for (const row of rows) {
      const li = document.createElement('li'); li.className = 'rc-row' + (row.attention ? ' rc-attention' : '');
      const top = document.createElement('p'); top.className = 'rc-top';
      top.append(mmChip(row.id, 'mm-task'));
      const name = document.createElement('span'); name.className = 'rc-title'; name.textContent = row.title || '（无标题）';
      top.append(name, mmChip(receptionStatusLabels[row.status] || row.status || '状态未知', 'st-' + receptionTone(row.status)));
      if (row.needsHuman) top.append(mmChip(row.accepted ? '人工已确认' : '等人确认', row.accepted ? 'ok' : 'st-ready'));
      else top.append(mmChip('不需人工验收', 'mm-task'));
      if (row.arb) top.append(mmChip(row.arb, 'mm-task'));
      li.append(top);
      subLine(li, row.evidence
        ? `证据 · ${row.evidence.short || '无提交号'} · ${row.evidence.files} 个文件 · ${row.evidence.exit === 0 ? '门禁通过' : (row.evidence.exit === null ? '门禁未知' : '门禁退出码 ' + row.evidence.exit)}`
        : '证据 · 还没有提交');
      if (row.integration) {
        subLine(li, `集成 · ${row.integration.short || '无合并号'} · 门禁退出码 ${row.integration.gateExit === null ? '未知' : row.integration.gateExit}`);
      }
      if (row.acceptedAt) subLine(li, `人工确认于 ${quotaTime(row.acceptedAt)}` + (row.acceptedBy ? ' · ' + row.acceptedBy : ''));
      if (row.blockedReason) subLine(li, '阻塞 · ' + row.blockedReason);
      list.append(li);
    }
    sect.append(list);
    return sect;
  }

  // ───────────── T-087：读取防串 + 不闪白 ─────────────
  // 连点「读取」时只有最后一次请求的结果会被采纳；过期响应直接丢弃（与 moduletree.js 一致）。
  let readSeq = 0;

  async function renderMap(force) {
    const request = ++readSeq;
    const host = $('#map-view');
    const liveHost = $('#live-view');
    const graphHost = $('#graph-view');
    const quotaHost = $('#quota-view');
    const receptionHost = $('#reception-view');
    const meta = $('#map-meta');
    const root = $('#map-root').value.trim();
    if (!root) {
      host.replaceChildren();
      liveHost.replaceChildren();
      graphHost.replaceChildren();
      quotaHost.replaceChildren();
      receptionHost.replaceChildren();
      const p = document.createElement('p'); p.className = 'hint';
      p.textContent = '填项目目录后读取，或点「自动识别当前项目」。'; host.append(p);
      if (meta) meta.textContent = '';
      return;
    }
    // 读取期间保留上一帧内容：不先清空容器（不再「空白然后填充」），只标 aria-busy，
    // 进度写进 role="status" 的 #map-meta，读屏能播报。
    host.setAttribute('aria-busy', 'true');
    if (meta) meta.textContent = '正在读取控制面…';
    try {
      const view = await window.projectPanel.read(root, force ? { force: true } : undefined);
      if (request !== readSeq) return;
      try { localStorage.setItem(agentsKey, root); } catch {}
      // 思维导图区保持原样；图谱区、在途区与 T-077 的两个新区都是新增块，与它并存。
      host.replaceChildren(agentsGraph(view));
      liveHost.replaceChildren(liveSection(view));
      graphHost.replaceChildren(gitGraphSection(view));
      quotaHost.replaceChildren(quotaSection(view));
      receptionHost.replaceChildren(receptionSection(view));
      if (meta) {
        const graph = view.gitGraph;
        meta.textContent = `${view.name || ''} · 读取于 ${new Date().toLocaleTimeString()}`
          + (graph && graph.cached ? ' · 图谱为 60 秒内缓存，未重新读取 git' : '');
      }
    } catch (e) {
      if (request !== readSeq) return;
      host.textContent = '读取失败：' + e.message;
      if (meta) meta.textContent = '读取失败';
    } finally {
      if (request === readSeq) host.setAttribute('aria-busy', 'false');
    }
  }

  $('#map-read').addEventListener('click', () => renderMap(true));
  $('#map-root').addEventListener('keydown', (e) => { if (e.key === 'Enter') renderMap(true); });
  $('#map-detect').addEventListener('click', async () => {
    const host = $('#map-view');
    try {
      const { project } = await window.pet.invoke('project:workspace');
      if (project) { $('#map-root').value = project; renderMap(); }
      else host.textContent = '没有检测到正在工作的项目；先填目录，或在对应项目里开着 AI 会话。';
    } catch (e) { host.textContent = '识别失败：' + e.message; }
  });
  try { $('#map-root').value = localStorage.getItem(agentsKey) || ''; } catch {}
  // 带着最近使用的项目自动出图；字体就绪后重排一次，避免测量偏差
  if ($('#map-root').value.trim()) renderMap();
  document.fonts.ready.then(() => { if (lastLayout) lastLayout(true); });
})();
