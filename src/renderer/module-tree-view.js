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
    item.setAttribute('data-k', 'mod:' + (mod.id || mod.title || ''));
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
    wrap.setAttribute('data-k', 'mod-tree');
    const rootCard = el(doc, 'div', 'mod-root');
    rootCard.setAttribute('data-k', 'mod-root');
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
        group.setAttribute('data-k', 'goal:' + (child.id || child.title || ''));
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

  // 头像显示尺寸（CSS px）→ 交给 portrait-tier 挑档。18/26/44px 在 1–2x 屏上都落 128 档，
  // 不再每次解码 1254² 的原图。
  const AVATAR_PX = { 'tb-avatar-lg': 44, 'tb-avatar-sm': 26, 'tb-avatar-xs': 18 };

  function tierApi() {
    const api = (typeof window !== 'undefined' && window.PortraitTier) || root.PortraitTier || null;
    return api && typeof api.portraitTierUrl === 'function' ? api : null;
  }

  function devicePixelRatio() {
    const value = (typeof window !== 'undefined' && window.devicePixelRatio) || root.devicePixelRatio;
    return Number.isFinite(value) && value > 0 ? value : 1;
  }

  function characterUrl(character, displayPx, customImages) {
    // 未知角色不借用 Claude 立绘：没有对应文件就只显示首字母/问号；加载失败同样回落。
    const id = String(character || '').toLowerCase();
    const file = CHARS[id] || (/^[a-z0-9_-]+$/i.test(id) ? id : '');
    if (!file) return '';
    const base = assetsDir();
    if (!base) return '';
    const url = 'file:///' + encodeURI((base + '/characters/' + file + '.png').replace(/^\/+/, ''));
    const api = tierApi();
    // 没有分档解析器、或拿不准尺寸时原样用原图；自定义用户头像由解析器原样返回。
    if (!api || !displayPx) return url;
    return api.portraitTierUrl({ file: url, displayPx, dpr: devicePixelRatio(), customImages });
  }

  function avatar(doc, character, className, options) {
    const opts = options || {};
    const box = el(doc, 'span', 'tb-avatar ' + (className || ''));
    if (opts.key) box.setAttribute('data-k', opts.key);
    const url = characterUrl(character, AVATAR_PX[className], opts.customImages);
    const fallback = el(doc, 'i', 'tb-avatar-fallback', (String(character || '?').charAt(0) || '?').toUpperCase());
    fallback.setAttribute('data-k', 'fb');
    if (url) {
      const img = doc.createElement('img');
      img.setAttribute('data-k', 'img');
      img.alt = '';
      img.decoding = 'async';
      // T-088：增量同步走 deferImages——地址先挂 data-src，等节点真的进了文档再由
      // hydrateImages 赋 src。游离 <img> 一旦有 src，Chromium 照样拉取并解码，而它随后
      // 会被 diff 丢掉，那批解码完全是浪费。
      if (opts.deferImages) img.setAttribute('data-src', url);
      else img.src = url;
      img.addEventListener('error', () => { img.hidden = true; fallback.hidden = false; });
      box.append(img);
    }
    fallback.hidden = !!url;
    box.append(fallback);
    return box;
  }

  function hero(doc, board) {
    const progress = board.progress || {};
    const section = el(doc, 'section', 'tb-hero');
    section.setAttribute('data-k', 'hero');
    const top = el(doc, 'div', 'tb-hero-top');
    top.append(el(doc, 'span', 'tb-kicker', '协作进度'));
    top.append(el(doc, 'span', 'tb-count', '已完成 ' + (progress.done || 0) + '/' + (progress.total || 0)));
    section.append(top);
    section.append(el(doc, 'h1', 'tb-goal', board.goal || '项目目标'));
    const bits = [];
    if (progress.total) {
      bits.push(progress.remaining > 0 ? '还剩 ' + progress.remaining + ' 项' : '全部完成');
      bits.push('运行中 ' + (progress.activeWorkers || 0));
      if (progress.awaitingReview) bits.push('待验收 ' + progress.awaitingReview);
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

  function relay(doc, worker, options) {
    const box = el(doc, 'div', 'tb-relay');
    box.setAttribute('data-k', 'relay');
    box.append(el(doc, 'span', 'tb-relay-label', '改派接力'));
    const line = el(doc, 'span', 'tb-relay-line');
    worker.history.forEach((item, index) => {
      if (index) {
        const arrow = el(doc, 'span', 'tb-relay-arrow', '→');
        arrow.setAttribute('data-k', 'arrow:' + index);
        line.append(arrow);
      }
      line.append(avatar(doc, item.character, 'tb-avatar-xs', { key: 'relay-av:' + index, customImages: options && options.customImages, deferImages: options && options.deferImages }));
      const name = el(doc, 'span', 'tb-relay-name', item.label);
      name.setAttribute('data-k', 'relay-name:' + index);
      line.append(name);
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
    card.setAttribute('data-k', 'worker:' + worker.title);
    // T-088：卡片不再是 role="button"。卡内还有「打开日志」「工作树」两个 <button>，
    // 交互内容嵌在 role="button" 里是非法 ARIA；而且整块点击与「工作树」按钮指向同一个
    // cwd，同一动作不该有两个入口。现在打开动作只由卡内按钮提供（命中区明确、键盘可达），
    // 卡片本身是普通容器，aria-label 留下来给这组动作当分组名。
    card.setAttribute('aria-label', '打开「' + worker.title + '」的日志或工作树');
    const head = el(doc, 'div', 'tb-card-head');
    head.setAttribute('data-k', 'head');
    head.append(avatar(doc, worker.character, 'tb-avatar-lg', { key: 'av', customImages: options && options.customImages, deferImages: options && options.deferImages }));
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
    if (worker.rerouted && worker.history.length > 1) main.append(relay(doc, worker, options));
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

  function barrierSection(doc, barrier, projectRoot, options) {
    const section = el(doc, 'section', 'tb-barrier');
    section.setAttribute('data-k', 'barrier');
    section.setAttribute('role', 'region');
    section.setAttribute('aria-label', '待你确认');
    const head = el(doc, 'div', 'tb-barrier-head');
    head.setAttribute('data-k', 'head');
    head.append(el(doc, 'b', 'tb-barrier-title', barrier.headline || '待你拍板'));
    if (barrier.bufferedCount > 0) {
      head.append(el(doc, 'span', 'tb-barrier-badge', '后台更新 ' + barrier.bufferedCount + ' 条'));
    }
    section.append(head);
    const list = el(doc, 'ul', 'tb-barrier-list');
    list.setAttribute('data-k', 'list');
    const items = Array.isArray(barrier.items) ? barrier.items : [];
    items.forEach((item, index) => {
      const row = el(doc, 'li', 'tb-barrier-item');
      row.setAttribute('data-k', 'ask:' + index + ':' + item.title);
      row.append(el(doc, 'span', 'tb-barrier-kind', item.kindLabel || '待拍板'));
      const text = item.question ? item.title + ' — ' + item.question : item.title;
      row.append(el(doc, 'span', 'tb-barrier-text', text));
      list.append(row);
    });
    section.append(list);
    if (projectRoot && options?.onOpen) {
      const open = actionButton(doc, '打开管理员会话', () => options.onOpen('manager', projectRoot));
      open.setAttribute('data-k', 'manager:' + projectRoot);
      section.append(open);
    }
    return section;
  }

  function workerSection(doc, title, workers, options, key) {
    const section = el(doc, 'section', 'tb-section');
    section.setAttribute('data-k', key || 'section:' + title);
    const heading = el(doc, 'h2', 'tb-h2', title + ' · ' + workers.length);
    heading.setAttribute('data-k', 'h2');
    section.append(heading);
    const list = el(doc, 'div', 'tb-list');
    for (const worker of workers) list.append(workerCard(doc, worker, options));
    section.append(list);
    return section;
  }

  function costLabel(host) {
    if (host.free) return '免费';
    if (host.costCny === null || host.costCny === undefined) return '';
    if (host.costCny > 0) return '约 ¥' + host.costCny.toFixed(2);
    return '订阅内';
  }

  function quotaSection(doc, hosts, options) {
    const section = el(doc, 'section', 'tb-section tb-quota');
    section.setAttribute('data-k', 'quota');
    const heading = el(doc, 'h2', 'tb-h2', 'AI 额度与花费');
    heading.setAttribute('data-k', 'h2');
    section.append(heading);
    for (const host of hosts) {
      const row = el(doc, 'div', 'tb-host tb-q-' + host.state);
      row.setAttribute('data-k', 'host:' + host.host);
      row.append(avatar(doc, host.character, 'tb-avatar-sm', { key: 'av', customImages: options && options.customImages, deferImages: options && options.deferImages }));
      const main = el(doc, 'div', 'tb-host-main');
      const line = el(doc, 'div', 'tb-host-line');
      line.append(el(doc, 'b', 'tb-host-name', host.label || host.host || '未知工具'));
      if (host.model) line.append(el(doc, 'span', 'tb-host-model', host.model));
      const cost = costLabel(host);
      if (cost) line.append(el(doc, 'span', 'tb-host-cost', cost));
      main.append(line);
      if (host.state !== 'unknown' && Number.isFinite(host.percent)) {
        const track = el(doc, 'div', 'tb-qbar');
        const fill = el(doc, 'i', 'tb-qbar-fill');
        fill.style.setProperty('--tb-q', host.percent + '%');
        track.append(fill);
        main.append(track);
      }
      if (host.note && host.state !== 'unknown') main.append(el(doc, 'p', 'tb-host-note', host.note));
      row.append(main);
      if (host.state !== 'unknown') {
        const percent = Number.isFinite(host.percent) && host.state !== 'exhausted' ? ' ' + host.percent + '%' : '';
        row.append(el(doc, 'span', 'tb-qstate', host.stateLabel + percent));
      }
      section.append(row);
    }
    return section;
  }

  function moduleDetails(doc, project) {
    const details = el(doc, 'details', 'tb-modules');
    details.setAttribute('data-k', 'modules');
    const summary = el(doc, 'summary', 'tb-modules-summary');
    summary.setAttribute('data-k', 'summary');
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
    box.setAttribute('data-k', 'empty');
    box.append(el(doc, 'b', 'tb-empty-title', title));
    box.append(el(doc, 'p', 'tb-empty-hint', hint));
    return box;
  }

  function renderTeamBoard(project, document, options) {
    const doc = document || root.document;
    const board = project && project.teamboard;
    const wrap = el(doc, 'div', 'tb-board');
    wrap.setAttribute('data-k', 'board');
    if (!board) {
      wrap.append(emptyState(doc, '暂时读不到协作看板', '请稍后刷新，或确认项目目录里的团队控制面可用。'));
      if (project && project.moduleTree) wrap.append(moduleDetails(doc, project));
      return wrap;
    }
    wrap.append(hero(doc, board));
    if (board.barrier && board.barrier.active) {
      wrap.append(barrierSection(doc, board.barrier, project.root, options));
    }
    const workers = Array.isArray(board.workers) ? board.workers : [];
    const working = [], waiting = [], other = [];
    for (const worker of workers) {
      if (worker.heartbeat.tone === 'review') waiting.push(worker);
      else if (worker.working) working.push(worker);
      else other.push(worker);
    }
    if (working.length) wrap.append(workerSection(doc, '正在干活', working, options, 'sec:working'));
    else if (!waiting.length && !other.length) {
      wrap.append(emptyState(doc, '现在没有 AI 在干活', '派工后，这里会出现角色头像、最新进展和心跳。'));
    }
    if (waiting.length) wrap.append(workerSection(doc, '等待验收', waiting, options, 'sec:waiting'));
    if (other.length) wrap.append(workerSection(doc, '其他任务', other, options, 'sec:other'));
    const hosts = (Array.isArray(board.hosts) ? board.hosts : []).filter(h => h.state !== 'unknown' || h.free || Number.isFinite(h.costCny));
    if (hosts.length) wrap.append(quotaSection(doc, hosts, options));
    if (project && project.moduleTree) wrap.append(moduleDetails(doc, project));
    return wrap;
  }

  root.renderTeamBoard = renderTeamBoard;
  root.renderTeamEmpty = (title, hint, document) => emptyState(document || root.document, title, hint);

  // ---------- 增量同步（T-072：轮询不再整树重建；T-088：数据没变就整块跳过） ----------
  // 数据没变时 syncTeamBoard 直接返回 'skipped'，不建 DOM、不 diff。
  // 数据变了才用 renderTeamBoard 生成「目标树」，并把它和宿主里现有的树按 data-k
  // 逐节点对齐：没变的节点原地保留（<details> 展开态、键盘焦点、hover、文本选区、
  // 已解码的 <img> 都不动），只有真正变了的字段才写回去。
  // 目标树里的头像一律先挂 data-src，等节点真的进了文档再由 hydrateImages 赋 src，
  // 所以游离 <img> 不会再触发拉取与解码。
  const ELEMENT_NODE = 1;
  const TEXT_NODE = 3;

  function attrList(node) {
    const list = node && node.attributes;
    if (!list || typeof list.length !== 'number') return [];
    const out = [];
    for (let i = 0; i < list.length; i += 1) {
      const item = list[i];
      if (item && item.name) out.push([item.name, item.value]);
    }
    return out;
  }

  // 只补差异。`open`（<details> 展开态）永远不覆盖——那是用户的状态；未变化的属性
  // 不重设，避免 <img> 被重新赋同一个 src 触发重新解码。
  function styleEntries(node) {
    const css = (node && node.style && node.style.cssText) || '';
    const out = new Map();
    for (const part of String(css).split(';')) {
      const at = part.indexOf(':');
      if (at <= 0) continue;
      out.set(part.slice(0, at).trim(), part.slice(at + 1).trim());
    }
    return out;
  }

  // T-088：不再整体替换 style.cssText（那会把没变的自定义属性也重写一遍）。
  // 只写真正变了的属性；next 里已经没有的属性清掉。
  function patchStyle(prev, next) {
    const prevStyle = prev && prev.style;
    const nextStyle = next && next.style;
    if (!prevStyle || !nextStyle || typeof prevStyle.setProperty !== 'function') {
      const nextCss = (nextStyle && nextStyle.cssText) || '';
      const prevCss = (prevStyle && prevStyle.cssText) || '';
      if (prevStyle && nextCss !== prevCss) prevStyle.cssText = nextCss;
      return;
    }
    const nextEntries = styleEntries(next);
    const prevEntries = styleEntries(prev);
    for (const [name, value] of nextEntries) {
      if (prevEntries.get(name) === value) continue;
      prevStyle.setProperty(name, value);
    }
    for (const name of prevEntries.keys()) {
      if (nextEntries.has(name)) continue;
      if (typeof prevStyle.removeProperty === 'function') prevStyle.removeProperty(name);
      else prevStyle.setProperty(name, '');
    }
  }

  function patchAttrs(prev, next) {
    if (prev.className !== next.className) prev.className = next.className;
    for (const [name, value] of attrList(next)) {
      if (name === 'class' || name === 'open' || name === 'style') continue;
      if (name === 'data-src') {
        // 延迟头像：地址没变就什么都不做（已经解码好的 <img> 原地保留）；
        // 变了才挂上新的 data-src，交给 hydrateImages 在文档里赋 src。
        if (prev.getAttribute('src') === value) continue;
        prev.setAttribute('data-src', value);
        if (prev.hidden) prev.hidden = false;
        continue;
      }
      if (prev.getAttribute(name) === value) continue;
      prev.setAttribute(name, value);
    }
    patchStyle(prev, next);
  }

  function nodeKey(node) {
    return node && node.nodeType === ELEMENT_NODE ? (node.getAttribute('data-k') || '') : '';
  }

  function patchNode(prev, next) {
    if (prev.nodeType === TEXT_NODE || next.nodeType === TEXT_NODE) {
      if (prev.nodeValue !== next.nodeValue) prev.nodeValue = next.nodeValue;
      return;
    }
    patchAttrs(prev, next);
    syncChildren(prev, next);
  }

  function syncChildren(prev, next) {
    const prevKids = Array.prototype.slice.call(prev.childNodes || []);
    const nextKids = Array.prototype.slice.call(next.childNodes || []);
    const pool = new Map();
    for (const kid of prevKids) {
      const key = nodeKey(kid);
      if (key && !pool.has(key)) pool.set(key, kid);
    }
    const taken = new Set();
    const plan = nextKids.map((want, index) => {
      const key = nodeKey(want);
      let hit = null;
      if (key) {
        const candidate = pool.get(key);
        if (candidate && candidate.tagName === want.tagName) hit = candidate;
      } else {
        const candidate = prevKids[index];
        if (candidate && !nodeKey(candidate) && candidate.nodeType === want.nodeType
          && (want.nodeType === TEXT_NODE || candidate.tagName === want.tagName)) hit = candidate;
      }
      if (hit && taken.has(hit)) hit = null;
      if (hit) taken.add(hit);
      return { node: hit || want, next: want };
    });
    const keep = new Set(plan.map((item) => item.node));
    for (const kid of prevKids) if (!keep.has(kid)) prev.removeChild(kid);
    let ref = prev.firstChild;
    for (const item of plan) {
      if (item.node === ref) ref = ref.nextSibling;
      else prev.insertBefore(item.node, ref);
      if (item.node !== item.next) patchNode(item.node, item.next);
    }
  }

  /**
   * 给已经进了文档的延迟头像赋 src（只在真正插入之后做，游离节点上永远不赋）。
   * @returns {number} 真正赋值的 <img> 个数
   */
  function hydrateImages(host) {
    const pending = [];
    const stack = host && host.childNodes ? Array.prototype.slice.call(host.childNodes) : [];
    while (stack.length) {
      const node = stack.pop();
      if (!node || node.nodeType !== ELEMENT_NODE) continue;
      if (node.tagName === 'IMG') {
        const url = node.getAttribute('data-src');
        if (url && node.getAttribute('src') !== url) pending.push(node);
      }
      const kids = node.childNodes;
      if (kids && kids.length) for (let i = 0; i < kids.length; i += 1) stack.push(kids[i]);
    }
    for (const img of pending) {
      img.src = img.getAttribute('data-src');
      img.removeAttribute('data-src');
    }
    return pending.length;
  }

  // 数据没变就整块跳过：不建 DOM、不 diff，也不为游离 <img> 触发拉取解码。
  const syncMemo = new WeakMap();

  // 签名只看「会画到屏幕上」的字段。真实 payload 里有两类每次读都变、画面却不变的字段
  // （实测 team status --json：47 个带 run 的 worker 两次读取 idleSec 全部不同）：
  // teamboard.generatedAt 每次都是新的时间戳；worker.run 的 running / idleSec / stale /
  // lastLine / tokensUsed 按当前时间递增。画面上的心跳用的是主进程已经算好的 heartbeat
  // 文案，run 里只画 log / cwd / changedFiles。只剔除这些确定不参与渲染的字段，其余一律
  // 入签名——漏掉一个画出来的字段会渲染过期内容，多签一个只是少跳过一次。
  function runInput(run) {
    if (!run || typeof run !== 'object') return run;
    const { running, idleSec, stale, lastLine, tokensUsed, phase, lastAction, ...rest } = run;
    return rest;
  }

  function boardInput(project, options) {
    const board = project && project.teamboard;
    const plain = board && typeof board === 'object'
      ? Object.assign({}, board, {
        generatedAt: undefined,
        workers: Array.isArray(board.workers)
          ? board.workers.map((worker) => (worker && typeof worker === 'object' ? Object.assign({}, worker, { run: runInput(worker.run) }) : worker))
          : board.workers,
      })
      : board;
    // goal / name 是模块根卡标题的回退；DPR 和资源目录决定头像取哪一档。
    return [plain, project && project.moduleTree, project && project.goal, project && project.name,
      devicePixelRatio(), assetsDir(), options && options.customImages ? options.customImages : null];
  }

  function boardSignature(project, options) {
    try {
      return JSON.stringify(boardInput(project, options));
    } catch (error) {
      return null;
    }
  }

  function renderDeferred(project, doc, options) {
    // 走 root 上的引用，测试才能用计数 spy 观察「到底有没有重建」。
    const render = typeof root.renderTeamBoard === 'function' ? root.renderTeamBoard : renderTeamBoard;
    return render(project, doc, Object.assign({}, options, { deferImages: true }));
  }

  /**
   * 把宿主里的看板刷到最新数据：数据没变整块跳过；结构没变就原地补丁，
   * 结构变了（空态 ↔ 看板）才整块换。
   * @returns {'skipped'|'patched'|'rebuilt'}
   */
  function syncTeamBoard(host, project, document, options) {
    const doc = document || root.document;
    const signature = boardSignature(project, options);
    const memo = host ? syncMemo.get(host) : null;
    if (memo && signature !== null && memo.signature === signature && memo.node && memo.node.parentNode === host) {
      return 'skipped';
    }
    const next = renderDeferred(project, doc, options);
    const kids = host && host.childNodes ? Array.prototype.slice.call(host.childNodes) : [];
    const current = kids.length === 1 ? kids[0] : null;
    let live;
    let result;
    if (current && current.nodeType === ELEMENT_NODE && next.nodeType === ELEMENT_NODE
      && current.tagName === next.tagName && current.className === next.className) {
      patchNode(current, next);
      live = current;
      result = 'patched';
    } else {
      host.replaceChildren(next);
      live = next;
      result = 'rebuilt';
    }
    hydrateImages(host);
    if (host) syncMemo.set(host, { signature, node: live });
    return result;
  }

  root.syncTeamBoard = syncTeamBoard;
})(typeof window !== 'undefined' ? window : globalThis);
