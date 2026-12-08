'use strict';
/*
 * 角色值守条渲染（charrail.html）。
 *
 * 只做表现：头像 + 四态环 + 工单 chip + 额度细环 + 单条会话气泡。
 * 数据、排序、去重都在主进程 src/main/charrail.js；这里不读文件、不发网络。
 */
(function () {
  // 没有桥就直接报错：静默 no-op 会让窗口永远隐藏（T-018 实机就吃过这个亏）。
  if (!window.charRail) {
    console.error('charrail bridge missing: preload did not expose window.charRail');
    throw new Error('charrail bridge missing');
  }
  const api = window.charRail;
  const rail = document.getElementById('rail');
  const row = document.getElementById('row');
  const bubbleBox = document.getElementById('bubbles');
  const listBox = document.getElementById('host-list');
  const tipBox = document.getElementById('tip');

  // 与 module-tree-view 的 CHARS 同口径：deepseek 的立绘文件叫 deepseek-classic.png。
  // 静态表只保留「文件名 ≠ 角色 id」的特例；其余角色按 id 解析，新增立绘不用再改这里。
  const FACE_FILE = {
    deepseek: 'deepseek-classic', dsh: 'deepseek-classic',
  };
  const assetsDir = (window.pet && window.pet.assetsDir ? window.pet.assetsDir : '').replace(/\\/g, '/');
  const warmedFaces = new Set();
  // 自定义立绘可能损坏或指向不可解码的文件；解码失败时退回包内同名立绘，
  // 两者都不可用才显示首字母，不能让一张坏图把可用立绘永久挡掉。
  function faceUrls(character) {
    const id = String(character || '').toLowerCase();
    // 主进程下发的 characterImages 是唯一权威：包含 asar 包内路径和用户自定义图。
    const mapped = model && model.characterImages
      ? (model.characterImages[id] || model.characterImages[character]) : '';
    const builtin = FACE_FILE[id] ? assetsDir + '/characters/' + FACE_FILE[id] + '.png'
      : (/^[a-z0-9_-]+$/i.test(id) ? assetsDir + '/characters/' + id + '.png' : '');
    return [mapped, builtin]
      .filter((file, index, list) => file && list.indexOf(file) === index)
      .map((file) => encodeURI('file:///' + String(file).replace(/^\/+/, '')));
  }
  // T-071：头像按需加载 —— 不再预解码 6.3MB 的原图（N 个 host × 6.3MB）。
  // 立绘由 <img> 自身在第一次真正渲染时按分档 URL 加载；这里只记账已经交给 <img> 的候选，
  // 供「src 未变就不重新赋值」的判断使用。
  function warmFaces(urls) {
    for (const url of urls || []) if (url) warmedFaces.add(url);
  }
  // T-071 头像分档：44px（召唤态 40px）@2x = 88 → 128 档。
  // 解析器是纯字符串函数：自定义用户图、非 png、已在 tiers/ 内、深层路径一律原样返回，绝不抛。
  // 注意：本段必须放在 warmFaces 之后 —— scripts/test-pet-visual.js 会把
  // 「const FACE_FILE = {」到「function warmFaces(」这一段单独抽进一个没有 PortraitTier 的 vm，
  // 那一段里只能有原图候选链。
  const tierApi = window.PortraitTier || null;
  const FACE_PX = 44;
  const FACE_PX_COMPACT = 40;
  function faceCandidates(character, displayPx) {
    const raw = faceUrls(character);
    if (!raw.length || !tierApi) return raw;
    const dpr = Number(window.devicePixelRatio) > 0 ? Number(window.devicePixelRatio) : 1;
    const tiered = raw.map((url) => tierApi.portraitTierUrl({ file: url, displayPx, dpr }));
    // 分档图排前、原图留在队尾：分档缺失或解码失败时还能退回原图，不会永久空白。
    return [...tiered, ...raw].filter((url, index, list) => url && list.indexOf(url) === index);
  }
  const initial = (label, character) => (String(label || character || '?').trim().charAt(0) || '?');

  let model = null;
  let bubble = null;
  let expanded = false;
  let compact = false;
  let rosterOpen = false;
  let currentActive = '';
  let selected = '';
  let collapseTimer = null;
  let lastHit = null;
  let lastKeepAt = 0;
  let listSignature = '';
  let listNatural = 0;
  let previewKey = '';
  let lastOverlayKey = '';

  // T-073：悬停卡/工单卡出现时，值守条自己的事件气泡也要让位并排队。
  function cardVisible() {
    return !tipBox.hidden || !listBox.hidden;
  }

  function overlaySnapshot() {
    return {
      tip: !tipBox.hidden,
      list: !listBox.hidden,
      // 只看真正渲染出来的事件泡：卡片期间即使模型里还有气泡也算不可见。
      event: !!(bubbleBox && bubbleBox.firstElementChild),
    };
  }

  function reportOverlay() {
    if (!api.overlay) return;
    const state = overlaySnapshot();
    const key = (state.tip ? '1' : '0') + (state.list ? '1' : '0') + (state.event ? '1' : '0');
    if (key === lastOverlayKey) return;
    lastOverlayKey = key;
    api.overlay(state);
  }

  function quotaTone(quota) {
    if (!quota) return 'unknown';
    if (quota.free && quota.percent === null) return 'unknown';
    return ['ok', 'low', 'exhausted'].includes(quota.state) ? quota.state : 'unknown';
  }

  function quotaText(quota) {
    if (!quota || (quota.state === 'unknown' && !quota.free)) return '';
    if (quota.state === 'exhausted') return '不可用';
    if (quota.amountLabel) return quota.amountLabel;
    if (quota.rateLabel) return quota.rateLabel;
    if (Number.isFinite(quota.percent)) return quota.percent + '%';
    if (quota.free) return '免费';
    return '';
  }

  // 观察时间超过 15 分钟就标出来：这是「最近一次看到」，不是保证此刻仍在用。
  function observedAge(at) {
    const ms = Date.parse(at);
    if (!Number.isFinite(ms)) return '';
    const age = Date.now() - ms;
    if (age < 15 * 60 * 1000) return '';
    if (age < 60 * 60 * 1000) return Math.max(1, Math.round(age / 60000)) + ' 分钟前观察';
    return Math.max(1, Math.round(age / 3600000)) + ' 小时前观察';
  }

  // 悬停卡：指针停留 160ms 才出现/换人，离开 260ms 后才收起；
  // 指针移到卡片上算继续停留。这样 4px 间隙和轻微抖动不会让卡片闪现。
  const TIP_SHOW_MS = 160;
  const TIP_HIDE_MS = 260;
  let pointerInside = false;
  let pinnedOrder = null;
  let pointerTip = '';
  let focusTip = '';
  let shownTip = '';
  let showTimer = null;
  let hideTimer = null;
  let tipLane = 0;
  let lastSizeKey = '';
  let enterTimer = null;

  function tipPart(tag, className, text) {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    return node;
  }

  // 官方 / API / 中转只做静态小徽标，不跑动画；open 宿主用中性的「通用」。
  const BADGE_LABEL = { official: '官方', api: 'API', relay: '中转', open: '通用' };
  function badgeNode(kind) {
    if (!kind || !BADGE_LABEL[kind]) return null;
    const node = tipPart('span', 'src-badge', BADGE_LABEL[kind]);
    node.dataset.kind = kind;
    return node;
  }

  // Harness / 模型 / 额度源一件事一行，但徽标各自标明来源，不能只写一个「额度源」。
  // T-078：harnessLabel / modelLabel 传空串表示标题里已经写了宿主名 / 模型名 ——
  // 这时对应的段就是重复信息，整段不渲染（标题不含时照旧保留）。
  function modelLine(harnessLabel, harnessKindValue, modelLabel, sourceLabel, sourceKind) {
    const line = tipPart('div', 'tip-model', '');
    if (harnessLabel) {
      line.append(document.createTextNode('Harness · ' + harnessLabel));
      const badge = badgeNode(harnessKindValue === 'exclusive' ? 'official' : (harnessKindValue ? 'open' : null));
      if (badge) line.append(badge);
    }
    if (modelLabel && modelLabel !== '未知') {
      line.append(document.createTextNode((line.textContent ? ' · ' : '') + '模型 ' + modelLabel));
    }
    if (sourceLabel) {
      line.append(document.createTextNode((line.textContent ? ' · ' : '') + '额度源 '));
      const badge = badgeNode(sourceKind);
      if (badge) line.append(badge);
      line.append(document.createTextNode((badge ? ' ' : '') + sourceLabel));
    }
    return line;
  }

  function tipQuota(entry) {
    const quota = entry.quota || {};
    if (quota.state === 'unknown' && !quota.free) return '';
    if (quota.state === 'exhausted') return '额度不可用';
    if (quota.amountLabel) return quota.amountLabel;
    if (Number.isFinite(quota.percent)) return '余量 ' + quota.percent + '%';
    return quota.free ? '免费' : '';
  }

  function tipNode(key) {
    return [...row.children].find((child) => child.dataset.tipKey === key) || null;
  }

  // 悬停/点击哪个宿主，主宠就临时换成那个宿主的角色；指针离开后恢复前台工具角色。
  // 预览跟悬停卡共用 160ms 出现 / 260ms 消失缓冲，切得过快或跨 4px 间隙都不会闪角色。
  function previewTarget(key) {
    const entry = key ? tipNode(key)?.tipEntry : null;
    if (!entry || !entry.character) return null;
    // cursor 只是「模型未知」的占位符，不是模型娘；不能拿它去借别家立绘。
    if (String(entry.character).toLowerCase() === 'cursor' && !entry.observedModel) return null;
    return { host: entry.host, character: entry.character, label: entry.label };
  }

  function syncPreview() {
    // 只跟已经出现的悬停卡或已选中的头像走：出现等 160ms、收起等 260ms 的节奏不另起一套。
    const next = previewTarget(shownTip || selected);
    const signature = next ? next.host + ':' + next.character : '';
    if (signature === previewKey) return;
    previewKey = signature;
    if (api.preview) api.preview(next);
  }

  // T-078：原始模型 id 与显示名重复时只留显示名。
  // 判断标准：两边都去掉大小写与分隔符后，如果原始 id 与显示名相同，或者只是互相多带了一截
  // 版本号/日期之类的尾巴（一方包含另一方），括号里的 id 就没有任何新信息，不渲染；
  // 只有 id 确实带来显示名之外的信息时才保留括号形式。
  function rawModelSuffix(rawId, displayLabel) {
    const norm = (text) => String(text || '').toLowerCase().replace(/[^0-9a-z\u4e00-\u9fa5]/g, '');
    const id = norm(rawId);
    const shown = norm(displayLabel);
    if (!id || !shown || id === shown || id.includes(shown) || shown.includes(id)) return '';
    return '（' + rawId + '）';
  }

  // T-078：标题（entry.label）里已经写了宿主名时，「Harness · <宿主>」前缀就是重复信息。
  function titleHasHost(entry) {
    const title = String(entry.label || '').toLowerCase();
    const host = String(entry.harnessLabel || entry.harness || entry.host || '').toLowerCase();
    return !!host && title.includes(host);
  }

  // T-078：「在干什么」的进度只拼条目里真实的计数；没有数字的段直接省略，
  // 绝不从项目名 / 会话名推测「在干活」。
  function progressText(entry) {
    const positive = (value) => (Number.isFinite(value) && value > 0 ? value : 0);
    const working = positive(entry.workingCount);
    const blocked = positive(entry.blockedCount);
    const pending = positive(entry.pendingCount) || positive(entry.confirmCount);
    const total = Number.isFinite(entry.count) && entry.count > 0 ? entry.count : 0;
    const parts = [];
    if (working > 1 || (working && (blocked || pending))) parts.push('进行中 ' + working);
    if (blocked) parts.push('卡住 ' + blocked);
    if (pending) parts.push('待验收 ' + pending);
    if (total && total !== working + blocked + pending) parts.push('共 ' + total);
    return parts.join(' · ');
  }

  // T-078：卡片里的可点行统一走既有 api.open；键盘可达（Enter / Space），
  // 并且不冒泡到卡片自己的点击处理，也不改变卡片的悬停/收起节奏。
  // T-090：可点行带一个稳定的 data-focus 键，卡片被重填后键盘焦点能找回同一行。
  function makeClickable(row, label, payload, focusKey) {
    row.classList.add('clickable');
    row.setAttribute('role', 'button');
    row.setAttribute('tabindex', '0');
    row.setAttribute('aria-label', label);
    if (focusKey) row.setAttribute('data-focus', focusKey);
    const open = (event) => {
      event.stopPropagation();
      api.open(payload);
    };
    row.addEventListener('click', open);
    row.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      open(event);
    });
    return row;
  }

  // 真实绑定工单号（T-123）；昵称 / UUID / 旧短缀一律不算票。
  function isBoundTicketId(id) {
    return /^T-\d+$/i.test(String(id || ''));
  }

  // T-078：「在干什么」一行 —— 用户最想先看到的信息，放在位置与时间之下、额度之上。
  // 有票写票号+标题并可点；无票管理会话蓝行只写「打开管理会话」，不回填昵称/工单/UUID。
  function workRow(entry) {
    const row = document.createElement('div');
    row.className = 'tip-work';
    const chip = entry.chip || null;
    const ticket = chip || (Array.isArray(entry.tickets) ? entry.tickets[0] : null) || null;
    const bound = !!(ticket && isBoundTicketId(ticket.id));
    if (bound) {
      const task = tipPart('div', 'tip-task', [ticket.id, ticket.title].filter(Boolean).join(' · '));
      watchTruncation(task, task.textContent, 'height');
      row.append(task);
    } else if (ticket && ticket.id) {
      row.append(tipPart('div', 'tip-task', '打开管理会话'));
    }
    const progress = progressText(entry);
    if (progress) row.append(tipPart('div', 'tip-progress', progress));
    if (!ticket || !ticket.id) return row;
    // chip 只有 id/source/title：泳道从 tickets 里同一张工单取，保证与工单卡的载荷一致。
    const original = (entry.tickets || []).find(item => item.id === ticket.id && item.source === ticket.source) || ticket;
    const lane = original.lane;
    const openLabel = bound
      ? ['打开工单 ' + ticket.id, ticket.title, progress].filter(Boolean).join(' · ')
      : '打开管理会话';
    return makeClickable(row, openLabel, {
      kind: 'item', id: ticket.id, source: ticket.source, host: original.host || entry.host,
      character: original.character || entry.character, lane, project: original.project || entry.project || '',
      sessionId: original.sessionId || entry.sessionId || '',
      parentSession: original.parentSession || entry.parentSession || '',
    }, 'work');
  }

  // T-078：位置与时间合成一行；「多久没动」只在这里出现一次（改动前「上次活动」与「最近活动」
  // 各渲染一遍同一个 recentActivityLabel）。有项目时这一行可点进项目面板。
  function whereRow(entry, text) {
    const row = tipPart('div', 'tip-meta tip-where', text);
    const project = String(entry.project || '');
    if (!project) return row;
    return makeClickable(row, '打开项目 ' + project, {
      kind: 'item', host: entry.host, character: entry.character, project,
    }, 'where');
  }

  function fillTip(node) {
    const entry = node.tipEntry;
    const header = tipPart('div', 'tip-head', '');
    if (entry) {
      header.append(
        tipPart('strong', 'tip-name', entry.label),
        tipPart('span', 'tip-status', entry.stateLabel),
      );
    } else {
      header.append(tipPart('strong', 'tip-name', node.getAttribute('aria-label') || '更多角色'));
    }
    tipBox.replaceChildren(header);
    tipBox.dataset.status = entry?.state || '';
    tipBox.dataset.recent = String(!!entry?.recentActivity);
    if (entry) {
      const harness = titleHasHost(entry) ? '' : (entry.harnessLabel || entry.harness || entry.label);
      const modelText = (entry.observedModelLabel !== '未知' && entry.observedModelLabel) || entry.observedModel || '';
      const rawModel = rawModelSuffix(entry.observedModel, modelText);
      const age = entry.observedModel ? observedAge(entry.observedAt) : '';
      const source = entry.quotaSourceLabel || entry.quotaSource || '';
      const session = entry.sessionLabel || entry.session || '';
      if (entry.external) {
        // 外部 Claude Code 会话：项目 / 标题 / 最近真人输入 / 真实工单关联分开写。
        tipBox.append(tipPart('div', 'tip-meta',
          ['Claude Code 外部会话', entry.externalProjectName || entry.project,
            entry.recentActivityLabel ? '最近输入 ' + entry.recentActivityLabel : '']
            .filter(Boolean).join(' · ')));
        for (const item of (entry.externalSessions || []).slice(0, 3)) {
          const task = tipPart('div', 'tip-task',
            [item.projectName || item.project, item.title,
              Number.isFinite(item.idleMinutes) ? item.idleMinutes + ' 分钟前' : ''].filter(Boolean).join(' · '));
          watchTruncation(task, task.textContent, 'height');
          tipBox.append(task);
        }
        if (entry.externalDegraded === 'large-transcript') {
          tipBox.append(tipPart('div', 'tip-meta', '大会话已降级读取'));
        } else if (entry.externalDegraded === 'tail-limited') {
          tipBox.append(tipPart('div', 'tip-meta', '尾部窗口没有真人输入'));
        }
        if (entry.linkedTicketCount) {
          tipBox.append(tipPart('div', 'tip-meta', '项目内工单 · '
            + (entry.linkedTickets || []).slice(0, 3).map((ticket) => ticket.id + '（' + ticket.status + '）').join(' · ')));
        }
      } else if (!entry.placeholder) {
        // T-078：四行左右 —— 身份（head）/ 位置与时间 / 在干什么 / 额度（details）。
        // 项目、工单号、标题、模型、额度源、额度这些关键字段都保留，只是不再各占一整行。
        const workTicket = entry.chip || (Array.isArray(entry.tickets) ? entry.tickets[0] : null);
        const activity = entry.recentActivityLabel || entry.lastActivityLabel || '';
        // 仅真实工单号与会话名相同时才省略；无票管理会话昵称留在灰行（项目 · 昵称 · 时间）。
        const sessionText = workTicket && isBoundTicketId(workTicket.id) && session === workTicket.id
          ? ''
          : session;
        const where = [entry.project, sessionText, activity ? '最近活动 ' + activity : ''].filter(Boolean).join(' · ');
        if (where) tipBox.append(whereRow(entry, where));
        if (workTicket) tipBox.append(workRow(entry));
        if (entry.reason && entry.reason !== (workTicket && workTicket.title)) {
          tipBox.append(tipPart('div', 'tip-reason', entry.reason));
        }
      }

      if (!entry.placeholder) {
        // Harness / 观察模型 / 额度源是三件事：不能把宿主默认模型当成当前模型，也不能拿额度源顶替。
        // 同一模型被多个 Harness 用时，合并卡里逐个列出，避免只看见其中一家的信息。
        // T-078：模型/额度源与额度数值并进同一个底部块，卡片不再为它们各占一整行。
        const details = tipPart('div', 'tip-details', '');
        const harnesses = Array.isArray(entry.harnesses) && entry.harnesses.length > 1 ? entry.harnesses : null;
        if (harnesses) {
          for (const item of harnesses) {
            details.append(modelLine(item.harnessLabel || item.host, item.harnessKind,
              item.observedModelLabel, item.quotaSourceLabel || item.quotaSource,
              item.quotaSourceKind));
          }
        } else {
          // T-078：标题里已经写了模型名时，「模型 X」这一段也是重复，只留额度源。
          const modelShown = String(entry.label || '').toLowerCase().includes(String(modelText).toLowerCase());
          const line = modelLine(harness, entry.harnessKind, modelShown ? '' : modelText + rawModel + (age ? ' · ' + age : ''),
            source, entry.quotaSourceKind);
          if (line.textContent) details.append(line);
        }
        const value = tipQuota(entry);
        if (value && (source || entry.quota?.free)) {
          const amount = tipPart('span', 'tip-quota', value);
          amount.dataset.tone = quotaTone(entry.quota);
          details.append(amount);
        }
        if (details.children.length) tipBox.append(details);
      }
    }
    row.querySelector('[aria-describedby="tip"]')?.removeAttribute('aria-describedby');
    node.setAttribute('aria-describedby', 'tip');
  }

  // 悬停卡的横向位置与车道高度：写回阶段用本轮量好的几何一次写完，不再自己读布局。
  // 返回 true 表示卡片车道变了 —— 条高要重新量。
  function positionTip(geo) {
    const g = geo && geo.tip;
    if (!g) return false;
    const left = Math.max(0, Math.min(g.center - g.width / 2, geo.box - g.width));
    setStyle(tipBox, '--tip-x', Math.round(left) + 'px');
    setStyle(tipBox, '--tail-x', Math.round(Math.max(10, Math.min(g.center - left, g.width - 10))) + 'px');
    // 卡片高度按需留出车道，之后只涨不缩：换人/收起不再反复 resize 窗口。
    const wrap = bubbleBox.parentElement;
    const need = g.height + 12;
    if (need <= tipLane) return false;
    tipLane = need;
    wrap.style.setProperty('--tip-lane', tipLane + 'px');
    return true;
  }

  // 写阶段：把卡片内容换成人对应的宿主，并显示出来。几何与尺寸上报交给 commit()。
  function applyTip(key) {
    const node = key ? tipNode(key) : null;
    if (!key || !node || rail.classList.contains('closing')) { clearTip(); return; }
    fillTip(node);
    tipBox.hidden = false;
    shownTip = key;
  }

  function showTip(key) {
    applyTip(key);
    commit();
  }

  // 写阶段：收起卡片并清掉驻留计时器。
  function clearTip() {
    clearTimeout(showTimer); showTimer = null;
    clearTimeout(hideTimer); hideTimer = null;
    if (shownTip) row.querySelector('[aria-describedby="tip"]')?.removeAttribute('aria-describedby');
    shownTip = '';
    if (tipBox.hidden) return;
    tipBox.hidden = true;
  }

  function hideTipNow() {
    clearTip();
    commit();
  }

  function scheduleHide() {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      hideTimer = null;
      if (!pointerTip && !focusTip) hideTipNow();
    }, TIP_HIDE_MS);
  }

  function requestTip(key) {
    if (pointerTip === key) return;
    pointerTip = key;
    clearTimeout(hideTimer); hideTimer = null;
    clearTimeout(showTimer); showTimer = null;
    if (key) {
      if (shownTip === key) return;
      if (!tipNode(key)) return;
      showTimer = setTimeout(() => {
        showTimer = null;
        if (pointerTip === key && tipNode(key)) showTip(key);
      }, TIP_SHOW_MS);
      return;
    }
    if (!focusTip) scheduleHide();
  }

  function holdTip() {
    // 指针在卡片上：把当前卡片当作仍在悬停，别因为离开头像就收起。
    clearTimeout(showTimer); showTimer = null;
    clearTimeout(hideTimer); hideTimer = null;
    if (shownTip) pointerTip = shownTip;
  }

  function bindTip(node, key, entry) {
    node.dataset.tipKey = key;
    node.tipEntry = entry;
    node.addEventListener('mouseenter', () => requestTip(key));
    // 不在这里立刻收起：跨过头像间 4px 间隙或轻微抖动时，
    // 由 document 级命中检测 + TIP_HIDE_MS 缓冲决定。
    node.addEventListener('focus', () => {
      if (node.matches(':focus-visible')) {
        focusTip = key;
        clearTimeout(hideTimer); hideTimer = null;
        showTip(key);
      }
    });
    node.addEventListener('blur', () => {
      if (focusTip === key) focusTip = '';
      if (pointerTip && tipNode(pointerTip)) {
        clearTimeout(hideTimer); hideTimer = null;
        showTip(pointerTip);
      } else {
        clearTimeout(showTimer); showTimer = null;
        scheduleHide();
      }
    });
  }

  // T-071 节点复用：create 只在条目真正新增时跑一次，之后轮询/点击只 patch 变化的字段。
  // 不 replaceChildren、不重建 <img>；src 未变就不重新赋值（重复赋同一个 src 也会重新解码并触发 load）。
  function setData(node, key, value) {
    if (node.dataset[key] !== value) node.dataset[key] = value;
  }

  function setText(node, text) {
    if (node.textContent !== text) node.textContent = text;
  }

  function setHidden(node, hidden) {
    if (node.hidden !== hidden) node.hidden = hidden;
  }

  // 值没变就不写：属性写入也算改动，会白白让本轮量好的布局作废。
  function setAttr(node, name, value) {
    if (node.getAttribute(name) !== value) node.setAttribute(name, value);
  }

  // 值没变就不写：样式/属性写入会让本轮已算好的布局失效，
  // 少写一次就少一次强制布局，测量批次才可能收敛成一次。
  function setStyle(node, name, value) {
    if (node.style.getPropertyValue(name) !== value) node.style.setProperty(name, value);
  }

  // T-090 截断提示：只有真的被 ellipsis / line-clamp 吃掉才给 title，否则满屏 tooltip。
  // 判定要读 scrollWidth / scrollHeight，所以登记下来交给本轮 measure() 统一量，量完再写 title。
  // 用 Map 记住仍在文档里的节点：文本没变但条宽变了（卡片换人、窗口变宽）时也要重新判定。
  const watched = new Map();
  function attached(node) {
    for (let cur = node; cur; cur = cur.parentElement) if (cur === rail) return true;
    return false;
  }
  function watchTruncation(node, text, mode) {
    if (!node) return;
    if (!text) { node.removeAttribute('title'); watched.delete(node); return; }
    watched.set(node, { text, mode: mode || 'width' });
  }

  function createHostNode(entry) {
    const node = document.createElement('button');
    node.type = 'button';
    node.className = 'host';
    node.dataset.host = entry.host;

    const ring = document.createElement('span');
    ring.className = 'ring';
    const img = document.createElement('img');
    img.className = 'face';
    img.alt = '';
    img.draggable = false;
    img.decoding = 'async';
    img.loading = 'eager';
    const mono = document.createElement('span');
    mono.className = 'mono';
    const badge = document.createElement('span');
    badge.className = 'badge';
    const extra = document.createElement('span');
    extra.className = 'extra';
    const free = document.createElement('span');
    free.className = 'free';
    free.textContent = '免费';
    ring.append(img, mono, badge, extra, free);

    const chip = document.createElement('span');
    chip.className = 'chip';
    const chipId = document.createElement('b');
    const chipText = document.createTextNode('');
    chip.append(chipId, chipText);

    const title = document.createElement('span');
    title.className = 'title';

    const quota = document.createElement('span');
    quota.className = 'quota';
    const fill = document.createElement('i');
    quota.append(fill);

    const qtext = document.createElement('span');
    qtext.className = 'qtext';

    node.append(ring, chip, title, quota, qtext);
    node.parts = { ring, img, mono, badge, extra, free, chip, chipId, chipText, title, quota, fill, qtext };
    // 头像候选链：faces[0] 是分档首选，解码失败时逐个回退，最后才落到首字母。
    node.face = { faces: [], index: 0, key: '' };

    // 不再「先显示首字母、等 load 再换图」：节点一建出来 <img> 就可见，轮询复用时更不会闪。
    // load / error 仍然必须留着 —— 解码失败要退回下一候选，全部失败才落回首字母。
    img.addEventListener('load', () => { img.hidden = false; delete node.dataset.mono; });
    img.addEventListener('error', () => {
      const face = node.face;
      const next = face.faces[face.index + 1];
      if (next) { face.index += 1; img.src = next; return; }
      img.hidden = true;
      node.dataset.mono = '1';
    });

    node.addEventListener('click', (event) => {
      // entry 跟着节点走：patch 之后点到的必须是最新的宿主数据，而不是建节点时的快照。
      const entry = node.tipEntry;
      if (!entry) return;
      event.stopPropagation();
      if (bubble && bubble.host !== entry.host) dismissBubble(true);
      if (compact) {
        // 召唤态点头像 = 切到该工具：主进程负责激活窗口/打开面板并让桌宠换角色。
        selected = entry.host;
        if (api.summon) api.summon();
        if (api.focus) api.focus({ host: entry.host, character: entry.character });
        render();
        return;
      }
      selected = selected === entry.host ? '' : entry.host;
      setExpanded(true);
      render();
    });
    bindTip(node, entry.host, entry);
    return node;
  }

  function patchHostNode(node, entry, index = 0) {
    const parts = node.parts;
    const className = 'host'
      + (selected === entry.host ? ' selected' : '')
      + (currentActive && entry.character === currentActive ? ' active' : '');
    if (node.className !== className) node.className = className;
    const order = String(index);
    if (node.style.getPropertyValue('--i') !== order) node.style.setProperty('--i', order);
    setData(node, 'host', entry.host);
    setData(node, 'state', entry.state);
    setData(node, 'character', entry.character);
    setData(node, 'recent', String(!!entry.recentActivity));
    setData(node, 'placeholder', String(!!entry.placeholder));
    const label = [entry.label, entry.stateLabel].filter(Boolean).join(' · ');
    if (node.getAttribute('aria-label') !== label) node.setAttribute('aria-label', label);
    node.tipEntry = entry;

    // 头像：候选链没变就完全不碰 src，也不碰 data-mono —— 轮询刷新时头像不闪。
    const faces = faceCandidates(entry.character, compact ? FACE_PX_COMPACT : FACE_PX);
    const face = node.face;
    const img = parts.img;
    const key = faces.join('\u0001');
    if (key !== face.key) {
      face.key = key;
      face.faces = faces;
      face.index = 0;
      if (faces.length) {
        delete node.dataset.mono;
        img.hidden = false;
        img.src = faces[0];
        warmFaces(faces);
      } else {
        img.hidden = true;
        node.dataset.mono = '1';
      }
    }
    setText(parts.mono, initial(entry.label, entry.character));

    const badgeText = entry.pendingCount > 0 ? (entry.pendingCount > 9 ? '9+' : String(entry.pendingCount))
      : (entry.blockedCount > 0 ? '!' : '');
    setText(parts.badge, badgeText);
    setHidden(parts.badge, !badgeText);

    const extraText = entry.extra > 0 ? '+' + entry.extra : '';
    setText(parts.extra, extraText);
    setHidden(parts.extra, !extraText);

    setHidden(parts.free, !(entry.quota && entry.quota.free));

    setText(parts.chipId, entry.chip ? entry.chip.id : '');
    const chipText = entry.chip ? '' : (entry.external ? 'Claude Code'
      : (entry.quota?.observedModel ? (entry.quota.modelLabel || entry.quota.observedModel) : entry.stateLabel));
    if (parts.chipText.data !== chipText) parts.chipText.data = chipText;

    const titleText = entry.chip ? entry.chip.title : (entry.external ? entry.externalTitle : '');
    setText(parts.title, titleText);
    setHidden(parts.title, !titleText);
    // 工单号胶囊与标题都是 nowrap + ellipsis：真被截断时补 title，未截断不给。
    watchTruncation(parts.chip, parts.chip.textContent);
    watchTruncation(parts.title, titleText);

    setData(parts.quota, 'quota', quotaTone(entry.quota));
    const percent = entry.quota && Number.isFinite(entry.quota.percent)
      ? Math.max(0, Math.min(100, entry.quota.percent)) : 0;
    const width = percent + '%';
    if (parts.fill.style.width !== width) parts.fill.style.width = width;
    setHidden(parts.quota, !Number.isFinite(entry.quota?.percent) || quotaTone(entry.quota) === 'unknown');

    const text = quotaText(entry.quota);
    setText(parts.qtext, text);
    setHidden(parts.qtext, !text);
    return node;
  }

  // +N 展开/收起控件（T-065）：同样复用节点，只 patch 文案与无障碍属性。
  function createMoreNode() {
    const button = document.createElement('button');
    button.className = 'more';
    button.type = 'button';
    const pill = document.createElement('span');
    pill.className = 'more-pill';
    pill.setAttribute('aria-hidden', 'true');
    button.append(pill);
    bindTip(button, '+more');
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      pinnedOrder = null;
      if (compact) {
        rosterOpen = !rosterOpen;
        rail.classList.toggle('roster-open', rosterOpen);
        if (api.summon) api.summon();
      } else {
        setExpanded(!expanded);
      }
      render();
    });
    button.morePill = pill;
    return button;
  }

  function patchMoreNode(button, isOpen, more) {
    const pill = button.morePill;
    if (pill.textContent !== (isOpen ? '' : '+' + more)) pill.textContent = isOpen ? '' : '+' + more;
    if (button.getAttribute('aria-expanded') !== String(isOpen)) button.setAttribute('aria-expanded', String(isOpen));
    if (button.getAttribute('aria-label') !== (isOpen ? '收起角色列表' : '展开其余 ' + more + ' 个角色')) {
      button.setAttribute('aria-label', isOpen ? '收起角色列表' : '展开其余 ' + more + ' 个角色');
    }
    return button;
  }

  function renderRow() {
    if (!model) { row.replaceChildren(); return; }
    let hosts = compact
      ? (rosterOpen ? (model.roster || []) : (model.relevant || model.roster || []))
      : (expanded ? model.expanded : model.collapsed);
    if (pinnedOrder && hosts.length) {
      const all = compact ? model.roster : model.entries;
      const available = new Map((all?.length ? all : hosts).map((entry) => [entry.host, entry]));
      const pinned = new Set(pinnedOrder);
      // 停止的执行者立即失去头像和点击目标，空位在指针离开后收回。
      hosts = [...pinnedOrder.map((host) => available.get(host) || null),
        ...hosts.filter((entry) => !pinned.has(entry.host))];
    }
    const more = compact ? (model.relevantMore ?? model.rosterMore ?? 0) : model.more.collapsed;
    const isOpen = compact ? rosterOpen : expanded;

    // 按 entry.host 复用既有节点：轮询/点击后只 patch 变化的字段，不整行重建。
    const existing = new Map();
    for (const child of [...row.children]) {
      if (child.dataset.host) existing.set(child.dataset.host, child);
    }
    const wanted = [];
    hosts.forEach((entry, index) => {
      if (!entry) {
        const gap = row.children[index]?.classList.contains('host-gap') ? row.children[index] : document.createElement('span');
        gap.className = 'host-gap';
        gap.setAttribute('aria-hidden', 'true');
        wanted.push(gap);
        return;
      }
      const node = existing.get(entry.host) || createHostNode(entry);
      patchHostNode(node, entry, index);
      wanted.push(node);
    });
    if (more > 0 || (compact && rosterOpen)) {
      const button = row.querySelector('.more') || createMoreNode();
      patchMoreNode(button, isOpen, more);
      wanted.push(button);
    }
    // 只在顺序真的变了才移动节点：移动会丢 hover 与 :focus-visible，身份不变时零 DOM 变更。
    const keep = new Set(wanted);
    for (const child of [...row.children]) if (!keep.has(child)) child.remove();
    let cursor = row.firstElementChild;
    for (const node of wanted) {
      if (node === cursor) { cursor = cursor.nextElementSibling; continue; }
      row.insertBefore(node, cursor);
    }
  }

  function displayedEntries() {
    return [...row.children].map((child) => child.tipEntry).filter(Boolean);
  }

  // 写回阶段：车道高度按本轮量到的卡片高度写回（卡片收起时撤掉）。
  // 返回 true 表示车道高度变了 —— 条高要重新量。
  function updateListLane(geo) {
    const wrap = bubbleBox.parentElement;
    if (listBox.hidden || !geo || !geo.list) {
      if (!wrap.style.getPropertyValue('--list-space')) return false;
      wrap.style.removeProperty('--list-space');
      return true;
    }
    const space = Math.max(1, Math.round(geo.list.height)) + 12;
    const current = parseFloat(wrap.style.getPropertyValue('--list-space')) || 0;
    if (Math.abs(current - space) <= 1) return false;
    wrap.style.setProperty('--list-space', space + 'px');
    return true;
  }

  // 卡片宽度是 max-content；条的最小宽度要撑到刚好放得下卡片，白底才只包内容。
  // T-090：不再「摘 max-width → 读 → 恢复」自成一次强制布局 ——
  // 写阶段摘掉 max-width 只登记，measure() 顺手读到自然宽度，applyGeometry() 再恢复并撑条。
  // 只有卡片内容真的变了（changed）才走这一趟，轮询刷新不重复。
  let listNaturalPending = false;

  function reserveListWidth() {
    if (listBox.hidden) {
      if (rail.style.getPropertyValue('min-width')) rail.style.removeProperty('min-width');
      return;
    }
    // 本轮还没量到自然宽度：先不动 min-width，等 applyGeometry 用新值写。
    if (listNaturalPending) return;
    const width = Math.min(300, listNatural);
    // rail 左右各 6px padding。值没变就不重写：样式写入会让本轮量好的布局作废。
    if (rail.style.minWidth !== (width + 12) + 'px') rail.style.minWidth = (width + 12) + 'px';
  }

  // 写回阶段：恢复 CSS 的 max-width，并把条撑到本轮量到的自然宽度。
  // 返回 true 表示条宽可能变了，尺寸要重新上报。
  function finishListWidth(geo) {
    if (!listNaturalPending) return false;
    listNaturalPending = false;
    listBox.style.removeProperty('max-width');
    const g = geo && geo.list;
    if (!g) return false;
    listNatural = g.natural;
    reserveListWidth();
    // 自然宽度超过 300px 时，摘掉 max-width 量到的高度是「撑宽后」的高度；
    // 恢复上限后行数可能变多，补量一次真实高度（只有长文案会走到）。
    if (g.natural > 300) g.height = listBox.offsetHeight;
    return true;
  }

  // 写回阶段：与悬停卡/主泡同一套锚点（卡片中心对准头像圆环，越界时夹在车道内），
  // 几何来自本轮统一测量，不再自己读布局。
  function positionList(geo) {
    const g = geo && geo.list;
    if (listBox.hidden || !g) return;
    const center = g.center;
    const width = g.width;
    const left = Math.max(0, Math.min(center - width / 2, geo.box - width));
    setStyle(listBox, '--list-x', Math.round(left) + 'px');
    setStyle(listBox, '--list-tail-x', Math.round(Math.max(10, Math.min(center - left, width - 10))) + 'px');
  }

  function renderList() {
    const entry = selected
      ? displayedEntries().find((item) => item.host === selected)
      : null;
    const wrap = bubbleBox.parentElement;
    if (!entry || (!entry.tickets?.length && !entry.externalSessions?.length)) {
      // 选中的头像被收起/过滤掉时整张卡一起消失，不能留在原地悬空。
      if (!listBox.hidden) listBox.hidden = true;
      if (listBox.firstElementChild) listBox.replaceChildren();
      listSignature = '';
      listNatural = 0;
      listNaturalPending = false;
      if (listBox.style.getPropertyValue('max-width')) listBox.style.removeProperty('max-width');
      if (wrap.style.getPropertyValue('--list-space')) wrap.style.removeProperty('--list-space');
      setData(wrap, 'list', '0');
      if (rail.style.getPropertyValue('min-width')) rail.style.removeProperty('min-width');
      return;
    }
    const tickets = entry.tickets.slice(0, 4);
    const externalSessions = entry.external ? (entry.externalSessions || []).slice(0, 4) : [];
    const linkedTickets = entry.external ? (entry.linkedTickets || []).slice(0, 4) : [];
    const projectName = entry.project ?? model?.project?.name ?? '';
    // 项目来源：锁定后必须写明「已锁定」，自动模式写明「跟随最近输入」，
    // 避免单窗口内切项目时把刚打字的别的项目误当成正在看的项目。
    const projectMode = model && model.projectMode === 'locked' ? 'locked' : 'auto';
    const projectModeLabel = projectMode === 'locked' ? '已锁定' : '跟随最近输入';
    // 轮询重建行时不重造卡片：内容没变就复用旧节点，避免白底和文字在数据刷新时闪一下。
    const signature = [entry.host, entry.label, projectName, projectMode, tickets.map((ticket) =>
      [ticket.id, ticket.lane, ticket.title, ticket.worktree].join('\u0001')).join('\u0002'),
    externalSessions.map((session) => [session.project, session.title, session.active].join('\u0001')).join('\u0002'),
    linkedTickets.map((ticket) => [ticket.id, ticket.status].join('\u0001')).join('\u0002')].join('\u0003');
    const changed = signature !== listSignature;
    if (changed) {
      listSignature = signature;
      listBox.replaceChildren();
      // 多工具/多项目并行时，卡片标题必须带上宿主和项目，不能只写「N 张工单」。
      const who = document.createElement('div');
      who.className = 'who';
      if (entry.external) {
        who.textContent = [entry.label, (externalSessions[0] && (externalSessions[0].projectName || externalSessions[0].project)) || projectName,
          externalSessions.length + ' 个会话'].filter(Boolean).join(' · ');
      } else {
        who.textContent = [entry.label, projectName, entry.tickets.length + ' 张工单'].filter(Boolean).join(' · ');
      }
      // T-090：不再把宿主/项目在 title 里重打一遍。title 只补文本里没有的信息
      // （外部会话的项目路径），两者没有重复字段。
      const extraTitle = entry.externalProject && !who.textContent.includes(entry.externalProject)
        ? entry.externalProject : '';
      if (extraTitle) setAttr(who, 'title', extraTitle);
      if (who.textContent) who.append(' ');
      const mode = document.createElement('span');
      mode.className = 'project-mode';
      mode.dataset.mode = projectMode;
      mode.textContent = projectModeLabel;
      mode.title = projectMode === 'locked' ? '项目已锁定，不跟随最近输入' : '项目跟随最近真实输入自动切换';
      who.append(mode);
      listBox.append(who);
      for (const session of externalSessions) {
        const button = document.createElement('button');
        button.className = 'ticket session';
        button.type = 'button';
        button.dataset.host = entry.host;
        button.dataset.project = session.project || '';
        button.setAttribute('data-focus', 'session:' + (session.project || session.projectName || ''));
        const id = document.createElement('span');
        id.className = 'tid';
        id.textContent = session.projectName || 'Claude Code';
        const title = document.createElement('span');
        title.className = 'ttl';
        title.textContent = session.title;
        // 会话标题是 nowrap + ellipsis：真被截断时补 title，未截断不给。
        watchTruncation(title, session.title);
        const lane = document.createElement('span');
        lane.className = 'lane';
        lane.textContent = session.active ? '外部会话' : '已过期';
        button.append(id, title, lane);
        button.setAttribute('aria-label', [session.projectName, session.title,
          Number.isFinite(session.idleMinutes) ? session.idleMinutes + ' 分钟前' : '', 'Claude Code 外部会话']
          .filter(Boolean).join(' · '));
        button.addEventListener('click', (event) => {
          event.stopPropagation();
          api.open({ kind: 'external', project: session.project });
        });
        listBox.append(button);
      }
      if (linkedTickets.length) {
        const linked = document.createElement('div');
        linked.className = 'linked';
        linked.textContent = '项目内工单 · ' + linkedTickets
          .map((ticket) => ticket.id + '（' + ticket.status + '）').join(' · ');
        listBox.append(linked);
      }
      for (const ticket of tickets) {
        const button = document.createElement('button');
        button.className = 'ticket';
        button.type = 'button';
        button.dataset.lane = ticket.lane;
        button.dataset.host = ticket.host || entry.host;
        button.dataset.project = ticket.project || projectName;
        button.setAttribute('data-focus', 'ticket:' + [ticket.source, ticket.id].join(':'));
        const id = document.createElement('span');
        id.className = 'tid';
        id.textContent = ticket.id;
        const title = document.createElement('span');
        title.className = 'ttl';
        title.textContent = ticket.title;
        // 工单标题是 nowrap + ellipsis：真被截断时才补 title，未截断不给（否则满屏 tooltip）。
        watchTruncation(title, ticket.title);
        const lane = document.createElement('span');
        lane.className = 'lane';
        lane.textContent = ticket.laneLabel;
        button.append(id, title, lane);
        button.setAttribute('aria-label', [ticket.id, ticket.title, ticket.laneLabel, entry.label, projectName, ticket.worktree].filter(Boolean).join(' · '));
        button.addEventListener('click', (event) => {
          event.stopPropagation();
          api.open({
            kind: 'item', id: ticket.id, source: ticket.source, host: ticket.host || entry.host,
            character: ticket.character || entry.character, lane: ticket.lane, project: ticket.project || projectName,
            sessionId: ticket.sessionId || '',
            parentSession: ticket.parentSession || '',
          });
        });
        listBox.append(button);
      }
    }
    listBox.dataset.host = entry.host;
    listBox.dataset.project = projectName;
    listBox.setAttribute('aria-label', [entry.label, projectName].filter(Boolean).join(' · '));
    listBox.hidden = false;
    if (wrap.dataset.list !== '1') wrap.dataset.list = '1';
    if (changed) {
      // 写阶段只摘掉 max-width 并登记：自然宽度交给本轮 measure() 一起读，
      // 不再「摘 → 读 → 恢复」自成一次强制布局。
      listBox.style.setProperty('max-width', 'none');
      listNaturalPending = true;
    }
    reserveListWidth();
    // 卡片宽度跟着内容走，车道高度与横向位置由本轮统一测量后写回（applyGeometry）；
    // 工单卡也是让位触发源：卡片期间事件气泡不出，收起后由主进程补显（commit）。
  }

  function bubbleNode(message, anchor) {
    const node = document.createElement('button');
    node.type = 'button';
    node.className = 'bubble';
    node.dataset.key = message.key;
    node.dataset.host = message.host;
    node.setAttribute('data-focus', 'bubble');
    node.dataset.tone = message.kind === 'quota' ? 'quota' : message.kind === 'submitted' ? 'confirm' : 'blocked';
    const headline = document.createElement('span');
    headline.className = 'msg';
    headline.textContent = message.label || message.text;
    node.append(headline);
    if (message.title) {
      const detail = document.createElement('span');
      detail.className = 'detail';
      detail.textContent = message.title;
      // 详情行是 nowrap + ellipsis：真被截断时才补 title。
      watchTruncation(detail, message.title);
      node.append(detail);
    }
    // 气泡也带宿主/项目，避免多工具并行时分不清这条确认属于谁。
    const metaText = [message.hostLabel || message.host, message.projectName].filter(Boolean).join(' · ');
    if (metaText) {
      const meta = document.createElement('span');
      meta.className = 'meta';
      meta.textContent = metaText;
      node.append(meta);
    }
    node.setAttribute('aria-label', [anchor.getAttribute('aria-label')?.split(' · ')[0], headline.textContent, message.title, metaText, message.hint].filter(Boolean).join(' · '));
    node.addEventListener('click', (event) => {
      event.stopPropagation();
      api.open({
        kind: message.kind === 'quota' ? 'quota' : message.kind === 'submitted' ? 'acceptance' : 'item',
        project: message.project,
        id: message.itemId,
        source: message.source,
        host: message.host,
        character: message.character,
        lane: message.lane,
        providerId: message.providerId,
      });
      dismissBubble(true);
    });
    return node;
  }

  function anchorCenter(node) {
    const ring = node.querySelector('.ring');
    // offsetWidth/offsetLeft 不受头像的悬停、呼吸或入场动画影响。
    const avatarCenter = ring ? ring.offsetLeft + ring.offsetWidth / 2 : node.offsetWidth / 2;
    return row.offsetLeft + node.offsetLeft + avatarCenter - bubbleBox.parentElement.offsetLeft;
  }

  // 写阶段：只决定事件气泡出不出现（卡片期间不出，由主进程 deferred 保存）。
  // 位置、车道高度、让位上报与尺寸全部交给 commit()，这里不再读布局。
  function renderBubble() {
    // 卡片优先：事件气泡在悬停卡/工单卡期间不渲染，模型里的气泡由主进程 deferred 保存。
    if (!bubble || cardVisible()) {
      if (bubbleBox.firstElementChild) bubbleBox.replaceChildren();
      return;
    }
    const anchor = Array.from(row.querySelectorAll('.host')).find((node) => node.dataset.host === bubble.host);
    if (!anchor) {
      if (bubbleBox.firstElementChild) bubbleBox.replaceChildren();
      return;
    }
    let node = bubbleBox.firstElementChild;
    if (node?.dataset.key !== bubble.key) {
      node = bubbleNode(bubble, anchor);
      bubbleBox.replaceChildren(node);
    }
  }

  // 写回阶段：主泡的横向位置与车道高度（主泡在下、头像卡在上，各占一层）。
  // 返回 true 表示车道高度变了 —— 条高要重新量。
  function positionBubble(geo) {
    const wrap = bubbleBox.parentElement;
    const g = geo && geo.bubble;
    const node = bubbleBox.firstElementChild;
    if (!g || !node) {
      if (!wrap.style.getPropertyValue('--bubble-space')) return false;
      wrap.style.removeProperty('--bubble-space');
      return true;
    }
    const left = Math.max(0, Math.min(g.center - g.width / 2, geo.box - g.width));
    setStyle(node, '--bubble-x', Math.round(left) + 'px');
    setStyle(node, '--tail-x', Math.round(Math.max(10, Math.min(g.center - left, g.width - 10))) + 'px');
    const space = Math.max(1, Math.round(g.height)) + 11;
    const current = parseFloat(wrap.style.getPropertyValue('--bubble-space')) || 0;
    if (Math.abs(current - space) <= 1) return false;
    wrap.style.setProperty('--bubble-space', space + 'px');
    return true;
  }

  // T-090 统一测量：写阶段结束后一次读完本轮需要的全部几何（含条自身的尺寸）。
  // 改动前是「写 → 读 → 写 → 读」交替（measureListNatural / updateListLane / positionList /
  // renderBubble / resizeNow 各读一次），每次 render 因此产生 3 次强制布局。
  function measure() {
    const geo = {
      rail: { width: rail.offsetWidth, height: rail.offsetHeight },
      box: bubbleBox.offsetWidth,
      list: null, bubble: null, tip: null, texts: [],
    };
    const listNode = listBox.hidden ? null
      : (selected ? [...row.children].find((child) => child.dataset.host === selected) : null);
    if (listNode) {
      // 本轮摘掉 max-width 时读到的是内容自然宽度；展示宽度仍受 CSS 的 300px 上限约束
      // （条的最小宽度已经按自然宽度预留，100% 这一半不会再夹）。
      const raw = listBox.offsetWidth;
      geo.list = {
        anchor: listNode, center: anchorCenter(listNode),
        natural: listNaturalPending ? raw : listNatural,
        width: listNaturalPending ? Math.min(300, raw) : raw,
        height: listBox.offsetHeight,
      };
    }
    const bubbleNode = bubbleBox.firstElementChild;
    if (bubble && bubbleNode) {
      const anchor = Array.from(row.querySelectorAll('.host')).find((node) => node.dataset.host === bubble.host);
      if (anchor) geo.bubble = { center: anchorCenter(anchor), width: bubbleNode.offsetWidth, height: bubbleNode.offsetHeight };
    }
    const tipAnchor = shownTip && !tipBox.hidden ? tipNode(shownTip) : null;
    if (tipAnchor) {
      geo.tip = { center: anchorCenter(tipAnchor), width: tipBox.offsetWidth, height: tipBox.offsetHeight };
    }
    // 截断判定也在同一批里读：只有真的被 ellipsis / line-clamp 吃掉才补 title。
    for (const [node, item] of watched) {
      if (!attached(node)) { watched.delete(node); continue; }
      const clipped = tipBox.hidden && (item.mode === 'height'
        ? node.scrollHeight > node.clientHeight + 1
        : node.scrollWidth > node.clientWidth + 1);
      geo.texts.push({ node, text: item.text, clipped });
    }
    return geo;
  }

  // 写回阶段：把量好的几何一次写回去（位置 / 车道 / 截断 title）。
  // 返回 true 表示条的外框尺寸可能变了（条宽或车道高度），尺寸要重新量。
  function applyGeometry(geo) {
    const wrap = bubbleBox.parentElement;
    let sized = finishListWidth(geo);
    positionList(geo);
    if (updateListLane(geo)) sized = true;
    if (positionBubble(geo)) sized = true;
    if (positionTip(geo)) sized = true;
    setData(wrap, 'stacked', geo.bubble ? '1' : '0');
    for (const item of geo.texts) {
      if (item.clipped) setAttr(item.node, 'title', item.text);
      else if (item.node.getAttribute('title')) item.node.removeAttribute('title');
    }
    return sized;
  }

  // T-090 一次提交：写阶段收尾 → 一次测量 → 一次写回 → 一次尺寸上报。
  // 改动前 render() 会把 renderBubble / resizeNow / reportOverlay 各跑两到三遍。
  function commit() {
    // 事件气泡的显隐也是本轮写阶段的一部分（卡片期间让位，收起后由主进程补显）。
    renderBubble();
    reportOverlay();
    const geo = measure();
    // 车道/条宽真的变了才需要写完再量一次；否则直接用本轮量到的尺寸上报，
    // 不为一个没变的数字再强制一次布局。
    if (applyGeometry(geo)) resizeNow(geo);
    else reportSize(geo.rail.width, geo.rail.height);
    syncPreview();
  }

  let dismissedKey = '';
  let expiryTimer;
  // 写阶段：把事件气泡收掉（到期 / 用户点掉 / 切角色）。
  function clearBubble() {
    clearTimeout(expiryTimer);
    bubble = null;
    if (bubbleBox.firstElementChild) bubbleBox.replaceChildren();
    const wrap = bubbleBox.parentElement;
    if (wrap.style.getPropertyValue('--bubble-space')) wrap.style.removeProperty('--bubble-space');
  }
  // userDismissed 只由用户点击触发：到期/切角色不算“用户收起”，
  // 否则卡片期间刚好到期的事件被主进程 deferred 后补显时会被同一个 key 永久压掉。
  function dismissBubble(userDismissed = false) {
    if (bubble && userDismissed) dismissedKey = bubble.key;
    clearBubble();
    if (shownTip) {
      const tip = tipNode(shownTip);
      if (tip) applyTip(shownTip);
    }
    commit();
  }

  function setExpanded(value) {
    if (expanded === value) return;
    expanded = value;
    if (!value) selected = '';
  }

  // 隐藏窗口里 requestAnimationFrame 不会跑，窗口就永远等不到 resize；
  // 直接量尺寸同步上报，不依赖可见性。
  function resizeNow(geo) {
    const width = rail.offsetWidth, height = rail.offsetHeight;
    if (geo?.list) {
      // 左侧停靠的头像靠右对齐，工单卡撑宽值守条后，其锚点也会向右移动。
      geo.list.center = anchorCenter(geo.list.anchor);
      geo.box = bubbleBox.offsetWidth;
      positionList(geo);
    }
    reportSize(width, height);
  }

  function reportSize(width, height) {
    const w = Math.max(1, Math.round(width));
    const h = Math.max(1, Math.round(height));
    const key = w + 'x' + h;
    if (key === lastSizeKey) return;
    lastSizeKey = key;
    api.resize({ width: w, height: h });
  }

  // T-090 焦点跟着数据走：头像行、工单卡、悬停卡里的可点元素都可能在本轮被改写，
  // 重建后按同一个键找回来，键盘用户不会丢位置（改动前只恢复头像行的焦点）。
  function focusKeyOf(node) {
    if (!node || typeof node.closest !== 'function') return '';
    const marked = node.closest('[data-focus]');
    if (marked) return 'focus:' + marked.getAttribute('data-focus');
    const host = node.closest('[data-tip-key]');
    return host ? 'host:' + host.dataset.tipKey : '';
  }

  function restoreFocus(key) {
    if (!key) return;
    const node = key.slice(0, 6) === 'focus:'
      ? rail.querySelector('[data-focus="' + key.slice(6) + '"]')
      : tipNode(key.slice(5));
    if (node && document.activeElement !== node) node.focus({ preventScroll: true });
  }

  // 写阶段：头像行 / 工单卡 / 悬停卡内容，全都只写不量。
  // 卡片优先的让位逻辑不变，只是不再在中间穿插渲染与测量。
  function writeFrame() {
    renderRow();
    renderList();
    if (focusTip && !tipNode(focusTip)) focusTip = '';
    if (pointerTip && !tipNode(pointerTip)) pointerTip = '';
    if (shownTip) {
      if (tipNode(shownTip)) applyTip(shownTip);
      else {
        // 卡片所属头像被刷新移走：指针若已停在别的头像上就直接接上它的卡，
        // 否则指针不动就再也等不到卡（hideTipNow 会连驻留计时器一起清掉）。
        clearTip();
        if (pointerTip) applyTip(pointerTip);
      }
    } else if (focusTip) {
      applyTip(focusTip);
    }
  }

  // T-090：一次 render = 一次写阶段 + 一次测量 + 一次写回 + 一次尺寸上报。
  function render() {
    const focusKey = focusKeyOf(document.activeElement);
    writeFrame();
    commit();
    restoreFocus(focusKey);
  }

  // T-090 悬停进出：只改展开状态并重排头像行，不再跑一次全量 render
  // （全量 render 会重跑工单卡 / 事件气泡 / 悬停卡，各自再测一遍）。
  // 320ms 的收起缓冲保留，悬停卡的出现/消失节奏不受影响。
  function setHoverExpanded(value) {
    if (expanded === value) return;
    expanded = value;
    if (!value) selected = '';
    renderRow();
    if (!value) renderList();
    commit();
  }

  function apply(payload) {
    if (!payload?.entries?.length || !(pointerInside || pointerTip || focusTip || focusKeyOf(document.activeElement))) pinnedOrder = null;
    else if (!pinnedOrder) pinnedOrder = [...row.children].map((node) => node.dataset.host).filter(Boolean);
    model = payload && payload.entries ? payload : null;
    compact = !!(payload && payload.mode === 'summon');
    rail.classList.toggle('compact', compact);
    rail.dataset.side = payload?.side === 'left' ? 'left' : 'right';
    if (model && payload.currentCharacter) currentActive = payload.currentCharacter;
    clearTimeout(expiryTimer);
    const next = model && model.bubbles?.[0];
    bubble = next && next.expiresAt > Date.now() && next.key !== dismissedKey ? next : null;
    if (bubble) expiryTimer = setTimeout(() => dismissBubble(false), bubble.expiresAt - Date.now());
    if (compact && model && !(Array.isArray(model.relevant) ? model.relevant : model.entries).length) rosterOpen = false;
    rail.classList.toggle('roster-open', compact && rosterOpen);
    if (selected && model) {
      const known = [...(model.entries || []), ...(model.roster || []), ...(model.relevant || [])];
      if (!known.some((entry) => entry.host === selected)) selected = '';
    }
    render();
  }

  api.on('data', apply);
  api.on('shown', () => {
    // 已经显示时重复收到 shown（resize/续命）不重播入场动画，
    // 否则轮询和数据刷新会让头像整排反复缩放，看起来像在抖。
    const entering = !rail.classList.contains('in') || rail.classList.contains('closing');
    rail.classList.remove('closing');
    if (!entering) return;
    rail.classList.remove('in');
    void rail.offsetWidth;
    rail.classList.add('in', 'entering');
    clearTimeout(enterTimer);
    enterTimer = setTimeout(() => rail.classList.remove('entering'), 520);
  });
  api.on('closing', () => {
    pinnedOrder = null;
    pointerInside = false;
    rosterOpen = false;
    // 收起时把当前事件泡记为已读：重新召唤同一事件不再重播。
    // 到期不走这里（dismissBubble(false)），避免卡片期间到期的事件被永久压掉。
    if (bubble) dismissedKey = bubble.key;
    pointerTip = '';
    focusTip = '';
    // 收起后不保留悬停卡/工单卡车道，下次召唤从紧凑高度开始。
    applyTip('');
    clearBubble();
    selected = '';
    expanded = false;
    listSignature = '';
    tipLane = 0;
    const wrap = bubbleBox.parentElement;
    if (wrap.style.getPropertyValue('--tip-lane')) wrap.style.removeProperty('--tip-lane');
    renderList();
    commit();
    clearTimeout(enterTimer);
    rail.classList.remove('in', 'entering');
    rail.classList.add('closing');
  });
  api.on('active', (character) => {
    if (typeof character !== 'string' || !character) return;
    if (bubble && currentActive !== character && bubble.character !== character) dismissBubble(true);
    currentActive = character;
    render();
  });

  tipBox.addEventListener('click', (event) => event.stopPropagation());
  rail.addEventListener('mouseenter', () => {
    pointerInside = true;
    clearTimeout(collapseTimer);
    // 召唤态不展开明细，没必要整排重建；重建会让正在悬停的头像闪一下。
    if (compact) setExpanded(true);
    else setHoverExpanded(true);
    if (api.summon) api.summon();
  });
  rail.addEventListener('mouseleave', () => {
    pointerInside = false;
    if (!focusKeyOf(document.activeElement) && pinnedOrder) {
      pinnedOrder = null;
      render();
    }
    if (api.leave) api.leave();
    if (compact) return;
    clearTimeout(collapseTimer);
    collapseTimer = setTimeout(() => setHoverExpanded(false), 320);
  });
  rail.addEventListener('focusout', () => {
    if (!pinnedOrder || pointerInside) return;
    queueMicrotask(() => {
      if (pinnedOrder && !pointerInside && !focusKeyOf(document.activeElement)) {
        pinnedOrder = null;
        render();
      }
    });
  });
  rail.addEventListener('click', () => {
    if (selected) {
      selected = '';
      if (compact && api.unpin) api.unpin();
      render();
      return;
    }
    if (!expanded) { setExpanded(true); render(); }
  });

  // T-071 命中测试降耗：不再每次 move 都调 document.elementFromPoint（整棵树命中测试 + 强制样式计算）。
  // 真实鼠标事件自带 target（浏览器已经做过同一套命中测试），直接在它上面 closest 即可，
  // 判定结果与改动前逐点一致；ignoreMouse 仍然只在结果变化时发。
  // T-090 节流：目标没变就不重复判定。悬停卡归属、鼠标穿透、召唤续命三个结果都只由命中元素决定，
  // 所以同一个 target 上再跑一遍 closest() 得不到任何新结论 —— 1000Hz 鼠标在同一个头像上移动时，
  // 改动前每个事件都白跑 3 次 closest()。
  // 不用 requestAnimationFrame 节流：窗口不绘制（隐藏/被遮挡）时 rAF 不跑，而鼠标穿透判定
  // 必须落在当前事件上、不能等下一帧（scripts/test-panel-visual.js 也钉住 charrail.js 不得用 rAF）。
  // 也不用定时器：目标一变就立即判定，零延迟，也不会留下常驻定时器。
  // target 不是 Element 时（脚本直接 document.dispatchEvent 的自造事件）退回 elementFromPoint，
  // 结果与坐标相关，这时必须每次都算，不能按 target 去重。
  let lastMoveTarget = null;
  function keepAlive() {
    const now = Date.now();
    if (now - lastKeepAt <= 3000) return;
    lastKeepAt = now;
    if (api.summon) api.summon();
  }
  document.addEventListener('mousemove', (event) => {
    const own = event.target && typeof event.target.closest === 'function';
    const target = own ? event.target : document.elementFromPoint(event.clientX, event.clientY);
    if (own && target === lastMoveTarget) {
      // 同一个元素：判定结论一定没变，只检查「指针还在条上就续命」。
      if (lastHit) keepAlive();
      return;
    }
    lastMoveTarget = own ? target : null;
    const overTip = !!(target && target.closest('#tip'));
    if (overTip) {
      // 卡片本身可悬停：从头像移到卡片上不收起，方便读完详情。
      holdTip();
    } else {
      const key = target?.closest('[data-tip-key]')?.dataset.tipKey || '';
      requestTip(key);
    }
    const hit = !!(target && target.closest('.host, .bubble, .more, .list, .tip'));
    if (hit !== lastHit) {
      lastHit = hit;
      api.ignoreMouse(!hit);
    }
    // 指针留在条上时续命：主进程的 9 秒召唤计时器不会把正在看的条收掉。
    if (hit) keepAlive();
  });
  document.addEventListener('mouseleave', () => {
    pointerTip = '';
    clearTimeout(showTimer); showTimer = null;
    if (!focusTip) scheduleHide();
    if (lastHit !== false) { lastHit = false; api.ignoreMouse(true); }
    if (api.leave) api.leave();
  });

  api.ready();
  // 启动就报一次尺寸（哪怕还是空条）：窗口可以按初始尺寸先显示，数据到了再长开。
  render();
})();
