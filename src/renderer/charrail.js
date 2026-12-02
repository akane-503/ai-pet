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
  const FACE_FILE = {
    codex: 'codex', claude: 'claude', deepseek: 'deepseek-classic', dsh: 'deepseek-classic',
    zcode: 'zcode', grok: 'grok', gemini: 'gemini', kimi: 'kimi', qwen: 'qwen', seed: 'seed',
  };
  const assetsDir = (window.pet && window.pet.assetsDir ? window.pet.assetsDir : '').replace(/\\/g, '/');
  const faceUrl = (character) => {
    const file = FACE_FILE[character] || FACE_FILE[String(character || '').toLowerCase()];
    if (!file || !assetsDir) return '';
    return encodeURI('file:///' + assetsDir + '/characters/' + file + '.png');
  };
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

  // 悬停头像顶部的一行小气泡：余额 / 百分比 / 免费 / 已用完 / 未知。
  function tipText(entry) {
    const quota = entry.quota || {};
    if (quota.state === 'exhausted' || (Number.isFinite(quota.percent) && quota.percent <= 0 && quota.state !== 'unknown')) return '已用完';
    if (quota.amountLabel) return quota.amountLabel;
    if (Number.isFinite(quota.percent)) return quota.percent + '%';
    if (quota.free) return '免费';
    return '未知';
  }

  function showTip(entry, node) {
    if (!compact || !tipBox || bubbleBox.firstElementChild) return;
    tipBox.textContent = tipText(entry);
    tipBox.dataset.tone = quotaTone(entry.quota);
    const center = anchorCenter(node);
    tipBox.hidden = false;
    const half = tipBox.offsetWidth / 2 + 2;
    tipBox.style.left = Math.round(Math.max(half, Math.min(center, bubbleBox.offsetWidth - half))) + 'px';
    setTimeout(() => { if (!tipBox.hidden) tipBox.classList.add('in'); }, 0);
  }

  function hideTip() {
    if (!tipBox) return;
    tipBox.classList.remove('in');
    tipBox.hidden = true;
  }

  function hostNode(entry, index = 0) {
    const node = document.createElement('div');
    node.className = 'host'
      + (selected === entry.host ? ' selected' : '')
      + (currentActive && entry.character === currentActive ? ' active' : '');
    node.style.setProperty('--i', String(index));
    node.dataset.host = entry.host;
    node.dataset.state = entry.state;
    node.dataset.character = entry.character;
    node.setAttribute('role', 'button');
    node.setAttribute('aria-label', entry.label + ' · ' + entry.stateLabel);
    const hover = [entry.label, entry.stateLabel];
    if (entry.reason) hover.push(entry.reason);
    if (entry.chip) hover.push(entry.chip.id + ' ' + entry.chip.title);
    if (entry.worktree) hover.push(entry.worktree);
    if (entry.lastActivityLabel) hover.push(entry.lastActivityLabel);
    if (entry.quota && entry.quota.note) hover.push(entry.quota.note);
    node.title = hover.join(' · ');

    const ring = document.createElement('div');
    ring.className = 'ring';
    const url = faceUrl(entry.character);
    if (!url) node.dataset.mono = '1';
    const img = document.createElement('img');
    img.className = 'face';
    img.alt = '';
    img.draggable = false;
    img.addEventListener('error', () => { node.dataset.mono = '1'; });
    if (url) img.src = url;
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

    const chip = document.createElement('div');
    chip.className = 'chip';
    if (entry.chip) {
      const id = document.createElement('b');
      id.textContent = entry.chip.id;
      chip.append(id);
    } else {
      chip.textContent = entry.quota && entry.quota.model ? entry.quota.model : entry.stateLabel;
    }
    node.append(chip);

    const title = document.createElement('div');
    title.className = 'title';
    title.textContent = entry.chip ? entry.chip.title : '';
    if (!title.textContent) title.hidden = true;
    node.append(title);

    const quota = document.createElement('div');
    quota.className = 'quota';
    quota.dataset.quota = quotaTone(entry.quota);
    const fill = document.createElement('i');
    const percent = entry.quota && Number.isFinite(entry.quota.percent) ? Math.max(0, Math.min(100, entry.quota.percent)) : 0;
    fill.style.width = percent + '%';
    quota.append(fill);
    node.append(quota);

    const text = quotaText(entry.quota);
    if (text) {
      const qtext = document.createElement('div');
      qtext.className = 'qtext';
      qtext.textContent = text;
      node.append(qtext);
    }
    node.addEventListener('mouseenter', () => showTip(entry, node));
    node.addEventListener('mouseleave', hideTip);
    node.addEventListener('click', (event) => {
      event.stopPropagation();
      if (bubble && bubble.host !== entry.host) dismissBubble();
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
    const more = compact
      ? (rosterOpen ? (model.rosterMore || 0) : (model.relevantMore ?? model.rosterMore ?? 0))
      : (expanded ? model.more.expanded : model.more.collapsed);
    hosts.forEach((entry, index) => row.append(hostNode(entry, index)));
    if (more > 0) {
      const button = document.createElement('button');
      button.className = 'more';
      button.type = 'button';
      button.textContent = '+' + more;
      button.title = compact ? '展开完整花名册（还有 ' + more + ' 个角色）' : '还有 ' + more + ' 个角色，点开看全部';
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        if (compact) {
          rosterOpen = true;
          rail.classList.add('roster-open');
          if (api.summon) api.summon();
          render();
          return;
        }
        setExpanded(true);
        render();
      });
      row.append(button);
    }
  }

  function renderList() {
    const entry = model && model.entries.find((item) => item.host === selected);
    if (!entry) { listBox.hidden = true; listBox.replaceChildren(); return; }
    listBox.hidden = false;
    listBox.replaceChildren();
    const who = document.createElement('div');
    who.className = 'who';
    who.textContent = entry.label + ' · ' + entry.tickets.length + ' 张工单';
    listBox.append(who);
    if (!entry.tickets.length) {
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = '这个宿主暂时没有进行中的工单';
      listBox.append(empty);
      return;
    }
    for (const ticket of entry.tickets.slice(0, 4)) {
      const button = document.createElement('button');
      button.className = 'ticket';
      button.type = 'button';
      button.dataset.lane = ticket.lane;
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
      button.title = ticket.title + (ticket.worktree ? ' · ' + ticket.worktree : '');
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        api.open({ kind: 'item', id: ticket.id, source: ticket.source, host: entry.host });
      });
      listBox.append(button);
    }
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
    node.title = [anchor.getAttribute('aria-label')?.split(' · ')[0], headline.textContent, message.title].filter(Boolean).join(' · ');
    node.setAttribute('aria-label', node.title);
    node.addEventListener('click', (event) => {
      event.stopPropagation();
      api.open({
        kind: message.kind === 'quota' ? 'quota' : 'item',
        id: message.itemId,
        source: message.source,
        host: message.host,
        providerId: message.providerId,
      });
      dismissBubble();
    });
    return node;
  }

  function anchorCenter(node) {
    const ring = node.querySelector('.ring');
    // offsetWidth/offsetLeft 不受头像的悬停、呼吸或入场动画影响。
    return row.offsetLeft + node.offsetLeft + ring.offsetLeft + ring.offsetWidth / 2
      - bubbleBox.parentElement.offsetLeft;
  }

  function renderBubble() {
    const anchor = bubble && Array.from(row.querySelectorAll('.host')).find((node) => node.dataset.host === bubble.host);
    if (!anchor) { bubbleBox.replaceChildren(); return; }
    let node = bubbleBox.firstElementChild;
    if (node?.dataset.key !== bubble.key) {
      node = bubbleNode(bubble, anchor);
      bubbleBox.replaceChildren(node);
    }
    hideTip();
    const center = anchorCenter(anchor);
    const left = Math.max(0, Math.min(center - node.offsetWidth / 2, bubbleBox.offsetWidth - node.offsetWidth));
    node.style.setProperty('--bubble-x', Math.round(left) + 'px');
    node.style.setProperty('--tail-x', Math.round(Math.max(10, Math.min(center - left, node.offsetWidth - 10))) + 'px');
  }

  let dismissedKey = '';
  let expiryTimer;
  function dismissBubble() {
    clearTimeout(expiryTimer);
    if (bubble) dismissedKey = bubble.key;
    bubble = null;
    bubbleBox.replaceChildren();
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
    api.resize({ width, height });
  }

  function render() {
    hideTip();
    renderRow();
    renderList();
    renderBubble();
    resizeNow();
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
    if (bubble) expiryTimer = setTimeout(dismissBubble, bubble.expiresAt - Date.now());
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
    rail.classList.remove('closing');
    rail.classList.remove('in');
    void rail.offsetWidth;
    rail.classList.add('in');
  });
  api.on('closing', () => {
    dismissBubble();
    rail.classList.remove('in');
    rail.classList.add('closing');
  });
  api.on('active', (character) => {
    if (typeof character !== 'string' || !character) return;
    if (bubble && currentActive !== character && bubble.character !== character) dismissBubble();
    currentActive = character;
    render();
  });

  rail.addEventListener('mouseenter', () => {
    clearTimeout(collapseTimer);
    setExpanded(true);
    if (api.summon) api.summon();
    render();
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
    const hit = !!(target && target.closest('.host, .bubble, .more, .list'));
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
    if (lastHit !== false) { lastHit = false; api.ignoreMouse(true); }
    if (api.leave) api.leave();
  });

  api.ready();
  // 启动就报一次尺寸（哪怕还是空条）：窗口可以按初始尺寸先显示，数据到了再长开。
  render();
})();
