'use strict';
(function () {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  let cfg = null, baseline = null, meta = null, data = null, environment = null;
  const clone = (v) => JSON.parse(JSON.stringify(v));
  function configDiff(before, after) {
    const patch = {};
    for (const [key, value] of Object.entries(after)) {
      if (JSON.stringify(before[key]) === JSON.stringify(value)) continue;
      patch[key] = value && typeof value === 'object' && !Array.isArray(value) && before[key] && typeof before[key] === 'object'
        ? configDiff(before[key], value) : value;
    }
    // 删除自定义图、启动配置等字典项时，用 null 明确清除，避免合并后残留。
    for (const key of Object.keys(before)) if (!(key in after)) patch[key] = null;
    return patch;
  }
  // ---------- 保存模型：显式保存 + 完整脏标记 ----------
  // #save-msg 三态 ok / dirty / error 各用一个文字色令牌（见 settings.css）；成功态自动消失，脏态与失败态常驻。
  let dirty = false;
  let saveMsgTimer = null;
  function setSaveState(state, text) {
    const msg = $('#save-msg');
    if (saveMsgTimer) { clearTimeout(saveMsgTimer); saveMsgTimer = null; }
    if (state) msg.dataset.state = state; else delete msg.dataset.state;
    msg.textContent = text || '';
    if (state === 'ok') saveMsgTimer = setTimeout(() => { saveMsgTimer = null; if (msg.dataset.state === 'ok') setSaveState('', ''); }, 2500);
  }
  // 每一个写 cfg 的入口都显式调这里，不再靠 main 上的 input 事件去推断。
  function markDirty() { dirty = true; setSaveState('dirty', '有未保存的更改'); }
  function markClean() { dirty = false; }
  async function persistSettings() {
    const patch = configDiff(baseline, cfg);
    cfg = await window.pet.invoke('config:set', patch);
    baseline = clone(cfg);
    if (patch.components || patch.quips || patch.providers || patch.pmCliPath !== undefined) {
      meta = await window.pet.invoke('meta');
      renderComponents();
    }
    if (patch.agents) { meta = await window.pet.invoke('meta'); launchDefaults = await window.pet.invoke('launch:defaults'); renderProviders(); renderAgents(); }
    renderAppearance(); renderNotify(); renderLaunch();
    if (patch.agents || patch.activity || patch.launch || patch.providers || patch.components) await scanEnvironment();
    return cfg;
  }
  // 关窗流程：主进程在 close 事件里拦下请求并发 settings:close-request 到这里；
  // 这里按脏态决定——干净直接确认关闭，脏态走三选一（先保存 / 放弃更改 / 取消）。
  // 不再用 beforeunload 的 preventDefault：Electron 里那会静默取消关闭，用户没有任何出路。
  window.pet.on('settings:close-request', async () => {
    try {
      const choice = await resolveUnsaved('关闭窗口会丢失设置页里尚未保存的更改。', askUnsaved);
      if (choice === 'cancel') return; // 取消：留在设置页
    } catch (e) {
      setSaveState('error', '保存失败：' + e.message); // 先保存失败：不关窗，留在设置页
      return;
    }
    window.pet.send('settings:close-confirm');
  });
  // 未保存改动与别的动作冲突时让用户三选一：先保存 / 放弃更改 / 取消。
  function askUnsaved(what) {
    return new Promise((resolve) => {
      const host = document.createElement('div');
      host.className = 'guard-overlay';
      host.innerHTML = `<div class="guard" role="alertdialog" aria-modal="true" aria-labelledby="guard-title"><h3 id="guard-title">有未保存的更改</h3><p class="hint">${esc(what)}</p><div class="guard-actions"><button type="button" data-guard="save">先保存</button><button type="button" data-guard="discard">放弃更改</button><button type="button" data-guard="cancel">取消</button></div></div>`;
      const close = (choice) => { host.remove(); resolve(choice); };
      host.addEventListener('click', (e) => { const choice = e.target.dataset.guard; if (choice) close(choice); });
      host.addEventListener('keydown', (e) => { if (e.key === 'Escape') close('cancel'); });
      document.body.appendChild(host);
      const first = host.querySelector('[data-guard="save"]');
      if (first) first.focus();
    });
  }
  async function resolveUnsaved(what, ask) {
    if (!dirty) return 'proceed';
    const choice = await (ask || askUnsaved)(what);
    if (choice !== 'save') return choice;
    await persistSettings();
    markClean(); setSaveState('ok', '✓ 已保存');
    return 'proceed';
  }
  // 向导完成：整体替换 cfg 之前必须先问过，不能静默吃掉设置页里未保存的改动。
  async function applyGuidePatch(patch, ask) {
    const choice = await resolveUnsaved('完成引导会用向导的结果覆盖设置页里尚未保存的更改。', ask);
    if (choice === 'cancel') throw new Error('已取消，设置页的改动保持未保存');
    cfg = await window.pet.invoke('config:set', patch);
    baseline = clone(cfg); markClean(); setSaveState('ok', '✓ 已保存');
    meta = await window.pet.invoke('meta'); renderComponents(); renderProviders();
  }
  function applyTheme(d) {
    const ch = meta && meta.characters.find((c) => c.id === d.character);
    const pal = d.colors || (ch || {}).colors;
    if (pal) ['--line', '--text', '--hint'].forEach((k, i) => document.documentElement.style.setProperty(k, pal[i]));
    const who = document.getElementById('brand-who');
    if (who && ch) who.textContent = ch.name;
  }
  function visibleMessage(body) {
    return String(body || '')
      .replace(/\s*[·→]\s*交给\s+\S+\s*$/u, '')
      .replace(/\s*→\s*[A-Za-z][\w.-]*\s*$/u, '')
      .replace(/^return\s+/i, '')
      .trim();
  }

  const FIELD_DEFS = {
    apiKey: { label: 'API Key', type: 'password', wide: true },
    accessToken: { label: '访问令牌（可选）', type: 'password', hint: '在中转站的个人设置里生成；填了查余额更准' },
    userId: { label: '用户 ID', type: 'text' },
    baseUrl: { label: '地址', type: 'url', wide: true, placeholder: 'https://xxx.com' },
    project: { label: 'Google Cloud 项目（可选）', type: 'text', hint: '一般能自动获取' },
    auth: { label: '读取方式', type: 'text', placeholder: 'auto / relay / oauth', hint: '留空自动选择：填了中转站地址就走中转站，否则读本机 Gemini CLI 的登录' },
    lowBalance: { label: '余额低于多少提醒', type: 'number' },
    warnPercent: { label: '用量超过百分之多少提醒', type: 'number' },
    codexHome: { label: 'Codex 数据目录', type: 'text', wide: true, placeholder: '留空用 ~/.codex' },
    credentialsPath: { label: '登录文件', type: 'text', wide: true },
    announcements: { label: '抓取公告', type: 'checkbox' },
    dbPath: { label: 'Cursor 数据文件', type: 'text', wide: true, placeholder: '留空用默认位置' },
    agentDir: { label: 'Kimi 数据目录', type: 'text', wide: true, placeholder: '留空用默认位置' },
    logDir: { label: 'Qoder 日志目录', type: 'text', wide: true, placeholder: '留空用 %APPDATA%\\com.qodercn.app.stable\\logs' },
    cookie: { label: 'Cookie（可选）', type: 'password', wide: true, hint: '读不到本机登录时才需要填' },
    balancePath: { label: '余额字段', type: 'text', placeholder: 'data.balance' },
    usedPath: { label: '已用字段', type: 'text', placeholder: 'data.used' },
    limitPath: { label: '总额字段', type: 'text', placeholder: 'data.limit' },
    currency: { label: '币种', type: 'text', placeholder: 'CNY / USD' },
  };

  // 少数类型和通用字段同名但语义不同（MiniMax 的 auth 是 plan/api，manualCredits 只属于 M Plan）。
  const TYPE_FIELD_DEFS = {
    minimax: {
      auth: { label: '读取方式', type: 'text', placeholder: 'plan / api', hint: 'plan = 订阅，api = 按量' },
      baseUrl: {
        label: '地址',
        type: 'url',
        wide: true,
        placeholder: 'https://www.minimax.cn',
        hint: '订阅默认 https://www.minimax.cn，国际 https://www.minimax.io；按量默认 https://api.minimax.cn',
      },
      apiKey: { label: 'API Key', type: 'password', wide: true, hint: 'M Plan 订阅 Key（sk-cp-）或按量 API Key；只读查询，不写入日志' },
      manualCredits: { label: '积分余额（手动）', type: 'number', hint: '订阅积分没有查询接口；没有活跃订阅时按这里填的显示' },
    },
  };
  function fieldDef(type, name) {
    return (TYPE_FIELD_DEFS[type] && TYPE_FIELD_DEFS[type][name]) || FIELD_DEFS[name] || { label: name, type: 'text' };
  }

  // ---------- Tabs ----------
  let pendingDestination = '';
  let providersReady = false;
  function goto(destination) {
    if (!providersReady) pendingDestination = destination;
    const [name, query] = String(destination || '').split('?', 2);
    let tab = name;
    // 旧地址 #activity / #launch 进「AI 工具」页并展开对应折叠区（安装位置 / 启动方式）。
    if (tab === 'activity' || tab === 'launch') tab = 'tools';
    if (!document.getElementById('tab-' + tab)) tab = 'providers';
    if (tab === 'takeover' && !meta?.components?.handoff?.available) tab = 'components';
    // 进 tab 把 main 的滚动位置归零，不残留上一页的滚动位置（滚动容器是 main 不是 window）。
    const mainEl = document.querySelector('main');
    if (mainEl) mainEl.scrollTop = 0;
    document.querySelectorAll('#nav a').forEach((a) => {
      const on = a.dataset.tab === (tab === 'import' ? 'tools' : tab);
      a.classList.toggle('active', on);
      a.setAttribute('aria-selected', String(on));
    });
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('hidden', t.id !== 'tab-' + tab));
    if (tab === 'providers' && query && cfg) {
      const id = new URLSearchParams(query).get('source');
      const index = cfg.providers.findIndex((provider) => provider.id === id);
      const card = index < 0 ? null : document.querySelector('.prov[data-i="' + index + '"]');
      if (card) {
        const disabled = card.closest('.prov-disabled');
        if (disabled) disabled.open = true;
        card.scrollIntoView({ block: 'center' });
        card.querySelector('.name')?.focus({ preventScroll: true });
      }
    }
    if (tab === 'notifications') renderNotifications();
    if (tab === 'appearance') renderPreview();
    if (tab === 'components' && cfg) renderComponents();
    if (tab === 'takeover' && cfg) { loadSkills(); if (!environment) scanEnvironment(); }
    if (tab === 'import' && cfg) { if (!importSummary) loadImportSummary(); if (!environment) scanEnvironment(); }
    // 「安装位置」的字段来自 environment.activityFields：进「AI 工具」时若还没扫过本机就先扫一次。
    if (tab === 'tools' && !environment && cfg) scanEnvironment();
    // 旧地址 #activity / #launch：展开对应折叠区并滚到位。
    if (name === 'activity') openFold('install-location');
    if (name === 'launch') openFold('launch-way');
  }
  function openFold(id) {
    const fold = document.getElementById(id);
    if (!fold) return;
    fold.open = true;
    fold.scrollIntoView({ block: 'center' });
  }
  // 单一路由：所有跳转都走 navigateTo。hash 变了由 hashchange 触发一次 goto；hash 没变（重复点当前 tab）就
  // 直接 goto，避免「点 tab 写 hash」和「hashchange 监听」两处各跑一遍 goto。
  function navigateTo(destination) {
    if (location.hash !== '#' + destination) location.hash = destination;
    else goto(destination);
  }
  document.querySelectorAll('#nav a').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); navigateTo(a.dataset.tab); }));
  window.pet.on('goto', navigateTo);
  window.addEventListener('hashchange', () => goto(location.hash.slice(1)));
  // tab 键盘可达：方向键在 tab 间移动焦点，空格切换；回车由原生 <a> 触发 click 走 navigateTo，不重复拦截。
  document.querySelector('#nav').addEventListener('keydown', (e) => {
    const tabs = [...document.querySelectorAll('#nav a')];
    const idx = tabs.indexOf(document.activeElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
      if (idx < 0) return;
      e.preventDefault();
      const dir = (e.key === 'ArrowDown' || e.key === 'ArrowRight') ? 1 : -1;
      tabs[(idx + dir + tabs.length) % tabs.length].focus();
    } else if (e.key === ' ') {
      if (idx < 0) return;
      e.preventDefault();
      navigateTo(tabs[idx].dataset.tab);
    }
  });

  // ---------- Machine environment ----------
  let scanVersion = 0;
  async function scanEnvironment() {
    if (!cfg) return;
    const version = ++scanVersion;
    $('#environment-scan').disabled = true;
    $('#environment-status').textContent = '正在检查运行进程、安装入口、数据目录与读取能力…';
    try {
      const result = await window.pet.invoke('environment:scan', { agents: cfg.agents, launch: cfg.launch, activity: cfg.activity });
      if (version !== scanVersion) return;
      const defaults = await window.pet.invoke('launch:defaults');
      if (version !== scanVersion) return;
      environment = result;
      launchDefaults = defaults;
      renderActivity(); renderEnvironment(); renderLaunch(); renderImport();
      $('#environment-status').textContent = `可启动 ${environment.tools.filter(t => t.launchAvailable).length} 个 · 已识别模型 ${environment.tools.filter(t => t.model?.ok && t.model.label && !t.model.auto).length} 个 · ${new Date(environment.at).toLocaleTimeString()}`;
    } catch (error) {
      if (version === scanVersion) {
        $('#environment-status').textContent = '检测失败：' + error.message;
        $('#takeover-capabilities').textContent = '检测失败，请到「工具」重新检测。';
      }
    } finally {
      if (version === scanVersion) $('#environment-scan').disabled = false;
    }
  }
  function renderEnvironment() {
    if(!environment) return;
    const query = $('#tool-search').value.trim().toLowerCase();
    const scope = $('#tool-filter').value;
    const handoff = !!meta?.components?.handoff?.available;
    const tools = environment.tools.filter(t => {
      const local = t.launchAvailable || t.dataFound || t.configured;
      if (scope !== 'all' && !local) return false;
      if (scope === 'attention' && t.launchAvailable && t.quotaMode !== 'unmatched' && !(t.modelSupported && t.model?.error)) return false;
      const terms = [t.name, t.id, t.entry, t.dataPath, t.model?.label, ...t.providers.map(p => p.name)];
      if (t.launchAvailable) terms.push('可启动');
      if (handoff && t.handoffReadable) terms.push('可转接', '接手', '可读会话');
      if (t.providers.length) terms.push('额度', '账号');
      return terms.join(' ').toLowerCase().includes(query);
    });
    $('#environment-list').innerHTML = tools.map(t => {
      const capabilities = [];
      const harness = meta?.harnessKinds?.[t.id]?.kind;
      if (t.model?.ok && t.model.label) {
        const observed = t.model.at && new Date(t.model.at);
        const title = observed && Number.isFinite(observed.getTime()) ? ' title="记录于 ' + esc(observed.toLocaleString()) + '"' : '';
        capabilities.push('<span' + title + '>' + (t.model.auto ? '模型自动选择' : esc(t.model.label)) + '</span>');
      }
      if (handoff && t.handoffReadable) capabilities.push('<span>可转接</span>');
      const accounts = t.providers.map(p => `<button data-tool-action="providers" data-provider-id="${esc(p.id)}">${esc(p.name)}${p.enabled ? '' : '（已停用）'}</button>`);
      if (!accounts.length && t.quotaMode === 'unmatched') accounts.push('<button data-tool-action="providers">关联额度账号</button>');
      const status = t.launchAvailable ? '可启动' : t.dataFound ? '仅发现数据' : t.configured ? '已配置' : '未检测到';
      return `<article class="tool-row" data-tool="${esc(t.id)}">
        <div class="tool-heading"><h2>${esc(t.name)}</h2><span class="status ${t.launchAvailable ? 'available' : ''}">${status}</span></div>
        ${capabilities.length ? '<div class="tool-capabilities">' + capabilities.join('') + '</div>' : ''}
        ${accounts.length ? '<div class="tool-actions"><span>额度</span>' + accounts.join('') + '</div>' : ''}
        <details><summary>工具配置</summary>
          ${harness === 'exclusive' || harness === 'open' ? '<span data-harness-kind="' + esc(harness) + '">' + (harness === 'exclusive' ? '仅官方' : '可接 API') + '</span>' : ''}
          ${t.entry ? '<p class="entry-path">' + esc(t.entry) + '</p>' : ''}
          ${t.dataPath ? '<p class="entry-path">' + esc(t.dataPath) + (t.dataFound ? '' : '（未找到）') + '</p>' : ''}
          ${t.model?.error && t.modelSupported ? '<p class="hint">' + esc(t.model.error) + '</p>' : ''}
          <div class="tool-actions"><button data-tool-action="launch">启动方式</button>${t.activityKey ? '<button data-tool-action="activity">安装位置</button>' : ''}${t.preset ? '<button data-tool-action="add">添加识别规则</button>' : ''}</div>
        </details>
      </article>`;
    }).join('') || '<p class="empty-state">没有匹配的工具。</p>';
    const sources = environment.tools.filter(t => t.handoffReadable);
    $('#takeover-capabilities').innerHTML = sources.map(t => `<div class="capability-line"><b>${esc(t.name)}</b><span>可读取会话</span></div>`).join('') || '<p class="hint">暂未发现可读取的会话。打开一次来源工具后重新检测。</p>';
  }
  // 搜索框约 150ms 防抖：连续输入只跑最后一次过滤，不每键重排整表。过滤只重建列表容器，
  // 不重建静态的「高级」折叠区，展开态因此保持。
  function debounce(fn, ms) { let t = null; return (...args) => { if (t) clearTimeout(t); t = setTimeout(() => { t = null; fn(...args); }, ms); }; }
  $('#environment-scan').addEventListener('click', scanEnvironment);
  $('#tool-search').addEventListener('input', debounce(renderEnvironment, 150));
  $('#tool-filter').addEventListener('change', renderEnvironment);
  $('#launch-search').addEventListener('input', debounce(renderLaunch, 150));
  $('#launch-show-all').addEventListener('change', renderLaunch);
  $('#environment-list').addEventListener('click', e=> {
    const action=e.target.dataset.toolAction, row=e.target.closest('[data-tool]'); if(!action||!row) return;
    const t=environment.tools.find(t=>t.id===row.dataset.tool);
    if(action==='add') { if(t.preset && !(cfg.agents||[]).some(a=>a.id===t.id)) { (cfg.agents=cfg.agents||[]).push({...t.preset}); renderAgents(); renderAgentPresets(); markDirty(); e.target.textContent='已添加，保存后生效'; e.target.disabled=true; } return; }
    if (action === 'providers') {
      const account = t.providers.find(p => p.id === e.target.dataset.providerId);
      navigateTo(account ? 'providers?source=' + encodeURIComponent(account.id) : 'providers');
      return;
    }
    navigateTo(action);
    if(action==='launch') { openFold('launch-way'); $('#launch-search').value=t.name; $('#launch-show-all').checked=true; renderLaunch(); }
    if(action==='activity') { openFold('install-location'); document.querySelector(`[data-act="${t.activityKey}"]`)?.focus({ preventScroll: true }); }
  });
  const componentNames = ['modelApi', 'handoff', 'pm'];
  function renderComponents() {
    if (!cfg || !meta?.components) return;
    for (const name of componentNames) {
      const info = meta.components[name];
      const selected = !!cfg.components?.[name];
      const input = document.querySelector('[data-component="' + name + '"]');
      input.checked = selected;
      input.disabled = name !== 'pm' && !info.installed && !selected;
      const status = document.querySelector('[data-component-status="' + name + '"]');
      if (name === 'pm') {
        const source = { global: '本机安装', bundled: '随应用安装', custom: '自定义路径', environment: '环境变量' }[info.cliSource];
        status.textContent = info.installed
          ? [info.cliVersion, source, info.available ? '已启用' : '已安装，未启用'].filter(Boolean).join(' · ')
          : '未找到 Schlenk。请检查自定义路径或安装 Schlenk。';
        status.title = info.cliPath || '';
      } else if (!info.installed) {
        status.textContent = (info.reason || '尚未安装扩展') + '。安装同版本扩展后重启 Spectretta。';
      } else if (name === 'modelApi' && info.available && !info.ready) {
        status.textContent = '已启用。填写模型 API Key 后即可生成。';
      } else {
        status.textContent = info.available ? '已启用' : '已安装，未启用';
      }
    }
    const cliPathInput = $('#pm-cli-path');
    if (cliPathInput) cliPathInput.value = cfg.pmCliPath || '';
    document.querySelectorAll('[data-capability]').forEach((element) => {
      element.classList.toggle('hidden', !meta.components[element.dataset.capability]?.available);
    });
    if (!meta.components.handoff.available && !$('#tab-takeover').classList.contains('hidden')) goto('components');
    if (meta.components.modelApi.available) renderQuips();
  }
  document.querySelectorAll('[data-component]').forEach((input) => input.addEventListener('change', () => {
    cfg.components = { ...(cfg.components || {}), [input.dataset.component]: input.checked };
    markDirty();
  }));
  $('#pm-cli-path').addEventListener('input', (e) => {
    cfg.pmCliPath = e.target.value;
    markDirty();
  });
  // 产品扩展包仍发在 ai-pet 仓；Schlenk 源码/发行仍用 project-team-pm 仓名（包名已是 schlenk）。
  const COMPONENT_PACKS_URL = 'https://github.com/akane-503/ai-pet/releases';
  const SCHLENK_RELEASES_URL = 'https://github.com/akane-503/project-team-pm/releases';
  $('#component-packs').addEventListener('click', () => window.pet.send('open-external', COMPONENT_PACKS_URL));
  $('#component-pm').addEventListener('click', () => window.pet.send('open-external', SCHLENK_RELEASES_URL));
  $('#open-agent-map').addEventListener('click', () => window.pet.send('open-agent-map'));

  // ---------- 接手技能：只管各工具 skills 目录下的 handoff / takeover ----------
  let skillsState = null, skillsLoading = false;
  const skillStatus = { missing: '未部署', current: '已部署', outdated: '可更新', incomplete: '缺少技能文件',
    managed: '外部管理', 'broken-link': '外部链接失效', 'managed-incomplete': '外部技能缺少文件' };
  const installable = s => ['missing', 'incomplete', 'outdated'].includes(s.status);
  async function loadSkills() {
    if (skillsLoading || !meta?.components?.handoff?.available) return;
    skillsLoading = true;
    const host = $('#skill-tools');
    if (!skillsState) host.textContent = '正在读取本机工具…';
    try { skillsState = await window.pet.invoke('skills:list'); renderSkills(); }
    catch (e) { host.textContent = '读取失败：' + e.message; }
    finally { skillsLoading = false; }
  }
  function renderSkills() {
    const host = $('#skill-tools');
    const present = skillsState.tools.filter(t => t.present);
    const bulk = $('#skills-all');
    bulk.textContent = '部署或更新可用技能';
    bulk.disabled = !present.some(t => t.skills.some(installable));
    const expanded = new Map(Array.from(host.querySelectorAll('[data-skill-tool]'), d => [d.dataset.skillTool, d.open]));
    host.innerHTML = present.map(t => {
      const open = expanded.get(t.id) ?? t.skills.some(s => !['current', 'managed'].includes(s.status));
      const rows = t.skills.map(s => {
        const action = s.status === 'broken-link' ? 'repair' : installable(s) ? 'install' : '';
        const label = { missing: '部署', incomplete: '修复', outdated: '更新', 'broken-link': '修复链接' }[s.status];
        const removable = ['current', 'outdated', 'incomplete'].includes(s.status);
        return `<div class="skill-row" data-skill="${esc(t.id)}" data-name="${esc(s.name)}"><b>${esc(s.name)}</b><span class="hint" title="${esc(s.path)}">${esc(s.error || skillStatus[s.status])}</span>${action ? `<button data-skill-action="${action}">${label}</button>` : ''}${removable ? '<button data-skill-action="remove">移除</button>' : ''}</div>`;
      });
      return `<details data-skill-tool="${esc(t.id)}"${open ? ' open' : ''}><summary>${esc(t.name)}</summary>${rows.join('')}</details>`;
    }).join('') || '<p class="hint">未检测到支持接手技能的工具。</p>';
  }
  async function applySkills(action, selections) {
    if (skillsLoading || !selections.length) return;
    skillsLoading = true;
    const msg = $('#skill-msg');
    msg.textContent = action === 'remove' ? '正在移除…' : '正在部署…';
    const notices = [];
    try {
      for (const { tool, names } of selections) {
        const result = await window.pet.invoke('skills:set', { action, tools: [tool], skills: names });
        skillsState = { tools: result.tools };
        for (const row of result.results) {
          if (!row.ok) notices.push(row.name + '：' + row.error);
          for (const skill of row.skills || []) {
            if (skill.skipped && skill.managed && skill.ok) notices.push(row.name + ' ' + skill.name + ' 已由外部工具管理');
          }
          for (const backup of row.backups || []) notices.push('原技能备份：' + backup.path);
        }
      }
      msg.textContent = notices.join(' · ') || '已完成';
    } catch (e) { notices.push('操作失败：' + e.message); msg.textContent = notices.join(' · '); }
    finally { if (skillsState) renderSkills(); skillsLoading = false; }
  }
  $('#skill-tools').addEventListener('click', (e) => {
    const action = e.target.dataset.skillAction, row = e.target.closest('[data-skill]');
    if (!action || !row || skillsLoading) return;
    const { skill: tool, name } = row.dataset;
    const title = skillsState.tools.find(t => t.id === tool)?.name || tool;
    if (action === 'remove' && !confirm('从 ' + title + ' 移除 ' + name + '？移除操作无法撤销，可重新部署。')) return;
    if (action === 'repair' && !confirm('将 ' + title + ' 的 ' + name + ' 失效链接备份并替换为随包技能？')) return;
    applySkills(action, [{ tool, names: [name] }]);
  });
  $('#skills-all').addEventListener('click', () => {
    if (!skillsState) return;
    const selections = skillsState.tools.filter(t => t.present)
      .map(t => ({ tool: t.id, names: t.skills.filter(installable).map(s => s.name) })).filter(s => s.names.length);
    applySkills('install', selections);
  });
  $('#takeover-check').addEventListener('click', async e=> {
    e.target.disabled=true; $('#takeover-result').textContent='正在只读校验…';
    try { const r=await window.pet.invoke('takeover:inspect',$('#takeover-ref').value.trim()); $('#takeover-result').textContent=r.ok?`${r.title || '指定会话'}\n项目：${r.project || '未识别，转接时需选择'}\n尾部可读消息：${r.messages}${r.truncated?'（有截断）':''}${r.repaired?'\n已修复缺失的路径分隔符':''}\n引用：${r.ref}`:'无法接手：'+r.error; }
    catch(err) { $('#takeover-result').textContent='校验失败：'+err.message; }
    finally { e.target.disabled=false; }
  });

  // ---------- Providers ----------
  // 官方 harness（订阅/登录）、模型 API（按量余额）、中转与自定义，三类分开免得混在一起。
  const FAMILY_GROUPS = [['harness', '官方 harness'], ['api', '模型 API'], ['relay', '中转与自定义']];
  const FAMILY_BADGES = {
    harness: { kind: 'official', label: '官方' },
    api: { kind: 'api', label: 'API' },
    relay: { kind: 'relay', label: '中转' },
  };
  function providerTypeOptions() {
    const types = Object.entries(meta.types || {});
    const grouped = FAMILY_GROUPS.map(([family, label]) => {
      const opts = types.filter(([, v]) => v.family === family)
        .map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join('');
      return opts ? `<optgroup label="${esc(label)}">${opts}</optgroup>` : '';
    }).join('');
    // 旧主进程没有 family 字段时也要能选到：未分组项原样留在最后。
    const rest = types.filter(([, v]) => !FAMILY_GROUPS.some(([family]) => family === v.family))
      .map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join('');
    return grouped + rest;
  }
  function providerCard(p, i) {
    const m = meta.types[p.type] || { label: p.type, fields: [] };
    const family = FAMILY_BADGES[m.family];
    // 已停用的源只露名称 + 启用开关，不渲染旧快照/字段文案（Gemini 的旧中转站说明就藏在这里）。
    if (!p.enabled) {
      return `<div class="prov off prov-compact" data-i="${i}">
      <div class="head"><input type="checkbox" data-f="enabled" title="启用"><input class="name" data-f="name" value="${esc(p.name)}">${(cfg.providersOff || []).includes(p.id) ? '<button data-act="auto">恢复自动</button>' : ''}</div>
    </div>`;
    }
    const structured = p.adapter === 'ccswitch-usage';
    const fields = m.fields.filter(f => !structured || ['baseUrl', 'apiKey', 'warnPercent'].includes(f)).map((f) => {
      const d = fieldDef(p.type, f);
      if (d.type === 'checkbox') return `<label><span>${d.label}</span><input type="checkbox" data-f="${f}" ${p[f] !== false ? 'checked' : ''}></label>`;
      const val = p[f] ?? '';
      const pw = d.type === 'password';
      return `<label class="${d.wide ? 'wide' : ''}" title="${esc(d.hint || '')}"><span>${d.label}</span><input type="${pw ? 'password' : d.type}" data-f="${f}" value="${esc(val)}" placeholder="${esc(d.placeholder || '')}">${pw ? '<button type="button" class="eye" aria-label="显示密码" aria-pressed="false">👁</button>' : ''}</label>`;
    }).join('');
    const wallet = m.family === 'relay' || window.PetUsage?.isRelay(p)
      ? `<label class="wide"><span>共享钱包名称</span><input type="text" data-f="walletGroup" maxlength="80" placeholder="同站共用余额的线路填相同名称" value="${esc(p.walletGroup || '')}"></label>`
      : '';
    const chars = meta.characters.map((c) => `<option value="${c.id}" ${p.character === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
    return `<div class="prov ${p.enabled ? '' : 'off'}" data-i="${i}">
      <div class="head"><input type="checkbox" data-f="enabled" ${p.enabled ? 'checked' : ''} title="启用"><input class="name" data-f="name" value="${esc(p.name)}"><span class="type">${esc(structured ? 'CC Switch 额度' : m.label)}</span>${family ? `<span class="type src-badge" data-kind="${family.kind}" title="账号类别">${esc(family.label)}</span>` : ''}</div>
      <div class="prov-status hint"></div>
      <details class="provider-config"><summary>连接与提醒设置</summary><div class="fields">${fields}${wallet}<label><span>对应角色</span><select data-f="character">${chars}</select></label></div></details>
      <div class="foot"><button data-act="test">测试</button><span class="test-result"></span></div>
      <div class="danger-row"><button class="danger" data-act="del">删除</button></div>
    </div>`;
  }
  function renderProviders() {
    const rows = (cfg.providers || []).map((p, i) => ({ p, i }));
    const enabled = rows.filter((row) => row.p.enabled);
    const disabled = rows.filter((row) => !row.p.enabled);
    const empty = '<div class="prov-empty hint">还没有账号。点上方「添加账号」添加一个。</div>';
    const folded = disabled.length
      ? `<details class="prov-disabled"><summary>已停用（${disabled.length}）</summary>${disabled.map((row) => providerCard(row.p, row.i)).join('')}</details>`
      : '';
    $('#providers').innerHTML = (enabled.length ? enabled.map((row) => providerCard(row.p, row.i)).join('') : empty) + folded;
    $('#add-type').innerHTML = providerTypeOptions();
    renderImportMethod();
    renderProviderStatus();
    providersReady = true;
  }
  // T-184：主进程下发的「已隐藏额度源」数量（只读展示，不改配置）。
  function renderHiddenProviders() {
    const n = ((data && data.hiddenProviderIds) || []).length;
    let hint = document.getElementById('providers-hidden');
    if (!hint) {
      hint = document.createElement('p');
      hint.id = 'providers-hidden';
      hint.className = 'hint';
      $('#providers').before(hint);
    }
    hint.textContent = n ? `已自动隐藏 ${n} 个长期不活跃的额度源，重新活跃后会自动恢复` : '';
    hint.classList.toggle('hidden', !n);
  }
  function renderProviderStatus() {
    if (!cfg) return;
    document.querySelectorAll('.prov').forEach((card) => {
      const p = cfg.providers[+card.dataset.i], out = card.querySelector('.prov-status');
      if (!p || !out) return;
      const s = data && data.snapshots && data.snapshots[p.id];
      out.removeAttribute('title');
      if (!p.enabled) { out.textContent = '已停用'; return; }
      if (p.type === 'antigravity' && (!s || (!s.ok && !s.stale))) {
        out.textContent = s?.error || '打开 Antigravity 设置中的 Models & Usage 后刷新。';
        return;
      }
      if (!s) { out.textContent = ''; return; }
      const usage = window.PetUsage;
      if (s.error) out.title = s.error;
      if (!s.ok && !s.stale) { out.textContent = usage.errorKind(s.error).label; return; }
      const fmt = n => (s.currency === 'CNY' ? '¥' : s.currency === 'USD' ? '$' : s.currency ? s.currency + ' ' : '') + n.toFixed(2);
      const parts = [];
      if (usage.isRelay(p, s)) {
        const metric = usage.relayMetric(s, data.ledgers?.[p.id]);
        if (Number.isFinite(metric.value)) parts.push(metric.label + ' ' + fmt(metric.value));
        if (metric.kind === 'used') parts.push(usage.providerHostname(p));
        if (metric.kind === 'unknown') parts.push(metric.hint);
      } else if (Number.isFinite(s.balance)) {
        parts.push('余额 ' + fmt(s.balance));
        if (Number.isFinite(s.granted) && s.granted > 0) parts.push('其中赠送 ' + fmt(s.granted));
      } else {
        const windows = usage.quotaWindows(p, s).filter(w => !w.expired);
        // Codex 的五小时与七天窗口同时限制同一订阅；任一窗口阻塞即可说明当前状态。
        const blocked = p.type === 'codex' && windows.filter(usage.windowUnavailable)
          .sort((a, b) => (b.windowMinutes || 0) - (a.windowMinutes || 0))[0];
        for (const w of blocked ? [blocked] : windows) {
          const left = usage.remainingPercent(w);
          if (left === null && !usage.windowUnavailable(w)) continue;
          const state = usage.windowUnavailable(w) ? (left === 0 ? '已用尽' : '不可用') : '剩 ' + Math.round(left) + '%';
          parts.push([w.label, state].filter(Boolean).join(' '));
        }
      }
      const note = window.PetUsage.staleNote(s, p);
      if (!parts.length && !note) { out.textContent = ''; return; }
      const source = ['local', 'session-log'].includes(s.source) ? '本地记录' : s.source === 'relay' ? '中转站' : '';
      const time = !(p.type === 'antigravity' && s.stale) && s.at && Number.isFinite(new Date(s.at).getTime()) ? usage.recordTime(s) : '';
      const tool = data.quotaRoute?.mode === 'matched' && data.quotaRoute.id === p.id && data.quotaRoute.tool;
      out.textContent = [...parts, note || source, time, tool && '当前工具 ' + tool].filter(Boolean).join(' · ');
    });
  }
  // 启用开关是用户的显式动作：主进程当场入/出墓碑（墓碑只由这一步产生）。
  // 不再靠整份回写猜意图——设置页拿着旧快照整份回写时，会把用户没碰过的源悄悄关掉。
  async function toggleProviderEnabled(p, want) {
    const id = p && p.id;
    if (!id) return;
    try {
      const saved = await window.pet.invoke('providers:toggle', { id, enabled: !!want });
      if (saved) {
        cfg.providersOff = saved.providersOff || [];
        if (baseline) baseline.providersOff = clone(cfg.providersOff);
      }
      p.enabled = !!want;
      if (baseline && Array.isArray(baseline.providers)) {
        const bi = baseline.providers.findIndex((x) => x && x.id === id);
        if (bi >= 0) baseline.providers[bi].enabled = p.enabled;
      }
      renderProviders();
      await scanEnvironment();
    } catch (err) {
      setSaveState('error', '切换失败：' + ((err && err.message) || err));
      renderProviders();
    }
  }
  $('#providers').addEventListener('input', async (e) => {
    const card = e.target.closest('.prov'); if (!card) return;
    const p = cfg.providers[+card.dataset.i]; const f = e.target.dataset.f; if (!f) return;
    if (f === 'enabled') { await toggleProviderEnabled(p, e.target.checked); return; }
    p[f] = e.target.type === 'checkbox' ? e.target.checked : (e.target.type === 'number' ? Number(e.target.value) : e.target.value);
    markDirty();
  });
  $('#providers').addEventListener('click', async (e) => {
    if (e.target.classList.contains('eye')) {
      const inp = e.target.previousElementSibling;
      const show = inp.type === 'password';
      inp.type = show ? 'text' : 'password';
      e.target.setAttribute('aria-pressed', String(show));
      e.target.setAttribute('aria-label', show ? '隐藏密码' : '显示密码');
      return;
    }
    const act = e.target.dataset.act; if (!act) return;
    const card = e.target.closest('.prov'); const i = +card.dataset.i; const p = cfg.providers[i];
    if (act === 'auto') {
      // 恢复自动 = 把源从墓碑里去掉；之后自动启用可以重新捡起它。
      const r = await window.pet.invoke('providers:auto-restore', p.id);
      if (r) { cfg.providersOff = r.providersOff || []; if (baseline) baseline.providersOff = clone(cfg.providersOff); renderProviders(); }
      return;
    }
    if (act === 'del') { if (confirm(`删除账号「${p.name}」？它的余额记录、提醒设置和关联角色会一起删掉，此操作无法撤销。`)) { cfg.providers.splice(i, 1); renderProviders(); markDirty(); } return; }
    if (act === 'test') {
      const out = card.querySelector('.test-result'); out.textContent = '测试中…'; out.className = 'test-result';
      const r = await window.pet.invoke('provider:test', p);
      if (r.ok) { out.classList.add('ok'); out.textContent = '✓ ' + (r.lines || []).join(' | ') + (r.models ? `\n模型 ${r.models.length} 个：${r.models.slice(0, 12).join(', ')}${r.models.length > 12 ? '…' : ''}` : '') + (r.announcements && r.announcements.length ? `\n公告 ${r.announcements.length} 条，最新：${r.announcements[0].content.slice(0, 80)}` : ''); }
      else { out.classList.add('err'); out.textContent = '✗ ' + r.error; }
    }
  });
  $('#add-provider').addEventListener('click', () => {
    const type = $('#add-type').value; const m = meta.types[type];
    if (type === 'antigravity') {
      const index = cfg.providers.findIndex(p => p.type === type);
      if (index >= 0) {
        const card = document.querySelector('.prov[data-i="' + index + '"]');
        const folded = card?.closest('details.prov-disabled');
        if (folded) folded.open = true;
        card?.scrollIntoView({ block: 'center' });
        return;
      }
    }
    const p = { id: type + '-' + Date.now().toString(36), type, name: m.label, enabled: true, character: m.defaultCharacter };
    if (type === 'zhipu') p.baseUrl = 'https://api.z.ai';
    if (m.kind === 'balance') p.lowBalance = 1; else p.warnPercent = 90;
    cfg.providers.push(p); renderProviders(); markDirty();
    // 滚动容器是 main 不是 window：滚 main 才能把新卡片带进视野。
    const main = document.querySelector('main');
    const card = document.querySelector('.prov[data-i="' + (cfg.providers.length - 1) + '"]');
    if (card && card.scrollIntoView) card.scrollIntoView({ block: 'center' });
    else if (main) main.scrollTop = main.scrollHeight;
  });
  function renderImportMethod() {
    const el = $('#import-method');
    if (!el) return;
    el.textContent = IMPORT_METHODS[$('#add-type').value] || '手动添加。';
  }
  $('#add-type').addEventListener('change', renderImportMethod);

  // ---------- 一键导入 ----------
  // 每种账号的导入方式（任务书第四节）。类型用 meta.types 的 id 对应。
  const IMPORT_METHODS = {
    deepseek: '自动：本机的 Codex 或 DSH 配置里有 DeepSeek Key 就能直接导入；否则填 API Key。',
    codex: '自动：读本机 Codex CLI 的登录状态，不用填 Key。',
    newapi: '自动：用 Claude 或 cc-switch 配过中转站就能找到；否则填地址和 Key。',
    zhipu: '自动：ZCode 配置里有 Key 就能直接导入；否则填 API Key。',
    antigravity: '打开 Antigravity 设置中的 Models & Usage，读取模型额度。',
    gemini: '自动：读本机 Gemini CLI 的登录；走中转的话读它的 .env。',
    'claude-oauth': '自动：读本机 Claude Code 的登录文件，不用填 Key。',
    cursor: '自动：读本机 Cursor 的登录状态；读不到时再填 Cookie。',
    kimi: '自动：读本机 Kimi 桌面版的数据目录。',
    moonshot: '自动：ZCode 配置里有 Kimi API Key 就能直接导入；否则填 API Key。',
    minimax: '自动：ZCode 配置里有 MiniMax Key 就能直接导入；否则填 Key，或手填积分余额。',
    custom: '手动：填接口地址，并指明余额、已用、总额在返回结果里的位置。',
  };
  const IMPORT_ACCOUNT_NAMES = {
    deepseek: 'DeepSeek', zhipu: 'GLM', newapi: '中转站', codex: 'Codex',
    'claude-oauth': 'Claude 订阅', gemini: 'Gemini', cursor: 'Cursor',
    kimi: 'Kimi', moonshot: 'Kimi API', minimax: 'MiniMax', antigravity: 'Antigravity',
  };
  let importSummary = null;
  let importLoading = false;
  async function loadImportSummary(force) {
    if (importLoading) return;
    importLoading = true;
    try {
      // 默认走会话缓存；重新扫描时明确要求主进程跳过缓存重读磁盘。
      importSummary = force
        ? await window.pet.invoke('import:summary', { force: true })
        : await window.pet.invoke('import:summary');
      renderImport();
    } catch (e) {
      importSummary = { error: e && e.message ? String(e.message) : String(e) };
      renderImport();
    } finally { importLoading = false; }
  }
  function accountName(item) { return IMPORT_ACCOUNT_NAMES[item.type] || item.name || item.type; }
  function detectedTools() {
    if (!environment) return [];
    return environment.tools.filter((t) => t.installed || t.dataFound);
  }
  function importableItems() {
    if (!importSummary || importSummary.error) return [];
    return [...(importSummary.accounts || []), ...(importSummary.tools || [])].filter((i) => i.state === 'importable');
  }
  function importStatusLine() {
    const summary = importSummary;
    if (!summary || summary.error) return '';
    const accounts = summary.accounts || [];
    const connected = accounts.filter((a) => a.state === 'imported').length;
    if (summary.autoImport) return `首次启动已自动导入 ${connected} 个账号。`;
    let line = `已导入 ${connected} 项账号配置。`;
    const k = importableItems().length;
    if (k) line += ` 还有 ${k} 项可以导入。`;
    return line;
  }
  function accountRow(item) {
    const name = accountName(item);
    const source = item.source || '本机';
    const method = IMPORT_METHODS[item.type] || '';
    let action = '';
    if (item.state === 'importable') action = `<button data-import="${esc(item.id)}">导入</button>`;
    else if (item.state === 'off') action = `<span class="hint">已停用</span> <a href="#providers?source=${esc(item.providerId || '')}">去开启</a>`;
    else if (item.state === 'imported') action = `<span class="hint">已连接</span>`;
    else if (item.state === 'conflict') action = `<span class="hint">${esc(item.note || '')}</span> <button data-replace="${esc(item.id)}" data-replace-name="${esc(name)}">替换</button>`;
    return `<div class="import-row" data-import-id="${esc(item.id)}"><div class="import-main"><div class="import-name">${esc(name)}</div><div class="import-source hint">来自 ${esc(source)}</div><div class="import-method hint">${esc(method)}</div></div><div class="import-action">${action}</div></div>`;
  }
  function toolRow(item) {
    return `<div class="import-row" data-import-id="${esc(item.id)}"><div class="import-main"><div class="import-name">${esc(item.name || item.providerId)} · 已安装</div></div><div class="import-action"><button data-import="${esc(item.id)}">添加</button></div></div>`;
  }
  function renderImport() {
    const summary = importSummary;
    const status = $('#import-status');
    if (!summary) { status.textContent = '正在读取本机配置…'; return; }
    if (summary.error) {
      status.textContent = `读取本机配置失败：${summary.error}`;
      $('#import-accounts').innerHTML = '';
      $('#import-tools-summary').textContent = '';
      $('#import-tools').innerHTML = '';
      $('#import-all').classList.add('hidden');
      return;
    }
    status.textContent = importStatusLine();
    const accounts = summary.accounts || [];
    const tools = (summary.tools || []).filter((i) => i.state === 'importable');
    $('#import-accounts').innerHTML = accounts.length
      ? accounts.map(accountRow).join('')
      : '<p class="empty-state">没有发现可以导入的账号。可以到「账号与额度」手动添加。</p>';
    const detected = detectedTools();
    $('#import-tools-summary').innerHTML = detected.length
      ? `已检测到：${detected.map((t) => esc(t.name)).join('、')} <a href="#tools">管理</a>`
      : '还没检测到 AI 工具。';
    $('#import-tools').innerHTML = tools.length ? tools.map(toolRow).join('') : '';
    $('#import-all').classList.toggle('hidden', !importableItems().length);
  }
  async function runImport(ids, opts = {}) {
    if (!ids || !ids.length) return;
    const choice = await resolveUnsaved('导入前要先处理设置页里未保存的更改。');
    if (choice === 'cancel') return;
    const msg = $('#import-msg');
    msg.textContent = '正在导入…';
    try {
      const result = await window.pet.invoke('import:run', { ids, replace: !!opts.replace });
      // 导入会在主进程改账号列表：整页 cfg / baseline 换成最新，避免之后「保存设置」把刚导入的账号覆盖掉。
      cfg = await window.pet.invoke('config:get');
      baseline = clone(cfg);
      markClean();
      setSaveState('ok', '✓ 已导入');
      importSummary = result;
      renderImport();
      renderProviders(); renderAgents(); renderAgentPresets();
      await scanEnvironment();
      const skipped = result.skipped || [];
      msg.textContent = skipped.length ? `${skipped.length} 项因为已有账号用的是另一个 Key，没有改动。` : '';
    } catch (e) { msg.textContent = '导入失败：' + e.message; }
  }
  async function rescanImport() {
    $('#import-status').textContent = '正在扫描本机…';
    $('#import-msg').textContent = '';
    await scanEnvironment();
    // 重新扫描是明确动作：跳过主进程的会话缓存，重读磁盘上的本机配置。
    await loadImportSummary(true);
  }
  $('#import-accounts').addEventListener('click', async (e) => {
    const id = e.target.dataset.import; if (id) { await runImport([id]); return; }
    const rid = e.target.dataset.replace; if (rid) {
      const name = e.target.dataset.replaceName || rid;
      if (!confirm(`用本机找到的 Key 替换「${name}」现在的 Key？`)) return;
      await runImport([rid], { replace: true });
    }
  });
  $('#import-tools').addEventListener('click', async (e) => {
    const id = e.target.dataset.import; if (id) await runImport([id]);
  });
  $('#import-all').addEventListener('click', () => runImport(importableItems().map((i) => i.id)));
  $('#import-rescan').addEventListener('click', rescanImport);

  // ---------- Notify ----------
  // 预设源名称由主进程通过 IPC 提供，渲染层不复制名称常量。
  let newsPresets = [];
  function renderNewsPresets() {
    const host = $('#news-presets');
    if (!host || !cfg) return;
    const on = !!cfg.notify.toolNews;
    host.classList.toggle('hidden', !on);
    if (!on) { host.innerHTML = ''; return; }
    const off = Array.isArray(cfg.notify.newsPresetOff) ? cfg.notify.newsPresetOff : [];
    host.innerHTML = newsPresets.map((name) => `<label><input type="checkbox" data-news-preset="${esc(name)}" ${off.includes(name) ? '' : 'checked'}> ${esc(name)}</label>`).join('');
  }
  function renderNotify() {
    document.querySelectorAll('[data-n]').forEach((el) => { const k = el.dataset.n; if (el.type === 'checkbox') el.checked = !!cfg.notify[k]; else el.value = cfg.notify[k] ?? ''; });
    renderNewsPresets();
    renderRss();
    renderNewsStatus(data && data.newsStatus);
  }
  document.querySelectorAll('[data-n]').forEach((el) => el.addEventListener('input', () => { cfg.notify[el.dataset.n] = el.type === 'checkbox' ? el.checked : el.value; markDirty(); }));
  const toolNewsInput = document.querySelector('[data-n="toolNews"]');
  if (toolNewsInput) toolNewsInput.addEventListener('input', () => renderNewsPresets());
  $('#news-presets').addEventListener('input', (e) => {
    const name = e.target.dataset.newsPreset; if (!name) return;
    if (!Array.isArray(cfg.notify.newsPresetOff)) cfg.notify.newsPresetOff = [];
    const off = cfg.notify.newsPresetOff;
    const i = off.indexOf(name);
    if (e.target.checked) { if (i >= 0) off.splice(i, 1); }
    else if (i < 0) off.push(name);
    markDirty();
  });
  window.pet.invoke('news:presets').then((r) => { newsPresets = Array.isArray(r) ? r : []; renderNewsPresets(); }).catch(() => {});
  function renderRss() {
    $('#rss-list').innerHTML = (cfg.notify.rssFeeds || []).map((f, i) => `<div class="rss-row" data-i="${i}"><input type="checkbox" data-r="enabled" ${f.enabled !== false ? 'checked' : ''}><input type="text" data-r="name" value="${esc(f.name)}" placeholder="名称" style="max-width:140px"><input type="url" data-r="url" value="${esc(f.url)}" placeholder="https://.../feed.xml"><button data-r="del">×</button></div>`).join('');
  }
  $('#rss-add').addEventListener('click', () => { (cfg.notify.rssFeeds = cfg.notify.rssFeeds || []).push({ name: '', url: '', enabled: true }); renderRss(); markDirty(); });
  function renderNewsStatus(status) {
    $('#news-status').textContent = Object.values(status || {}).map(s => `${s.ok ? '✓' : '×'} ${s.name}：${s.ok ? (s.stale ? '最近条目超过 7 天，请留意源是否停更' : '可读取') : s.error}${s.latest ? '\n最新条目：' + s.latest : ''}`).join('\n') || '尚未检查；启用并保存后会自动建立基线。';
  }
  $('#news-test').addEventListener('click', async (e) => {
    e.target.disabled = true; $('#news-status').textContent = '正在检查…';
    try {
      const status = await window.pet.invoke('news:check', cfg.notify);
      renderNewsStatus(status);
    } catch (err) { $('#news-status').textContent = '检查失败：' + err.message; }
    finally { e.target.disabled = false; }
  });
  $('#rss-list').addEventListener('input', (e) => { const row = e.target.closest('.rss-row'); const f = cfg.notify.rssFeeds[+row.dataset.i]; const k = e.target.dataset.r; f[k] = e.target.type === 'checkbox' ? e.target.checked : e.target.value; markDirty(); });
  $('#rss-list').addEventListener('click', (e) => {
    if (e.target.dataset.r !== 'del') return;
    const i = +e.target.closest('.rss-row').dataset.i; const f = cfg.notify.rssFeeds[i] || {};
    if (!confirm(`删除订阅「${f.name || f.url || '未命名'}」？${f.url ? '地址 ' + f.url + ' ' : ''}会从更新消息来源里移除，此操作无法撤销。`)) return;
    cfg.notify.rssFeeds.splice(i, 1); renderRss(); markDirty();
  });

  // ---------- Appearance ----------
  function renderAppearance() {
    const ap = cfg.appearance;
    const charOpts = meta.characters.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
    $('[data-a=character]').innerHTML = '<option value="auto">自动（跟随当前 agent）</option>' + charOpts;
    $('[data-a=favorite]').innerHTML = charOpts;
    document.querySelectorAll('[data-a]').forEach((el) => { const k = el.dataset.a; if (el.type === 'checkbox') el.checked = !!ap[k]; else el.value = ap[k] ?? ''; });
    $('#scale-val').textContent = Math.round(ap.scale * 100) + '%';
    $('#autostart').checked = !!cfg.autostart; $('#interval').value = cfg.refresh.intervalSec; $('#news-interval').value = cfg.refresh.newsIntervalMin;
    renderHandoffStyleCards();
  }
  // 交接操作样式：点卡片只切预览，保存时随 cfg.appearance 一起生效
  function renderHandoffStyleCards() {
    const cur = ['classic', 'orbit', 'edge'].includes(cfg.appearance.handoffActionStyle) ? cfg.appearance.handoffActionStyle : 'classic';
    document.querySelectorAll('#handoff-style-cards [data-style]').forEach((b) => {
      const on = b.dataset.style === cur;
      b.classList.toggle('selected', on);
      b.setAttribute('aria-pressed', String(on));
    });
  }
  $('#handoff-style-cards').addEventListener('click', (e) => {
    const card = e.target.closest('[data-style]');
    if (!card || !cfg) return;
    cfg.appearance.handoffActionStyle = card.dataset.style;
    renderHandoffStyleCards();
    markDirty();
  });
  document.querySelectorAll('[data-a]').forEach((el) => el.addEventListener('input', () => {
    const k = el.dataset.a; cfg.appearance[k] = el.type === 'checkbox' ? el.checked : (el.type === 'number' || el.type === 'range' ? Number(el.value) : el.value);
    if (k === 'scale') $('#scale-val').textContent = Math.round(el.value * 100) + '%';
    if (k === 'deepseekSkin') renderPreview();
    markDirty();
  }));
  $('#autostart').addEventListener('input', (e) => { cfg.autostart = e.target.checked; markDirty(); });
  $('#recover-pet').addEventListener('click', () => window.pet.send('pet:recover'));
  $('#interval').addEventListener('input', (e) => { cfg.refresh.intervalSec = Number(e.target.value); markDirty(); });
  $('#news-interval').addEventListener('input', (e) => { cfg.refresh.newsIntervalMin = Number(e.target.value); markDirty(); });

  function imgFor(id) {
    const ap = cfg.appearance; const custom = (ap.customImages || {})[id];
    if (custom) return custom.replace(/\\/g, '/');
    if (id === 'deepseek') return window.pet.assetsDir + (ap.deepseekSkin === 'chibi' ? '/characters/deepseek-chibi.png' : '/characters/deepseek-classic.png');
    return (meta.characterImages || {})[id] || null;
  }
  // 预览立绘按 CSS 实际尺寸（140×168，长边 168）挑档：dpr=1 时落在 256 档。
  const PREVIEW_DISPLAY_PX = 168;
  let previewObserver = null;
  function previewTieredUrl(id) {
    const img = imgFor(id);
    if (!img) return null;
    // 自定义图一律原样用：解析器要按同一写法比对，所以先把反斜杠归一成正斜杠。
    const custom = Object.values(cfg.appearance.customImages || {}).map((p) => String(p || '').replace(/\\/g, '/')).filter(Boolean);
    const tiered = window.PortraitTier
      ? window.PortraitTier.portraitTierUrl({ file: img, displayPx: PREVIEW_DISPLAY_PX, dpr: window.devicePixelRatio || 1, customImages: custom })
      : img;
    return 'file:///' + String(tiered).replace(/^\/+/, '');
  }
  // 只有滚进视口的卡片才赋 src 并解码；之前是把十几张 1254px PNG 一次性塞进 DOM（约 76MB 瞬时解码）。
  function previewObserverFor() {
    if (previewObserver) return previewObserver;
    if (typeof IntersectionObserver !== 'function') return null;
    previewObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const img = entry.target;
        previewObserver.unobserve(img);
        const src = img.dataset.src;
        if (src) { img.src = src; delete img.dataset.src; }
      }
    }, { rootMargin: '160px 0px' });
    return previewObserver;
  }
  function renderPreview() {
    const box = $('#preview');
    if (previewObserver) previewObserver.disconnect();
    const observer = previewObserverFor();
    box.textContent = '';
    for (const c of meta.characters) {
      const card = document.createElement('div');
      card.className = 'pv';
      card.dataset.mood = 'happy';
      card.dataset.id = c.id;
      const src = previewTieredUrl(c.id);
      if (src) {
        const img = document.createElement('img');
        img.alt = '';
        img.dataset.src = src;
        // 没有 IntersectionObserver 时退化为直接加载，宁可多解码也不能静默丢图。
        if (observer) observer.observe(img); else img.src = src;
        card.appendChild(img);
      } else {
        const empty = document.createElement('div');
        empty.className = 'pv-empty';
        empty.textContent = '无立绘';
        card.appendChild(empty);
      }
      const name = document.createElement('div');
      name.textContent = c.name;
      card.appendChild(name);
      const btns = document.createElement('div');
      btns.className = 'pv-btns';
      const pick = document.createElement('button');
      pick.dataset.pick = c.id;
      pick.textContent = '选图…';
      btns.appendChild(pick);
      if ((cfg.appearance.customImages || {})[c.id]) {
        const un = document.createElement('button');
        un.dataset.unpick = c.id;
        un.textContent = '还原';
        btns.appendChild(un);
      }
      card.appendChild(btns);
      box.appendChild(card);
    }
  }
  $('#preview').addEventListener('click', async (e) => {
    const pick = e.target.dataset.pick, un = e.target.dataset.unpick;
    if (pick) { const f = await window.pet.invoke('pick-file'); if (f) { cfg.appearance.customImages = cfg.appearance.customImages || {}; cfg.appearance.customImages[pick] = f; renderPreview(); markDirty(); } }
    if (un) { delete cfg.appearance.customImages[un]; renderPreview(); markDirty(); }
  });

  // ---------- Quips ----------
  function renderQuips() {
    if (!meta?.components?.modelApi?.available) return;
    cfg.quips = cfg.quips || {};
    document.querySelectorAll('[data-q]').forEach((el) => { const k = el.dataset.q; if (el.type === 'checkbox') el.checked = !!cfg.quips[k]; else el.value = cfg.quips[k] ?? ''; });
    window.pet.invoke('quips:state').then((st) => { const n = Object.values(st.counts || {}).reduce((a, b) => a + b, 0); $('#quips-msg').textContent = (st.updatedAt ? `上次 ${new Date(st.updatedAt).toLocaleString()}，已有 ${n} 句` : '还没生成过') + (st.hasKey ? '' : '（没有 DeepSeek Key）') + (st.lastError ? ' · 上次有错误' : ''); });
  }
  document.querySelectorAll('[data-q]').forEach((el) => el.addEventListener('input', () => { cfg.quips[el.dataset.q] = el.type === 'checkbox' ? el.checked : (el.type === 'number' ? Number(el.value) : el.value); markDirty(); }));
  $('#quips-gen').addEventListener('click', async () => {
    $('#quips-gen').disabled = true;
    $('#quips-msg').textContent = '正在生成…';
    try {
      const r = await window.pet.invoke('quips:generate', cfg.quips);
      $('#quips-msg').textContent = (r.ok ? '✓ ' : '✗ ') + r.message;
    } catch (e) { $('#quips-msg').textContent = '生成失败：' + e.message; }
    finally { $('#quips-gen').disabled = false; }
  });
  window.pet.on('quips:progress', (p) => { $('#quips-msg').textContent = p.text; });

  // ---------- Activity ----------
  function renderActivity() {
    $('#activity-fields').innerHTML = (environment?.activityFields || []).map(f => `<label>${esc(f.label)}<input type="${f.type === 'number' ? 'number' : 'text'}" ${f.min ? `min="${f.min}"` : ''} data-act="${esc(f.key)}" value="${esc(cfg.activity[f.key] ?? '')}" placeholder="${esc(f.suggested || '')}">${f.type !== 'number' ? `<button data-pick-activity="${esc(f.key)}" data-path-kind="${esc(f.type)}">选择</button><button data-auto-activity="${esc(f.key)}">自动</button>` : ''}</label>`).join('');
  }
  $('#activity-fields').addEventListener('input', e => { const key = e.target.dataset.act; if(key) { cfg.activity[key] = e.target.type === 'number' ? Number(e.target.value) : e.target.value; markDirty(); } });
  $('#activity-fields').addEventListener('click', async e => {
    if(e.target.dataset.autoActivity) { cfg.activity[e.target.dataset.autoActivity] = ''; renderActivity(); markDirty(); return; }
    const key = e.target.dataset.pickActivity; if(!key) return;
    const file = await window.pet.invoke(e.target.dataset.pathKind === 'file' ? 'pick-file' : 'pick-directory');
    if(file) { cfg.activity[key] = file; renderActivity(); markDirty(); }
  });
  $('#act-test').addEventListener('click', async () => { const r = await window.pet.invoke('activity:now'); $('#act-result').textContent = JSON.stringify({ active: r.active, at: r.at ? new Date(r.at).toLocaleString() : null, details: Object.fromEntries(Object.entries(r.details).map(([k, v]) => [k, v ? new Date(v).toLocaleString() : null])) }, null, 2); });

  // ---------- Agents ----------
  const AGENT_FIELDS = [['name', '名称'], ['process', '进程名（| 分隔）'], ['title', '窗口标题正则'], ['dir', '会话目录（可选）'], ['url', '网页地址'], ['image', '立绘图片路径（可选）'], ['modelFile', '模型状态文件（文本 / JSON）'], ['modelPath', 'JSON 模型字段（例如 chat.model）'], ['dbPath', '模型数据库覆盖（读取器支持时）']];
  function renderAgents() {
    cfg.agents = cfg.agents || [];
    const looks = meta.characters.filter((c) => !c.look);
    $('#agents').innerHTML = cfg.agents.map((a, i) => `<div class="card grid2" data-agent="${i}">
      ${AGENT_FIELDS.map(([k, l]) => `<label>${l} <input type="text" data-g="${k}" value="${esc(a[k] || '')}"></label>`).join('')}
      <label>借用立绘 <select data-g="look">${looks.map((c) => `<option value="${c.id}" ${a.look === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
      <div><button class="danger" data-del-agent="${i}">删除</button></div></div>`).join('');
  }
  $('#agents').addEventListener('input', (e) => { const card = e.target.closest('[data-agent]'); const k = e.target.dataset.g; if (card && k) { cfg.agents[+card.dataset.agent][k] = e.target.value; markDirty(); } });
  $('#agents').addEventListener('click', (e) => { const i = e.target.dataset.delAgent; if (i !== undefined && confirm(`删除「${cfg.agents[+i].name}」？它的识别规则、会话目录和立绘设置会一起删掉，此操作无法撤销。`)) { cfg.agents.splice(+i, 1); renderAgents(); renderAgentPresets(); markDirty(); } });
  let presets = [];
  function renderAgentPresets() {
    const left = presets.filter((p) => !(cfg?.agents || []).some((a) => a.id === p.id));
    $('#agent-preset').innerHTML = left.map((p) => `<option value="${p.id}">${esc(p.name)}${p.installed ? '（本机已装）' : ''}</option>`).join('') + '<option value="">自定义…</option>';
  }
  window.pet.invoke('agents:presets').then((r) => { presets = r; renderAgentPresets(); });
  $('#add-agent').addEventListener('click', () => {
    const p = presets.find((x) => x.id === $('#agent-preset').value);
    const { installed, ...preset } = p || {};
    cfg.agents.push(p ? preset : { id: 'agent-' + Date.now().toString(36), name: '新工具', process: '', look: 'deepseek' });
    renderAgents(); renderAgentPresets(); markDirty();
  });

  // ---------- Launch ----------
  let launchDefaults = {};
  const launchFindMiss = {};
  const KINDS = [['app', '桌面应用 (exe)'], ['store', '商店应用 (AppID)'], ['wsl-cli', 'WSL 里的 CLI'], ['cli', 'Windows CLI'], ['url', '网页']];
  const CLI_COMMANDS = { claude: 'claude', codex: 'codex', gemini: 'gemini', qwen: 'qwen' };
  function renderLaunch() {
    cfg.launch = cfg.launch || {};
    const query = ($('#launch-search').value || '').toLowerCase();
    const showAll = $('#launch-show-all').checked;
    $('#launch-list').innerHTML = meta.characters.filter(c => {
      const tool = environment?.tools.find(t => t.id === c.id);
      return (showAll || !environment || tool?.installed || tool?.configured || tool?.dataFound || cfg.launch[c.id]) && (!query || `${tool?.name || c.name} ${c.id}`.toLowerCase().includes(query));
    }).map((c) => {
      const d = launchDefaults[c.id] || {}; const u = cfg.launch[c.id] || {}; const v = { ...d, ...u };
      const custom = !!u.kind;
      const cli = v.kind === 'cli' || v.kind === 'wsl-cli';
      const workspace = cli || (v.kind === 'store' && /^OpenAI\.Codex_/.test(v.target || '')) || (v.kind === 'app' && /(?:^|[\\/])(code|cursor|windsurf|kiro|trae( cn)?|qoder( ide)?|codebuddy|workbuddy|zcode|dsh desktop)\.exe$/i.test(v.target || ''));
      const targetLabel = v.kind === 'url' ? '网页地址' : v.kind === 'store' ? '应用 AppID' : '应用路径';
      const entry = cli ? v.command : v.target;
      return `<div class="card" data-launch="${c.id}">
        <h3>${esc(environment?.tools.find(t => t.id === c.id)?.name || d.label || c.name)} <span class="hint" style="display:inline">${custom ? '手动覆盖' : '跟随本机探测'}</span></h3>
        <div class="grid2" style="display:grid;grid-template-columns:1fr 1fr;gap:4px 20px">
          <label>方式 <select data-l="kind">${KINDS.map(([k, n]) => `<option value="${k}" ${v.kind === k ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
          <label>名称 <input type="text" data-l="label" value="${esc(v.label || '')}"></label>
          ${cli ? `<label style="grid-column:1/-1">启动命令 <input type="text" data-l="command" value="${esc(v.command || '')}" placeholder="${esc(CLI_COMMANDS[c.id] || '输入已安装工具的启动命令')}"></label>` : `<label style="grid-column:1/-1">${targetLabel} <input type="text" data-l="target" value="${esc(v.target || '')}" placeholder="路径 / 网址 / 命令，自动判断方式">${v.kind === 'app' ? `<button data-pick-exe="${c.id}">选择程序…</button>` : ''}</label>`}
          ${v.kind === 'wsl-cli' ? `<label>WSL 发行版 <input type="text" data-l="distro" value="${esc(v.distro || '')}" list="wsl-distro-list" placeholder="留空 = 默认发行版，可下拉选检测到的"></label>` : ''}
          ${workspace ? `<label>默认工作目录 <input type="text" data-l="cwd" value="${esc(v.cwd || '')}" placeholder="留空使用工具默认目录"><button data-pick-workspace="${c.id}">选择文件夹…</button></label>` : ''}
          ${v.kind === 'app' || v.kind === 'store' ? `<label>已开检测（窗口标题正则） <input type="text" data-l="match" value="${esc(v.match || '')}"></label>` : ''}
        </div>
        <p class="hint" data-launch-entry style="overflow-wrap:anywhere">${custom ? '当前启动' : '自动检测'}：${esc(entry || '尚未配置，请填写启动入口')}${launchFindMiss[c.id] ? '（自动找没找到；可手动填、点「选择程序…」，或装好工具后重启桌宠再找）' : ''}</p>
        ${workspace ? `<p class="hint">支持工作区的工具会打开这个目录；交接时优先使用交接文件所在目录。${v.kind === 'wsl-cli' ? 'WSL 也可填 Linux 路径。' : ''}</p>` : '<p class="hint">此启动方式不支持指定工作区。</p>'}
        <div style="display:flex;gap:8px;margin-top:8px"><button data-find="${c.id}">帮我找</button><button data-test-launch="${c.id}">试启动</button><span class="hint" data-launch-result role="status"></span></div>
        ${custom ? `<div class="danger-row"><button class="danger" data-reset-launch="${c.id}">恢复默认</button></div>` : ''}
      </div>`;
    }).join('');
  }
  $('#launch-list').addEventListener('input', (e) => {
    const card = e.target.closest('[data-launch]'); const k = e.target.dataset.l; if (!card || !k) return;
    const id = card.dataset.launch; cfg.launch[id] = cfg.launch[id] || { ...(launchDefaults[id] || {}) };
    if (k === 'kind') {
      const old = cfg.launch[id]; const kind = e.target.value; const d = launchDefaults[id] || {};
      cfg.launch[id] = kind === d.kind ? { ...d, ...(old.cwd ? { cwd: old.cwd } : {}) } : {
        kind, label: meta.characters.find(c => c.id === id)?.name || id,
        ...(kind === 'cli' || kind === 'wsl-cli' ? { command: old.command || CLI_COMMANDS[id] || '', cwd: old.cwd || '', ...(kind === 'wsl-cli' ? { distro: old.distro || '' } : {}) } : { target: kind === 'url' ? (d.fallbackUrl || (d.kind === 'url' ? d.target : '')) : '' }),
      };
      renderLaunch();
    } else {
      cfg.launch[id][k] = e.target.value;
      if (k === 'command' || k === 'target') card.querySelector('[data-launch-entry]').textContent = '当前启动：' + (e.target.value || '尚未配置，请填写启动入口');
    }
    markDirty();
  });
  // 方式不用硬选：填的内容明确是另一类（网址 / 路径 / 命令）就在失焦时纠正过去
  $('#launch-list').addEventListener('change', (e) => {
    const card = e.target.closest('[data-launch]'); const k = e.target.dataset.l;
    if (!card || (k !== 'target' && k !== 'command')) return;
    const id = card.dataset.launch; const u = cfg.launch[id]; if (!u) return;
    const want = window.LaunchFind.judgeKind(u[k]);
    if (want && want !== u.kind) {
      const keep = { ...(u.cwd ? { cwd: u.cwd } : {}), ...(u.label ? { label: u.label } : {}) };
      cfg.launch[id] = { ...(launchDefaults[id] || {}), kind: want, ...(want === 'cli' || want === 'wsl-cli' ? { command: u.command || u.target || '' } : { target: u.target || u.command || '' }), ...keep };
      renderLaunch(); markDirty();
    }
  });
  window.pet.invoke('wsl:distros').then((ds) => { $('#wsl-distro-list').innerHTML = (ds || []).map((d) => `<option value="${esc(d)}">`).join(''); }).catch(() => {});
  $('#launch-list').addEventListener('click', async (e) => {
    const t = e.target;
    if (t.dataset.testLaunch) {
      const id = t.dataset.testLaunch;
      const result = t.closest('[data-launch]').querySelector('[data-launch-result]');
      t.disabled = true;
      try {
        const reply = await window.pet.invoke('launch:test', { id, override: cfg.launch?.[id] || null });
        result.textContent = reply.ok ? '已发起启动' : reply.message || '启动失败';
      } catch (error) { result.textContent = '启动失败：' + error.message; }
      finally { t.disabled = false; }
      return;
    }
    if (t.dataset.resetLaunch) {
      const id = t.dataset.resetLaunch; const name = meta.characters.find((c) => c.id === id)?.name || id;
      if (!confirm(`把「${name}」的启动入口恢复成内置默认值？当前填写的路径 / 命令会被清掉，此操作无法撤销。`)) return;
      delete cfg.launch[id]; renderLaunch(); markDirty();
    }
    if (t.dataset.find) {
      const id = t.dataset.find;
      t.disabled = true; t.textContent = '找中…';
      const found = await window.pet.invoke('launch:find', id).catch(() => null);
      // 找到了且当前自定义是个空壳（没填入口）就撤掉覆盖，让自动检测接管；有自定义入口时不覆盖
      const u = cfg.launch[id];
      if (found && (!u || (!u.target && !u.command))) { delete cfg.launch[id]; markDirty(); }
      launchFindMiss[id] = !found;
      launchDefaults = await window.pet.invoke('launch:defaults');
      renderLaunch();
    }
    if (t.dataset.pickExe) { const f = await window.pet.invoke('pick-file'); if (f) { const id = t.dataset.pickExe; cfg.launch[id] = cfg.launch[id] || { ...(launchDefaults[id] || {}) }; cfg.launch[id].target = f; cfg.launch[id].kind = 'app'; renderLaunch(); markDirty(); } }
    if (t.dataset.pickWorkspace) { const folder = await window.pet.invoke('pick-directory'); if (folder) { const id = t.dataset.pickWorkspace; cfg.launch[id] = cfg.launch[id] || { ...(launchDefaults[id] || {}) }; cfg.launch[id].cwd = folder; renderLaunch(); markDirty(); } }
  });

  // ---------- Notifications ----------
  // 列表按稳定 key 增量更新：数据没变就一个 DOM 都不碰（保住 hover / 选中 / 键盘焦点 / 滚动位置），
  // 只有字段真的变了才补丁对应节点，条目增删才增删节点。
  const NOTIF_EMPTY_TEXT = '还没有消息。额度重置、送额度、模型上新和你真正发起的交接会出现在这里。测试用的临时交接不会再记进来。';
  const nItemBaseKey = (n) => String(n.id || n.key || [n.ts, n.title, n.body, n.link || '', n.claimKey || ''].join('\u0000'));
  const nItemSig = (n, pending) => JSON.stringify([n.read ? 1 : 0, n.ts, n.title ?? '', visibleMessage(n.body), n.link || '', n.claimKey && pending.has(n.claimKey) ? 1 : 0]);
  let nListState = { ready: false, isEmpty: false, keys: [], sigs: [], nodes: [], emptyNode: null };

  function createNotifNode(n, pending) {
    const el = document.createElement('div');
    const t = document.createElement('span'); t.className = 't';
    const b = document.createElement('div'); b.className = 'b';
    const title = document.createElement('b');
    const msg = document.createElement('span'); msg.className = 'msg';
    b.appendChild(title); b.appendChild(msg);
    el.appendChild(t); el.appendChild(b);
    el._parts = { t, b, title, msg, link: null, claim: null };
    patchNotifNode(el, n, pending);
    return el;
  }
  function patchNotifNode(el, n, pending) {
    const p = el._parts;
    const cls = 'n-item' + (n.read ? '' : ' unread');
    if (el.className !== cls) el.className = cls;
    const stamp = new Date(n.ts).toLocaleString();
    if (p.t.textContent !== stamp) p.t.textContent = stamp;
    const head = String(n.title ?? '');
    if (p.title.textContent !== head) p.title.textContent = head;
    const body = visibleMessage(n.body);
    if (p.msg.textContent !== body) p.msg.textContent = body;
    if (n.link) {
      if (!p.link) {
        p.b.appendChild(document.createTextNode(' '));
        p.link = document.createElement('a'); p.link.href = '#'; p.link.textContent = '打开';
        p.b.appendChild(p.link);
      }
      if (p.link.dataset.link !== String(n.link)) p.link.dataset.link = String(n.link);
    } else if (p.link) { p.link.remove(); p.link = null; }
    const wantClaim = !!(n.claimKey && pending.has(n.claimKey));
    if (wantClaim && !p.claim) {
      p.b.appendChild(document.createTextNode(' '));
      p.claim = document.createElement('a'); p.claim.href = '#'; p.claim.dataset.claim = String(n.claimKey); p.claim.textContent = '已领取';
      p.b.appendChild(p.claim);
    } else if (!wantClaim && p.claim) { p.claim.remove(); p.claim = null; }
  }
  function renderNotifications() {
    const list = (data && data.notifications) || [];
    const pending = new Set(((data && data.giftClaims) || []).filter((c) => !c.claimed && !c.resolved).map((c) => c.key));
    // 角标同样只在变化时才写：数据推送很频繁，没必要每次都换掉文本节点。
    const unread = list.filter((n) => !n.read).length;
    const badge = $('#unread');
    if (badge.textContent !== String(unread)) badge.textContent = String(unread);
    badge.classList.toggle('hidden', !unread);

    // key 里带出现序号，防止两条内容完全一样的通知互相顶掉
    const seen = new Map();
    const keys = list.map((n) => { const base = nItemBaseKey(n); const c = seen.get(base) || 0; seen.set(base, c + 1); return c ? base + '#' + c : base; });
    const sigs = list.map((n) => nItemSig(n, pending));
    const prev = nListState;
    const isEmpty = list.length === 0;
    if (prev.ready && prev.isEmpty === isEmpty && prev.keys.length === keys.length
      && prev.keys.every((k, i) => k === keys[i] && prev.sigs[i] === sigs[i])) return; // 完全没变：一个 DOM 都不碰

    const box = $('#n-list');
    if (isEmpty) {
      for (const node of prev.nodes) node.remove();
      if (!prev.emptyNode) {
        const p = document.createElement('p');
        p.className = 'hint';
        p.textContent = NOTIF_EMPTY_TEXT;
        prev.emptyNode = p;
      }
      box.textContent = '';
      box.appendChild(prev.emptyNode);
      nListState = { ready: true, isEmpty: true, keys: [], sigs: [], nodes: [], emptyNode: prev.emptyNode };
      return;
    }
    if (prev.isEmpty && prev.emptyNode) prev.emptyNode.remove();

    const prevIndex = new Map(prev.keys.map((k, i) => [k, i]));
    const reused = new Set();
    const nodes = list.map((n, i) => {
      const j = prevIndex.get(keys[i]);
      const node = j === undefined ? null : prev.nodes[j];
      if (!node) return createNotifNode(n, pending);
      reused.add(j);
      if (prev.sigs[j] !== sigs[i]) patchNotifNode(node, n, pending);
      return node;
    });
    for (let j = 0; j < prev.nodes.length; j += 1) if (!reused.has(j)) prev.nodes[j].remove();
    nodes.forEach((node, i) => { const cur = box.children[i]; if (cur !== node) box.insertBefore(node, cur || null); });
    nListState = { ready: true, isEmpty: false, keys, sigs, nodes, emptyNode: prev.emptyNode };
  }
  $('#n-list').addEventListener('click', (e) => { const l = e.target.dataset.link; if (l) { e.preventDefault(); window.pet.send('open-external', l); } const ck = e.target.dataset.claim; if (ck) { e.preventDefault(); window.pet.send('gift:claim', ck); } });
  $('#n-read').addEventListener('click', () => window.pet.send('notifications:read'));
  $('#n-clear').addEventListener('click', () => { if (confirm('清空全部消息？已读和未读记录都会删掉，此操作无法撤销。')) window.pet.send('notifications:clear'); });

  // ---------- Save ----------
  // 每个写 cfg 的入口都已显式 markDirty()，这里不再挂推断式 input 监听：那会在每次按键对整份
  // config 跑 configDiff + JSON.stringify，白白消耗 CPU。
  $('#save').addEventListener('click', async () => {
    $('#save').disabled = true; setSaveState('', '保存中…');
    try { await persistSettings(); markClean(); setSaveState('ok', '✓ 已保存'); }
    catch(e) { setSaveState('error', '保存失败：' + e.message); }
    finally { $('#save').disabled = false; }
  });

  // ---------- Init ----------
  // 首启引导和「关于 → 重新打开引导」共用同一套保存/完成回调；是否自动弹由 onboarding.js 判定。
  const guideHooks = {
    invoke: (name, p) => window.pet.invoke(name, p),
    apply: (patch) => applyGuidePatch(patch),
    done: (openSkills) => {
      renderProviders(); window.pet.send('refresh');
      if (openSkills) { goto('takeover'); $('#skill-tools').closest('details').open = true; }
    },
  };
  function openGuide(reopen) {
    if (!cfg || !meta) { $('#restart-guide-msg').textContent = '设置还没加载完，稍后再试。'; return; }
    $('#restart-guide-msg').textContent = '';
    window.PetOnboarding.mount({ cfg, meta, reopen: !!reopen, ...guideHooks });
  }
  $('#restart-guide').addEventListener('click', () => openGuide(true));
  window.pet.on('data', (d) => { data = d; applyTheme(d); renderProviderStatus(); renderHiddenProviders(); renderNotifications(); });
  // 主进程首次启动自动导入写完盘后会发 config:changed：设置页那时可能还拿着导入前的快照（首启先开导入页、后跑自动导入）。
  // 干净时重读配置并重渲染；有未保存更改时不动 cfg，免得冲掉用户正在编辑的内容，也不弹窗打扰。
  window.pet.on('config:changed', async () => {
    if (!cfg || dirty) return;
    let next = null;
    try { next = await window.pet.invoke('config:get'); } catch (_) { return; }
    if (!next || dirty) return; // 读盘期间用户可能已经开始编辑
    cfg = next;
    baseline = clone(cfg);
    renderProviders();
    renderAgents();
    if (importSummary) loadImportSummary();
    if (environment) scanEnvironment();
  });
  window.pet.on('notification', () => { window.pet.invoke('notifications:list').then((l) => { data = data || {}; data.notifications = l; renderNotifications(); }); });
  // ---------- 在线更新（设置 → 关于） ----------
  // 状态机在主进程 updater.js；这里只按 phase 换文案与按钮显隐，不轮询、不重建整页。
  const UPDATE_RELEASES_URL = 'https://github.com/akane-503/ai-pet/releases/latest';
  let lastUpdate = null;
  function updateVersionsText(s) {
    const current = (s && s.current) || (lastUpdate && lastUpdate.current) || '—';
    const latest = (s && s.latest) || (lastUpdate && lastUpdate.latest) || '—';
    return '当前版本 ' + current + ' · 最新版本 ' + latest;
  }
  // 上次检查时间：用本地 HH:MM，不引库；checkedAt 为 0/空表示从未检查，不显示。
  function lastCheckedText(checkedAt) {
    const at = Number(checkedAt);
    if (!Number.isFinite(at) || at <= 0) return '';
    const d = new Date(at);
    return ' · 上次检查 ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }
  function updateStatusText(s) {
    const st = s || {};
    const current = st.current || (lastUpdate && lastUpdate.current) || '';
    const latest = st.latest || (lastUpdate && lastUpdate.latest) || '';
    const checked = lastCheckedText(st.checkedAt);
    switch (st.phase) {
      case 'dev': return '开发版不检查更新';
      case 'checking': return current ? '正在检查更新…（当前 ' + current + '）' : '正在检查更新…';
      case 'not-available': return (current ? '已是最新版本（' + current + '）' : '已是最新版本') + checked;
      case 'available': return '发现新版本 ' + (latest || '') + (current ? '（当前 ' + current + '）' : '') + checked;
      case 'downloading': return '正在下载 ' + (latest ? latest + '… ' : '') + Math.max(0, Math.min(100, Math.round(Number(st.percent) || 0))) + '%';
      case 'downloaded': return (latest ? latest + ' ' : '') + '已下载，重启即可安装' + checked;
      case 'error': return '检查失败：' + (st.error || '未知错误') + checked;
      default: return '尚未检查';
    }
  }
  function renderUpdate(s) {
    if (!s) return;
    lastUpdate = {
      current: s.current || (lastUpdate && lastUpdate.current) || '',
      latest: s.latest || (lastUpdate && lastUpdate.latest) || '',
    };
    $('#update-versions').textContent = updateVersionsText(s);
    $('#update-status').textContent = updateStatusText(s);
    $('#update-download').classList.toggle('hidden', s.phase !== 'available');
    $('#update-install').classList.toggle('hidden', s.phase !== 'downloaded');
    // 手动安装包入口始终可见；检查/安装出错时更显眼。
    $('#update-manual').classList.toggle('primary', s.phase === 'error');
    const busy = s.phase === 'checking' || s.phase === 'downloading';
    $('#update-check').disabled = busy;
    $('#update-check').textContent = s.phase === 'available' || s.phase === 'not-available' || s.phase === 'downloaded' ? '重新检查' : '检查更新';
  }
  function initUpdates() {
    const updates = window.updates;
    if (!updates) { $('#update-status').textContent = '当前页面不支持检查更新'; return; }
    const fail = (error) => renderUpdate({ phase: 'error', error: error && error.message || '未知错误' });
    updates.onState(renderUpdate);
    // 打开关于页立即回读主进程已有状态，不等下一轮自动检查或手动点「检查更新」。
    updates.state().then(renderUpdate).catch(fail);
    $('#update-check').addEventListener('click', () => { updates.check().then(renderUpdate).catch(fail); });
    $('#update-download').addEventListener('click', () => { updates.download().then(renderUpdate).catch(fail); });
    $('#update-install').addEventListener('click', () => { updates.install().then(renderUpdate).catch(fail); });
    $('#update-manual').addEventListener('click', () => window.pet.send('open-external', UPDATE_RELEASES_URL));
  }
  initUpdates();
  (async () => {
    meta = await window.pet.invoke('meta');
    cfg = await window.pet.invoke('config:get');
    baseline = clone(cfg);
    applyTheme(data && data.colors ? data : { character: cfg.appearance.character === 'auto' ? (data && data.character) || cfg.appearance.favorite : cfg.appearance.character });
    $('#about-meta').textContent = `版本 ${meta.version} · Electron ${meta.electron} · 窗口吸附 ${meta.snapAvailable ? '可用' : '不可用（koffi 未加载）'} · 程序目录 ${meta.root}`;
    renderComponents();
    // 向导先挂上：本机扫描（launch:defaults）可能要几秒，不能让首启先看见半张设置页
    openGuide(false);
    const st = await window.pet.invoke('state:get');
    data = { ...(data || {}), snapshots: st.snapshots, ledgers: st.ledgers, notifications: st.notifications, newsStatus: st.newsStatus, giftClaims: st.giftClaims };
    renderProviders(); renderNotify(); renderAppearance(); renderActivity(); renderAgents(); renderNotifications();
    // 渲染时会把 null 的默认值补成空数组/对象；吸收进 baseline，保存时才不会带上无关 diff
    baseline = clone(cfg);
    goto(pendingDestination || (location.hash || '#tools').slice(1));
    pendingDestination = '';
    // 「启动方式」依赖本机扫描结果，放到最后填，不挡首启和额度设置
    launchDefaults = await window.pet.invoke('launch:defaults');
    renderLaunch();
  })().catch(e => { $('#environment-status').textContent = '设置初始化失败：' + e.message; });
})();
