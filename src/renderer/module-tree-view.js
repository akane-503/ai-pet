'use strict';
(function (root) {
  const TONES = { pending: 'pending', doing: 'doing', review: 'review', gap: 'gap', done: 'done' };

  function el(document, tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function moduleRow(document, mod) {
    const item = el(document, 'li', 'mod-item st-' + (TONES[mod.status] || 'pending'));
    const detail = el(document, 'details', 'mod-card');
    const summary = el(document, 'summary', 'mod-summary');
    summary.append(el(document, 'i', 'mod-dot'));
    const name = el(document, 'b', 'mod-name', mod.title || mod.id || '模块');
    summary.append(name);
    summary.append(el(document, 'span', 'mod-label', mod.label || mod.status || '未开始'));
    detail.append(summary);
    const body = el(document, 'div', 'mod-body');
    body.append(el(document, 'p', '', mod.deliverable ? '交付物 · ' + mod.deliverable : '交付物 · 还没写路径'));
    body.append(el(document, 'p', '', mod.gap ? '缺口 · ' + mod.gap : '缺口 · 没有'));
    detail.append(body);
    item.append(detail);
    return item;
  }

  function listModules(document, modules) {
    const list = el(document, 'ul', 'mod-list');
    for (const mod of modules) list.append(moduleRow(document, mod));
    return list;
  }

  function renderModuleTree(project, document) {
    const doc = document || root.document;
    const tree = project && project.moduleTree;
    const wrap = el(doc, 'div', 'mod-tree');
    const rootCard = el(doc, 'div', 'mod-root');
    rootCard.append(el(doc, 'span', 'mod-label', '项目目标'));
    rootCard.append(el(doc, 'b', 'mod-goal', (tree && tree.title) || (project && (project.goal || project.name)) || '项目目标'));
    if (tree?.total) {
      rootCard.append(el(doc, 'span', 'mod-label', [tree.statusLabel === '状态未知' ? '' : tree.statusLabel,
        '已完成 ' + tree.completed + '/' + tree.total].filter(Boolean).join(' · ')));
      const track = el(doc, 'span', 'mod-progress');
      track.setAttribute('aria-hidden', 'true');
      const fill = el(doc, 'i', 'mod-progress-fill');
      fill.style.setProperty('--mod-progress', Math.round(tree.completed / tree.total * 100) + '%');
      track.append(fill);
      rootCard.append(track);
    }
    wrap.append(rootCard);
    const children = tree && Array.isArray(tree.children) ? tree.children : [];
    if (!children.length) {
      wrap.append(el(doc, 'p', 'mod-empty', '控制面还没有模块进度。'));
      return wrap;
    }
    const list = el(doc, 'ul', 'mod-list');
    for (const child of children) {
      if (child.kind === 'goal' && Array.isArray(child.children)) {
        const group = el(doc, 'li', 'mod-parent');
        group.append(el(doc, 'b', 'mod-parent-name', child.title));
        group.append(listModules(doc, child.children));
        list.append(group);
      } else {
        list.append(moduleRow(doc, child));
      }
    }
    wrap.append(list);
    return wrap;
  }

  root.renderModuleTree = renderModuleTree;

  // ---------- 协作看板 ----------
  // 只画 status --json 里已经人话化过的 teamboard 数据；不碰 ticketId / 日志正文。
  // 只保留「文件名 ≠ 角色 id」的特例；HY / MiMo / MiniMax 等新立绘按 id 直接解析，
  // 不再需要每加一张图就往这里登记一次（漏登记就是 HY 头像不显示）。
  const CHARS = { deepseek: 'deepseek-classic', dsh: 'deepseek-classic' };

  function assetsDir() {
    const pet = (typeof window !== 'undefined' && window.pet) || root.pet;
    return pet && typeof pet.assetsDir === 'string' ? pet.assetsDir : '';
  }

  function characterUrl(character) {
    // 未知角色不借用 Claude 立绘：没有对应文件就只显示首字母/问号；加载失败同样回落。
    const id = String(character || '').toLowerCase();
    const file = CHARS[id] || (/^[a-z0-9_-]+$/i.test(id) ? id : '');
    if (!file) return '';
    const base = assetsDir();
    if (!base) return '';
    return 'file:///' + encodeURI((base + '/characters/' + file + '.png').replace(/^\/+/, ''));
  }

  function avatar(doc, character, className) {
    const box = el(doc, 'span', 'tb-avatar ' + (className || ''));
    const url = characterUrl(character);
    const fallback = el(doc, 'i', 'tb-avatar-fallback', (String(character || '?').charAt(0) || '?').toUpperCase());
    if (url) {
      const img = doc.createElement('img');
      img.alt = '';
      img.decoding = 'async';
      img.src = url;
      img.addEventListener('error', () => { img.hidden = true; fallback.hidden = false; });
      box.append(img);
    }
    fallback.hidden = !!url;
    box.append(fallback);
    return box;
  }

  function fmtMinutes(minutes) {
    if (!Number.isFinite(minutes) || minutes <= 0) return '';
    if (minutes < 60) return minutes + ' 分钟';
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return rest ? hours + ' 小时 ' + rest + ' 分钟' : hours + ' 小时';
  }

  function hero(doc, board) {
    const progress = board.progress || {};
    const section = el(doc, 'section', 'tb-hero');
    const top = el(doc, 'div', 'tb-hero-top');
    top.append(el(doc, 'span', 'tb-kicker', '协作进度'));
    top.append(el(doc, 'span', 'tb-count', '已完成 ' + (progress.done || 0) + '/' + (progress.total || 0)));
    section.append(top);
    section.append(el(doc, 'h1', 'tb-goal', board.goal || '项目目标'));
    const bits = [];
    if (progress.total) {
      bits.push(progress.remaining > 0 ? '还剩 ' + progress.remaining + ' 项' : '全部完成');
      if (progress.estimatedMinutes) bits.push('预计约 ' + fmtMinutes(progress.estimatedMinutes));
      else if (progress.remaining > 0) bits.push(progress.activeWorkers ? '正在估算' : '等待继续派工');
    } else {
      bits.push('还没有模块进度');
    }
    section.append(el(doc, 'p', 'tb-meta', bits.join(' · ')));
    const track = el(doc, 'div', 'tb-bar');
    track.setAttribute('aria-hidden', 'true');
    const fill = el(doc, 'i', 'tb-bar-fill');
    fill.style.setProperty('--tb-fill', Math.max(0, Math.min(100, progress.percent || 0)) + '%');
    track.append(fill);
    section.append(track);
    return section;
  }

  function heart(doc, worker) {
    const beat = worker.heartbeat || { tone: 'off', text: '状态未知' };
    const node = el(doc, 'span', 'tb-heart tb-heart-' + beat.tone);
    node.append(el(doc, 'i', 'tb-heart-dot'));
    node.append(doc.createTextNode(beat.text));
    return node;
  }

  function relay(doc, worker) {
    const box = el(doc, 'div', 'tb-relay');
    box.append(el(doc, 'span', 'tb-relay-label', '改派接力'));
    const line = el(doc, 'span', 'tb-relay-line');
    worker.history.forEach((item, index) => {
      if (index) line.append(el(doc, 'span', 'tb-relay-arrow', '→'));
      line.append(avatar(doc, item.character, 'tb-avatar-xs'));
      line.append(el(doc, 'span', 'tb-relay-name', item.label));
    });
    box.append(line);
    return box;
  }

  function actionButton(doc, text, onClick) {
    const button = el(doc, 'button', 'tb-action', text);
    button.type = 'button';
    button.addEventListener('click', (event) => { event.stopPropagation(); onClick(); });
    return button;
  }

  function workerCard(doc, worker, options) {
    const card = el(doc, 'article', 'tb-card tb-tone-' + worker.heartbeat.tone);
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    card.setAttribute('aria-label', '打开「' + worker.title + '」的日志或工作树');
    const openDefault = () => {
      if (!options || typeof options.onOpen !== 'function' || !worker.run) return;
      if (worker.run.cwd) options.onOpen('dir', worker.run.cwd);
      else if (worker.run.log) options.onOpen('log', worker.run.log);
    };
    card.addEventListener('click', (event) => {
      const target = event.target;
      if (target && target.closest && target.closest('button')) return;
      openDefault();
    });
    card.addEventListener('keydown', (event) => {
      if (event.target !== card) return;
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      openDefault();
    });
    const head = el(doc, 'div', 'tb-card-head');
    head.append(avatar(doc, worker.character, 'tb-avatar-lg'));
    const main = el(doc, 'div', 'tb-card-main');
    const line = el(doc, 'div', 'tb-card-line');
    line.append(el(doc, 'b', 'tb-title', worker.title));
    line.append(el(doc, 'span', 'tb-stage tb-stage-' + worker.stageClass, worker.stageLabel));
    main.append(line);
    main.append(el(doc, 'p', 'tb-bubble', worker.progress));
    const meta = el(doc, 'div', 'tb-meta-row');
    meta.append(heart(doc, worker));
    if (worker.hostLabel) meta.append(el(doc, 'span', 'tb-detail', worker.hostLabel));
    if (worker.run && worker.run.changedFiles > 0) {
      meta.append(el(doc, 'span', 'tb-detail', '已改 ' + worker.run.changedFiles + ' 个文件'));
    }
    main.append(meta);
    if (worker.gap && worker.gap !== worker.progress) {
      main.append(el(doc, 'p', 'tb-gap', '卡点 · ' + worker.gap));
    }
    if (worker.rerouted && worker.history.length > 1) main.append(relay(doc, worker));
    const actions = el(doc, 'div', 'tb-actions');
    if (worker.run && worker.run.log) {
      actions.append(actionButton(doc, '打开日志', () => options && options.onOpen && options.onOpen('log', worker.run.log)));
    }
    if (worker.run && worker.run.cwd) {
      actions.append(actionButton(doc, '工作树', () => options && options.onOpen && options.onOpen('dir', worker.run.cwd)));
    }
    if (actions.childElementCount) main.append(actions);
    head.append(main);
    card.append(head);
    return card;
  }

  function workerSection(doc, title, workers, options) {
    const section = el(doc, 'section', 'tb-section');
    section.append(el(doc, 'h2', 'tb-h2', title + ' · ' + workers.length));
    const list = el(doc, 'div', 'tb-list');
    for (const worker of workers) list.append(workerCard(doc, worker, options));
    section.append(list);
    return section;
  }

  function costLabel(host) {
    if (host.free) return '免费';
    if (host.costCny === null || host.costCny === undefined) return host.model ? '暂无花费' : '';
    if (host.costCny > 0) return '约 ¥' + host.costCny.toFixed(2);
    return '订阅内';
  }

  function quotaSection(doc, hosts) {
    const section = el(doc, 'section', 'tb-section tb-quota');
    section.append(el(doc, 'h2', 'tb-h2', 'AI 额度与花费'));
    for (const host of hosts) {
      const row = el(doc, 'div', 'tb-host tb-q-' + host.state);
      row.append(avatar(doc, host.character, 'tb-avatar-sm'));
      const main = el(doc, 'div', 'tb-host-main');
      const line = el(doc, 'div', 'tb-host-line');
      line.append(el(doc, 'b', 'tb-host-name', host.label || host.host || '未知工具'));
      if (host.model) line.append(el(doc, 'span', 'tb-host-model', host.model));
      const cost = costLabel(host);
      if (cost) line.append(el(doc, 'span', 'tb-host-cost', cost));
      main.append(line);
      const track = el(doc, 'div', 'tb-qbar');
      const fill = el(doc, 'i', 'tb-qbar-fill');
      fill.style.setProperty('--tb-q', host.percent + '%');
      track.append(fill);
      main.append(track);
      main.append(el(doc, 'p', 'tb-host-note', host.note || '额度状态未知'));
      row.append(main);
      row.append(el(doc, 'span', 'tb-qstate', host.state === 'unknown' ? host.stateLabel : host.stateLabel + ' ' + host.percent + '%'));
      section.append(row);
    }
    return section;
  }

  function moduleDetails(doc, project) {
    const details = el(doc, 'details', 'tb-modules');
    const summary = el(doc, 'summary', 'tb-modules-summary');
    summary.append(el(doc, 'span', 'tb-modules-title', '模块明细'));
    summary.append(el(doc, 'span', 'tb-modules-hint', '点开看每个模块的交付物和缺口'));
    details.append(summary);
    const body = el(doc, 'div', 'tb-modules-body');
    body.append(renderModuleTree(project, doc));
    details.append(body);
    return details;
  }

  function emptyState(doc, title, hint) {
    const box = el(doc, 'div', 'tb-empty');
    box.append(el(doc, 'b', 'tb-empty-title', title));
    box.append(el(doc, 'p', 'tb-empty-hint', hint));
    return box;
  }

  function renderTeamBoard(project, document, options) {
    const doc = document || root.document;
    const board = project && project.teamboard;
    const wrap = el(doc, 'div', 'tb-board');
    if (!board) {
      wrap.append(emptyState(doc, '暂时读不到协作看板', '请稍后刷新，或确认项目目录里的团队控制面可用。'));
      if (project && project.moduleTree) wrap.append(moduleDetails(doc, project));
      return wrap;
    }
    wrap.append(hero(doc, board));
    const workers = Array.isArray(board.workers) ? board.workers : [];
    const working = workers.filter((worker) => ['active', 'idle', 'stuck'].includes(worker.heartbeat.tone));
    const waiting = workers.filter((worker) => worker.heartbeat.tone === 'review');
    const other = workers.filter((worker) => worker.heartbeat.tone === 'off');
    if (working.length) wrap.append(workerSection(doc, '正在干活', working, options));
    else if (!waiting.length && !other.length) {
      wrap.append(emptyState(doc, '现在没有 AI 在干活', '派工后，这里会出现角色头像、最新进展和心跳。'));
    }
    if (waiting.length) wrap.append(workerSection(doc, '等待验收', waiting, options));
    if (other.length) wrap.append(workerSection(doc, '排队中', other, options));
    const hosts = Array.isArray(board.hosts) ? board.hosts : [];
    if (hosts.length) wrap.append(quotaSection(doc, hosts));
    if (project && project.moduleTree) wrap.append(moduleDetails(doc, project));
    return wrap;
  }

  root.renderTeamBoard = renderTeamBoard;
  root.renderTeamEmpty = (title, hint, document) => emptyState(document || root.document, title, hint);
})(typeof window !== 'undefined' ? window : globalThis);
