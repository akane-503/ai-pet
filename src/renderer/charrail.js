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
  const faceUrl = (character) => faceUrls(character)[0] || '';
  function warmFaces(entries) {
    for (const entry of entries || []) {
      const url = faceUrl(entry.character);
      if (!url || warmedFaces.has(url)) continue;
      warmedFaces.add(url);
      const pre = new Image();
      pre.decoding = 'async';
      pre.src = url;
    }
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
    if (!quota) return '';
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
  function modelLine(harnessLabel, harnessKindValue, modelLabel, sourceLabel, sourceKind) {
    const line = tipPart('div', 'tip-model', '');
    line.append(document.createTextNode('Harness · ' + harnessLabel + ' '));
    const hostBadge = badgeNode(harnessKindValue === 'exclusive' ? 'official' : (harnessKindValue ? 'open' : null));
    if (hostBadge) line.append(hostBadge);
    line.append(document.createTextNode(' · 模型 ' + modelLabel + ' · 额度源 '));
    const sourceBadge = badgeNode(sourceKind);
    if (sourceBadge) line.append(sourceBadge);
    line.append(document.createTextNode((sourceBadge ? ' ' : '') + sourceLabel));
    return line;
  }

  function tipQuota(entry) {
    const quota = entry.quota || {};
    if (quota.state === 'exhausted') return '额度已用完';
    if (quota.amountLabel) return quota.amountLabel;
    if (Number.isFinite(quota.percent)) return '余量 ' + quota.percent + '%';
    if (quota.free) return '免费';
    // 排他 harness 读不到官方数值时，不能写成「没额度」误导用户去充值第三方 API。
    if (entry.harnessKind === 'exclusive') return '官方额度不可读';
    return quota.availability || '未匹配额度源';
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
    // 排他 harness 的顶部说明：只认官方源；通用 harness 则可以接 API/中转。
    if (entry && !entry.placeholder && entry.harnessKind) {
      tipBox.append(tipPart('div', 'tip-meta', entry.harnessKind === 'exclusive' ? '仅官方' : '可接 API'));
    }
    if (!entry) {
      tipBox.append(tipPart('div', 'tip-meta', node.getAttribute('aria-label')));
    } else {
      const harness = entry.harnessLabel || entry.harness || entry.label;
      const modelText = entry.observedModelLabel || entry.observedModel || '未知';
      const rawModel = entry.observedModel && entry.observedModel !== modelText ? `（${entry.observedModel}）` : '';
      const age = entry.observedModel ? observedAge(entry.observedAt) : '';
      const source = entry.quotaSourceLabel || entry.quotaSource || '未匹配';
      const session = entry.sessionLabel || entry.session || '';
      if (entry.external) {
        // 外部 Claude Code 会话：项目 / 标题 / 最近真人输入 / 真实工单关联分开写。
        tipBox.append(tipPart('div', 'tip-meta',
          ['Claude Code 外部会话', entry.externalProjectName || entry.project,
            entry.recentActivityLabel ? '最近输入 ' + entry.recentActivityLabel : '最近输入未知']
            .filter(Boolean).join(' · ')));
        for (const item of (entry.externalSessions || []).slice(0, 3)) {
          tipBox.append(tipPart('div', 'tip-task',
            [item.projectName || item.project, item.title,
              Number.isFinite(item.idleMinutes) ? item.idleMinutes + ' 分钟前' : ''].filter(Boolean).join(' · ')));
        }
        if (entry.externalDegraded === 'large-transcript') {
          tipBox.append(tipPart('div', 'tip-meta', '大会话已降级读取'));
        } else if (entry.externalDegraded === 'tail-limited') {
          tipBox.append(tipPart('div', 'tip-meta', '尾部窗口没有真人输入'));
        }
        if (entry.linkedTicketCount) {
          tipBox.append(tipPart('div', 'tip-meta', '项目内工单 · '
            + (entry.linkedTickets || []).slice(0, 3).map((ticket) => ticket.id + '（' + ticket.status + '）').join(' · ')));
        } else {
          tipBox.append(tipPart('div', 'tip-meta', '项目内没有可见的进行中工单'));
        }
      } else if (entry.chip) {
        // 信息层级压缩：先给「哪个项目/会话 + 哪张工单」，再把 Harness/模型/额度源并成一行；
        // 项目、工单号、标题、模型、额度源、额度这些关键字段都保留，只是不再各占一整行。
        const where = [entry.project, session, entry.lastActivityLabel].filter(Boolean).join(' · ');
        if (where) tipBox.append(tipPart('div', 'tip-meta', where));
        tipBox.append(tipPart('div', 'tip-task', [entry.chip.id, entry.chip.title].filter(Boolean).join(' · ')));
        if (entry.reason && entry.reason !== entry.chip.title) {
          tipBox.append(tipPart('div', 'tip-reason', entry.reason));
        }
      } else if (!entry.placeholder) {
        tipBox.append(tipPart('div', 'tip-meta',
          [entry.project, session, entry.recentActivityLabel ? '上次活动 ' + entry.recentActivityLabel : '暂无进行中的工单']
            .filter(Boolean).join(' · ')));
      }

      if (!entry.placeholder) {
        // Harness / 观察模型 / 额度源是三件事：不能把宿主默认模型当成当前模型，也不能拿额度源顶替。
        // 同一模型被多个 Harness 用时，合并卡里逐个列出，避免只看见其中一家的信息。
        const harnesses = Array.isArray(entry.harnesses) && entry.harnesses.length > 1 ? entry.harnesses : null;
        if (harnesses) {
          for (const item of harnesses) {
            tipBox.append(modelLine(item.harnessLabel || item.host, item.harnessKind,
              item.observedModelLabel || '未知', item.quotaSourceLabel || item.quotaSource || '未匹配',
              item.quotaSourceKind));
          }
        } else {
          tipBox.append(modelLine(harness, entry.harnessKind, modelText + rawModel + (age ? ' · ' + age : ''),
            source, entry.quotaSourceKind));
        }
        const details = tipPart('div', 'tip-details', '');
        const value = tipPart('span', 'tip-quota', tipQuota(entry));
        value.dataset.tone = quotaTone(entry.quota);
        details.append(value);
        const recent = entry.recentActivityLabel ? '最近活动 ' + entry.recentActivityLabel : '';
        if (recent) details.append(tipPart('span', 'tip-meta', recent));
        const note = entry.quota?.note;
        if (note && !entry.quota.availability && note !== value.textContent) {
          details.append(tipPart('span', 'tip-meta', note));
        }
        tipBox.append(details);
      }
    }
    row.querySelector('[aria-describedby="tip"]')?.removeAttribute('aria-describedby');
    node.setAttribute('aria-describedby', 'tip');
  }

  function positionTip(node) {
    const center = anchorCenter(node);
    const left = Math.max(0, Math.min(center - tipBox.offsetWidth / 2, bubbleBox.offsetWidth - tipBox.offsetWidth));
    tipBox.style.setProperty('--tip-x', Math.round(left) + 'px');
    tipBox.style.setProperty('--tail-x', Math.round(Math.max(10, Math.min(center - left, tipBox.offsetWidth - 10))) + 'px');
  }

  function showTip(key) {
    const node = tipNode(key);
    if (!key || !node || rail.classList.contains('closing')) { hideTipNow(); return; }
    fillTip(node);
    tipBox.hidden = false;
    shownTip = key;
    positionTip(node);
    // 卡片高度按需留出车道，之后只涨不缩：换人/收起不再反复 resize 窗口。
    const wrap = bubbleBox.parentElement;
    const need = tipBox.offsetHeight + 12;
    if (need > tipLane) {
      tipLane = need;
      wrap.style.setProperty('--tip-lane', tipLane + 'px');
    }
    wrap.dataset.stacked = bubbleBox.firstElementChild ? '1' : '0';
    // 悬停卡优先：事件气泡立即让位；卡片收起后由主进程补显排队事件。
    renderBubble();
    reportOverlay();
    resizeNow();
    syncPreview();
  }

  function hideTipNow() {
    clearTimeout(showTimer); showTimer = null;
    clearTimeout(hideTimer); hideTimer = null;
    if (shownTip) row.querySelector('[aria-describedby="tip"]')?.removeAttribute('aria-describedby');
    shownTip = '';
    if (tipBox.hidden) return;
    tipBox.hidden = true;
    // 工单卡还开着时事件气泡继续等待；两张卡都收起后立即补显。
    renderBubble();
    reportOverlay();
    resizeNow();
    syncPreview();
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
      if (shownTip === key) { showTip(key); return; }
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

  function hostNode(entry, index = 0) {
    const node = document.createElement('button');
    node.type = 'button';
    node.className = 'host'
      + (selected === entry.host ? ' selected' : '')
      + (currentActive && entry.character === currentActive ? ' active' : '');
    node.style.setProperty('--i', String(index));
    node.dataset.host = entry.host;
    node.dataset.state = entry.state;
    node.dataset.character = entry.character;
    node.dataset.recent = String(!!entry.recentActivity);
    node.dataset.placeholder = String(!!entry.placeholder);
    node.setAttribute('aria-label', entry.label + ' · ' + entry.stateLabel);
    bindTip(node, entry.host, entry);

    const ring = document.createElement('span');
    ring.className = 'ring';
    // 第一张是自定义/包内首选立绘，后面是解码失败时的回退候选。
    const faces = faceUrls(entry.character);
    // 图片解码前先显示首字母，避免慢加载/坏图时头像框空白或露出破图图标；load 后自动换图。
    node.dataset.mono = '1';
    const img = document.createElement('img');
    img.className = 'face';
    img.alt = '';
    img.draggable = false;
    img.decoding = 'async';
    img.loading = 'eager';
    img.hidden = !faces.length;
    let faceIndex = 0;
    img.addEventListener('load', () => { img.hidden = false; delete node.dataset.mono; });
    img.addEventListener('error', () => {
      const next = faces[faceIndex + 1];
      if (next) { faceIndex += 1; img.src = next; return; }
      img.hidden = true;
      node.dataset.mono = '1';
    });
    if (faces.length) img.src = faces[0];
    const mono = document.createElement('span');
    mono.className = 'mono';
    mono.textContent = initial(entry.label, entry.character);
    ring.append(img, mono);

    if (entry.pendingCount > 0) {
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = entry.pendingCount > 9 ? '9+' : String(entry.pendingCount);
      ring.append(badge);
    } else if (entry.blockedCount > 0) {
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = '!';
      ring.append(badge);
    }
    if (entry.extra > 0) {
      const extra = document.createElement('span');
      extra.className = 'extra';
      extra.textContent = '+' + entry.extra;
      ring.append(extra);
    }
    if (entry.quota && entry.quota.free) {
      const free = document.createElement('span');
      free.className = 'free';
      free.textContent = '免费';
      ring.append(free);
    }
    node.append(ring);

    const chip = document.createElement('span');
    chip.className = 'chip';
    if (entry.chip) {
      const id = document.createElement('b');
      id.textContent = entry.chip.id;
      chip.append(id);
    } else if (entry.external) {
      chip.textContent = 'Claude Code';
    } else {
      chip.textContent = entry.quota?.observedModel
        ? (entry.quota.modelLabel || entry.quota.observedModel) : entry.stateLabel;
    }
    node.append(chip);

    const title = document.createElement('span');
    title.className = 'title';
    title.textContent = entry.chip ? entry.chip.title : (entry.external ? entry.externalTitle : '');
    if (!title.textContent) title.hidden = true;
    node.append(title);

    const quota = document.createElement('span');
    quota.className = 'quota';
    quota.dataset.quota = quotaTone(entry.quota);
    const fill = document.createElement('i');
    const percent = entry.quota && Number.isFinite(entry.quota.percent) ? Math.max(0, Math.min(100, entry.quota.percent)) : 0;
    fill.style.width = percent + '%';
    quota.append(fill);
    node.append(quota);

    const text = quotaText(entry.quota);
    if (text) {
      const qtext = document.createElement('span');
      qtext.className = 'qtext';
      qtext.textContent = text;
      node.append(qtext);
    }
    node.addEventListener('click', (event) => {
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
    return node;
  }

  function renderRow() {
    row.replaceChildren();
    if (!model) return;
    const hosts = compact
      ? (rosterOpen ? (model.roster || []) : (model.relevant || model.roster || []))
      : (expanded ? model.expanded : model.collapsed);
    const more = compact ? (model.relevantMore ?? model.rosterMore ?? 0) : model.more.collapsed;
    const isOpen = compact ? rosterOpen : expanded;
    warmFaces(hosts);
    hosts.forEach((entry, index) => row.append(hostNode(entry, index)));
    if (more > 0 || (compact && rosterOpen)) {
      const button = document.createElement('button');
      button.className = 'more';
      button.type = 'button';
      const pill = document.createElement('span');
      pill.className = 'more-pill';
      pill.setAttribute('aria-hidden', 'true');
      pill.textContent = isOpen ? '' : '+' + more;
      button.append(pill);
      button.setAttribute('aria-label', isOpen ? '收起角色列表' : '展开其余 ' + more + ' 个角色');
      button.setAttribute('aria-expanded', String(isOpen));
      bindTip(button, '+more');
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        if (compact) {
          rosterOpen = !rosterOpen;
          rail.classList.toggle('roster-open', rosterOpen);
          if (api.summon) api.summon();
        } else {
          setExpanded(!expanded);
        }
        render();
      });
      row.append(button);
    }
  }

  function displayedEntries() {
    if (!model) return [];
    if (compact) return rosterOpen ? (model.roster || []) : (model.relevant || model.roster || []);
    return (expanded ? model.expanded : model.collapsed) || [];
  }

  function updateListLane() {
    const wrap = bubbleBox.parentElement;
    if (listBox.hidden) {
      wrap.style.removeProperty('--list-space');
      rail.style.removeProperty('min-width');
      return;
    }
    const space = Math.max(1, Math.round(listBox.offsetHeight)) + 12;
    const current = parseFloat(wrap.style.getPropertyValue('--list-space')) || 0;
    if (Math.abs(current - space) > 1) wrap.style.setProperty('--list-space', space + 'px');
  }

  // 卡片宽度是 max-content；先把 max-width 摘掉量出内容真正要多宽，
  // 再把条的最小宽度撑到刚好放得下卡片。这样白底只包内容，不会被头像行宽度压扁。
  function measureListNatural() {
    const previous = listBox.style.maxWidth;
    listBox.style.maxWidth = 'none';
    const natural = Math.ceil(listBox.offsetWidth);
    listBox.style.maxWidth = previous;
    return natural;
  }

  function reserveListWidth() {
    if (listBox.hidden) { rail.style.removeProperty('min-width'); return; }
    const width = Math.min(300, listNatural || measureListNatural());
    // rail 左右各 6px padding。
    rail.style.minWidth = (width + 12) + 'px';
  }

  function positionList() {
    if (listBox.hidden) return;
    const node = selected
      ? [...row.children].find((child) => child.dataset.host === selected)
      : null;
    if (!node) return;
    // 与悬停卡/主泡同一套锚点：卡片中心对准头像圆环，越界时夹在车道内。
    const center = anchorCenter(node);
    const width = listBox.offsetWidth;
    const left = Math.max(0, Math.min(center - width / 2, bubbleBox.offsetWidth - width));
    listBox.style.setProperty('--list-x', Math.round(left) + 'px');
    listBox.style.setProperty('--list-tail-x', Math.round(Math.max(10, Math.min(center - left, width - 10))) + 'px');
  }

  function renderList() {
    const entry = selected
      ? displayedEntries().find((item) => item.host === selected)
      : null;
    const wrap = bubbleBox.parentElement;
    if (!entry) {
      // 选中的头像被收起/过滤掉时整张卡一起消失，不能留在原地悬空。
      listBox.hidden = true;
      listBox.replaceChildren();
      listSignature = '';
      listNatural = 0;
      wrap.style.removeProperty('--list-space');
      wrap.dataset.list = '0';
      rail.style.removeProperty('min-width');
      renderBubble();
      reportOverlay();
      return;
    }
    const tickets = entry.tickets.slice(0, 4);
    const externalSessions = entry.external ? (entry.externalSessions || []).slice(0, 4) : [];
    const linkedTickets = entry.external ? (entry.linkedTickets || []).slice(0, 4) : [];
    const projectName = (model && model.project && model.project.name) || '';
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
      who.title = [entry.label, projectName, entry.externalProject].filter(Boolean).join(' · ');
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
        const id = document.createElement('span');
        id.className = 'tid';
        id.textContent = session.projectName || 'Claude Code';
        const title = document.createElement('span');
        title.className = 'ttl';
        title.textContent = session.title;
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
      if (!tickets.length && !externalSessions.length) {
        const empty = document.createElement('div');
        empty.className = 'empty';
        empty.textContent = entry.external ? '这个宿主暂时没有活跃会话' : '这个宿主暂时没有进行中的工单';
        listBox.append(empty);
      }
      for (const ticket of tickets) {
        const button = document.createElement('button');
        button.className = 'ticket';
        button.type = 'button';
        button.dataset.lane = ticket.lane;
        button.dataset.host = entry.host;
        button.dataset.project = projectName;
        const id = document.createElement('span');
        id.className = 'tid';
        id.textContent = ticket.id;
        const title = document.createElement('span');
        title.className = 'ttl';
        title.textContent = ticket.title;
        const lane = document.createElement('span');
        lane.className = 'lane';
        lane.textContent = ticket.laneLabel;
        button.append(id, title, lane);
        button.setAttribute('aria-label', [ticket.id, ticket.title, ticket.laneLabel, entry.label, projectName, ticket.worktree].filter(Boolean).join(' · '));
        button.addEventListener('click', (event) => {
          event.stopPropagation();
          api.open({
            kind: 'item', id: ticket.id, source: ticket.source, host: entry.host,
            character: entry.character, lane: ticket.lane, project: projectName,
          });
        });
        listBox.append(button);
      }
    }
    listBox.dataset.host = entry.host;
    listBox.dataset.project = projectName;
    listBox.setAttribute('aria-label', [entry.label, projectName].filter(Boolean).join(' · '));
    listBox.hidden = false;
    wrap.dataset.list = '1';
    if (changed) listNatural = measureListNatural();
    reserveListWidth();
    // 卡片宽度跟着内容走，车道高度也按卡片实际高度算；换票/收起时底板一起动。
    updateListLane();
    positionList();
    // 工单卡也是让位触发源；卡片期间事件气泡不出，收起后由主进程补显。
    renderBubble();
    reportOverlay();
  }

  function bubbleNode(message, anchor) {
    const node = document.createElement('button');
    node.type = 'button';
    node.className = 'bubble';
    node.dataset.key = message.key;
    node.dataset.host = message.host;
    node.dataset.tone = message.kind === 'quota' ? 'quota' : message.kind === 'submitted' ? 'confirm' : 'blocked';
    const headline = document.createElement('span');
    headline.className = 'msg';
    headline.textContent = message.label || message.text;
    node.append(headline);
    if (message.title) {
      const detail = document.createElement('span');
      detail.className = 'detail';
      detail.textContent = message.title;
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

  function renderBubble() {
    const wrap = bubbleBox.parentElement;
    // 卡片优先：事件气泡在悬停卡/工单卡期间不渲染，模型里的气泡由主进程 deferred 保存。
    if (!bubble || cardVisible()) {
      bubbleBox.replaceChildren();
      wrap.style.removeProperty('--bubble-space');
      wrap.dataset.stacked = '0';
      reportOverlay();
      resizeNow();
      return;
    }
    const anchor = bubble && Array.from(row.querySelectorAll('.host')).find((node) => node.dataset.host === bubble.host);
    if (!anchor) {
      bubbleBox.replaceChildren();
      wrap.style.removeProperty('--bubble-space');
      wrap.dataset.stacked = '0';
      reportOverlay();
      resizeNow();
      return;
    }
    let node = bubbleBox.firstElementChild;
    if (node?.dataset.key !== bubble.key) {
      node = bubbleNode(bubble, anchor);
      bubbleBox.replaceChildren(node);
    }
    const center = anchorCenter(anchor);
    const left = Math.max(0, Math.min(center - node.offsetWidth / 2, bubbleBox.offsetWidth - node.offsetWidth));
    node.style.setProperty('--bubble-x', Math.round(left) + 'px');
    node.style.setProperty('--tail-x', Math.round(Math.max(10, Math.min(center - left, node.offsetWidth - 10))) + 'px');
    // 主泡在下、头像卡在上，各占一层；不再互相隐藏或抢同一块位置。
    const space = Math.max(1, Math.round(node.offsetHeight)) + 11;
    const current = parseFloat(wrap.style.getPropertyValue('--bubble-space')) || 0;
    if (Math.abs(current - space) > 1) wrap.style.setProperty('--bubble-space', space + 'px');
    wrap.dataset.stacked = '1';
    if (shownTip) {
      const tip = tipNode(shownTip);
      if (tip) positionTip(tip);
    }
    reportOverlay();
    resizeNow();
  }

  let dismissedKey = '';
  let expiryTimer;
  // userDismissed 只由用户点击触发：到期/切角色不算“用户收起”，
  // 否则卡片期间刚好到期的事件被主进程 deferred 后补显时会被同一个 key 永久压掉。
  function dismissBubble(userDismissed = false) {
    clearTimeout(expiryTimer);
    if (bubble && userDismissed) dismissedKey = bubble.key;
    bubble = null;
    bubbleBox.replaceChildren();
    const wrap = bubbleBox.parentElement;
    wrap.style.removeProperty('--bubble-space');
    wrap.dataset.stacked = '0';
    if (shownTip) {
      const tip = tipNode(shownTip);
      if (tip) showTip(shownTip);
    }
    reportOverlay();
    resizeNow();
  }

  function setExpanded(value) {
    if (expanded === value) return;
    expanded = value;
    if (!value) selected = '';
  }

  // 隐藏窗口里 requestAnimationFrame 不会跑，窗口就永远等不到 resize；
  // 直接量尺寸同步上报，不依赖可见性。
  function resizeNow() {
    const width = Math.max(1, Math.round(rail.offsetWidth));
    const height = Math.max(1, Math.round(rail.offsetHeight));
    const key = width + 'x' + height;
    if (key === lastSizeKey) return;
    lastSizeKey = key;
    api.resize({ width, height });
  }

  function render() {
    const active = document.activeElement;
    const focused = row.contains(active) ? active.dataset.tipKey : '';
    renderRow();
    renderList();
    renderBubble();
    if (focused) tipNode(focused)?.focus({ preventScroll: true });
    if (focusTip && !tipNode(focusTip)) focusTip = '';
    if (pointerTip && !tipNode(pointerTip)) pointerTip = '';
    if (shownTip) {
      if (tipNode(shownTip)) showTip(shownTip);
      else {
        // 卡片所属头像被刷新移走。hideTipNow 会连驻留计时器一起清掉，
        // 指针若已停在别的头像上就直接接上它的卡，否则指针不动就再也等不到卡。
        hideTipNow();
        if (pointerTip) showTip(pointerTip);
      }
    } else if (focusTip) {
      showTip(focusTip);
    }
    positionList();
    resizeNow();
    syncPreview();
    reportOverlay();
  }

  function apply(payload) {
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
    // 收起时把当前事件泡记为已读：重新召唤同一事件不再重播。
    // 到期不走这里（dismissBubble(false)），避免卡片期间到期的事件被永久压掉。
    if (bubble) dismissedKey = bubble.key;
    pointerTip = '';
    focusTip = '';
    hideTipNow();
    dismissBubble();
    // 收起后不保留悬停卡/工单卡车道，下次召唤从紧凑高度开始。
    selected = '';
    expanded = false;
    listSignature = '';
    renderList();
    syncPreview();
    tipLane = 0;
    bubbleBox.parentElement.style.removeProperty('--tip-lane');
    resizeNow();
    clearTimeout(enterTimer);
    rail.classList.remove('in', 'entering');
    rail.classList.add('closing');
    reportOverlay();
  });
  api.on('active', (character) => {
    if (typeof character !== 'string' || !character) return;
    if (bubble && currentActive !== character && bubble.character !== character) dismissBubble(true);
    currentActive = character;
    render();
  });

  tipBox.addEventListener('click', (event) => event.stopPropagation());
  rail.addEventListener('mouseenter', () => {
    clearTimeout(collapseTimer);
    if (!expanded) {
      // 召唤态不展开明细，没必要整排重建；重建会让正在悬停的头像闪一下。
      const rebuild = !compact;
      setExpanded(true);
      if (rebuild) render();
    }
    if (api.summon) api.summon();
  });
  rail.addEventListener('mouseleave', () => {
    if (api.leave) api.leave();
    if (compact) return;
    clearTimeout(collapseTimer);
    collapseTimer = setTimeout(() => {
      setExpanded(false);
      render();
    }, 320);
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

  document.addEventListener('mousemove', (event) => {
    const target = document.elementFromPoint(event.clientX, event.clientY);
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
    if (hit) {
      const now = Date.now();
      if (now - lastKeepAt > 3000) { lastKeepAt = now; if (api.summon) api.summon(); }
    }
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
