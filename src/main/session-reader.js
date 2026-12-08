'use strict';
// Standalone, read-only reader. Also shipped outside asar so a receiving AI can run it.
const fs = require('node:fs');
const path = require('node:path');
const MAX_BYTES = 131072;
function normalizeWorkspace(value) {
  let s=String(value||'');
  if(/^file:\/\//i.test(s)){try{s=require('node:url').fileURLToPath(s);}catch(_){return '';}}
  s=s.replace(/^\\\\\?\\UNC\\/i,'\\\\').replace(/^\\\\\?\\/,'').replace(/^\/([a-z]:[\\/])/i,'$1');
  return /^(?:[a-z]:[\\/]|\\\\)/i.test(s)?path.win32.normalize(s):s;
}
function referenceKey(ref) {
  const m=/^(zcode|cursor|minimax|qoder):(.+?)(?:#([^#]+))?$/.exec(String(ref));
  let file=normalizeWorkspace(m?m[2]:ref).replace(/\\/g,'/');
  if(process.platform==='win32')file=file.toLowerCase();
  return (m?m[1]+':':'')+file+(m&&m[3]?'#'+m[3]:'');
}
function codexMetadata(file) {
  const {DatabaseSync}=require('node:sqlite');
  let dir=path.dirname(file);
  for(let i=0;i<8;i++) {
    const dbFile=path.join(dir,'state_5.sqlite');
    if(fs.existsSync(dbFile)) {
      let db;
      try {
        db=new DatabaseSync(dbFile,{readOnly:true});
        const m=/^\/mnt\/([a-z])\/(.*)$/i.exec(file);
        const candidate=normalizeWorkspace(m?m[1].toUpperCase()+':\\'+m[2].replace(/\//g,'\\'):file);
        return db.prepare('select cwd,title from threads where rollout_path = ? collate nocase or rollout_path = ? collate nocase or rollout_path = ? collate nocase limit 1').get(file,candidate,'\\\\?\\'+candidate)||null;
      } catch(_) {return null;} finally {if(db)db.close();}
    }
    const parent=path.dirname(dir);if(parent===dir)break;dir=parent;
  }
  return null;
}
function parseRef(value) {
  const raw = String(value || '').trim().replace(/^"(.*)"$/, '$1');
  // qoder 引用直接指向 jsonl 文件，不需要 #id；zcode/cursor/minimax 是 sqlite 会话，必须带 #id。
  const m = /^(zcode|cursor|minimax|qoder):(.+?)(?:#([^#]+))?$/.exec(raw);
  if (m && m[1] !== 'qoder' && !m[3]) throw new Error(`${m[1]}: 会话引用必须带 #会话 id`);
  const kind = m ? m[1] : /\.jsonl\.zstd$/i.test(raw) ? 'dsh' : 'jsonl';
  let file = localPath(m ? m[2] : raw);
  if (!file || /[\r\n\0]/.test(file) || !path.isAbsolute(file)) throw new Error('来源必须是本机绝对路径或 zcode:/cursor:/minimax:/qoder: 会话引用');
  let repaired = false;
  if (!fs.existsSync(file)) {
    // 某些输入框吞掉 Users/<name> 与隐藏目录间的分隔符；只在唯一候选存在时修复。
    const candidate = file.replace(/([\\/]Users[\\/][^\\/]+?)(\.(?:zcode|cursor))([\\/])/i, '$1/$2$3');
    if (candidate !== file && fs.existsSync(candidate)) { file = candidate; repaired = true; }
    else throw new Error('找不到来源文件：' + file);
  }
  if (!fs.statSync(file).isFile()) throw new Error('来源不是文件');
  const id = m ? (m[3] || '') : '';
  return { kind, file, id, ref: m ? `${kind}:${file}${id ? '#' + id : ''}` : file, repaired };
}
function textOf(c) { return typeof c === 'string' ? c : Array.isArray(c) ? c.filter(x => x && /^(text|input_text|output_text)$/.test(x.type)).map(x => x.text || '').join('\n') : ''; }
// 只保留工具输入里的路径证据，不把命令、凭据或大段参数放进接手元数据。
function workspaceHints(input) {
  const hints = [], seen = new Set();
  const add = (key,value) => {
    value=normalizeWorkspace(value);
    if (typeof value !== 'string' || value.length > 2048 || !/^(?:[a-z]:[\\/]|\/|\\\\)/i.test(value)) return;
    const id=key+':'+value; if(!seen.has(id)) {seen.add(id);hints.push({[key]:value});}
  };
  const visit = (value, depth = 0) => {
    if(depth>8) return;
    if(typeof value==='string') {
      try { if(value.trim().startsWith('{')) visit(JSON.parse(value),depth+1); } catch(_) {}
      for(const m of value.matchAll(/\b(workdir|work_dir|cwd)["']?\s*:\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/g)) {
        try {add('workdir',m[2][0]==='"'?JSON.parse(m[2]):m[2].slice(1,-1).replace(/\\\\/g,'\\'));} catch(_) {}
      }
      for(const m of value.matchAll(/(?:^|[;&\n]|\b)(?:cd(?:\s+\/d)?|Set-Location|Push-Location)\s+(?:(?:-LiteralPath|-Path)\s+)?("[^"\r\n]+"|'[^'\r\n]+'|[a-z]:[\\/][^\s;&]+|\/[^\s;&]+)/gi)) add('workdir',m[1].replace(/^["']|["']$/g,''));
      return;
    }
    if(!value || typeof value!=='object') return;
    for(const [key,v] of Object.entries(value)) {
      if(/^(workdir|work_dir|cwd)$/.test(key)) add('workdir',v);
      else if(/^(file_path|filePath|path)$/.test(key)) add('file_path',v);
      else if(typeof v==='object'||typeof v==='string') visit(v,depth+1);
    }
  };
  visit(input); return hints.slice(0,16);
}
function cursorHeaders(db, id, data) {
  const inline = data && Array.isArray(data.fullConversationHeadersOnly) ? data.fullConversationHeadersOnly : [];
  if (inline.length || !id) return inline;
  const rows = db.prepare('select key, value from cursorDiskKV where key like ?').all('composerConvHeaders:' + id + ':%');
  rows.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const out = []; const seen = new Set();
  for (const row of rows) {
    let chunk; try { chunk = JSON.parse(String(row.value)); } catch (_) { continue; }
    if (!Array.isArray(chunk)) continue;
    for (const h of chunk) {
      if (!h || !h.bubbleId || seen.has(h.bubbleId)) continue;
      seen.add(h.bubbleId); out.push(h);
    }
  }
  return out;
}
function readSession(value, { limit = 18, maxBytes = MAX_BYTES } = {}) {
  const ref = parseRef(value);
  limit = Math.max(2, Math.min(60, Number(limit) || 18));
  maxBytes = Math.max(4096, Math.min(MAX_BYTES, Number(maxBytes) || MAX_BYTES));
  const result = { ...ref, project: '', title: '', messages: [], workspaceHints: [], truncated: false, indexed: false };
  if (ref.kind === 'zcode' || ref.kind === 'cursor' || ref.kind === 'minimax') {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(ref.file, { readOnly: true });
    try {
      if (ref.kind === 'zcode') {
        const session = db.prepare('select directory,title from session where id=?').get(ref.id);
        if (!session) throw new Error('指定的 ZCode 会话不存在');
        result.project = session.directory || ''; result.title = session.title || '';
        // 即使尾部消息全是汇报，也从同一会话最近的工具调用取有界路径证据。
        const inputs = db.prepare("select substr(json_extract(data,'$.state.input'),1,16384) input from part where session_id=? and json_valid(data) and json_extract(data,'$.type')='tool' order by time_created desc,rowid desc limit 80").all(ref.id);
        for(const row of inputs.reverse()) result.workspaceHints.push(...workspaceHints(row.input));
        const rows = db.prepare('select id,data from message where session_id=? order by time_created desc,rowid desc limit ?').all(ref.id, limit + 1);
        result.truncated = rows.length > limit;
        for (const row of rows.slice(0, limit).reverse()) {
          const role = JSON.parse(row.data).role;
          if (!['user', 'assistant'].includes(role)) continue;
          const parts = db.prepare("select json_extract(data,'$.type') type, substr(json_extract(data,'$.text'),-?) text, length(json_extract(data,'$.text')) size, json_extract(data,'$.tool') tool, json_extract(data,'$.state.status') status, substr(json_extract(data,'$.state.output'),-2048) output from part where session_id=? and message_id=? and json_valid(data) and json_extract(data,'$.type') in ('text','tool') order by time_created,rowid limit 80").all(maxBytes, ref.id, row.id);
          const texts = parts.flatMap(p => {
            if (p.size > maxBytes) result.truncated=true;
            if (p.type==='tool') return [`[工具 ${p.tool||'unknown'}：${p.status||'未知状态'}，输出尾部]${p.output||''}`];
            return typeof p.text==='string' && p.text ? [p.text] : [];
          });
          if (texts.length) result.messages.push({ role, text: texts.join('\n') });
        }
      } else if (ref.kind === 'minimax') {
        const session = db.prepare('select title, workspace_dir, project_workspace_dir from local_runtime_sessions where session_id = ?').get(ref.id);
        if (!session) throw new Error('指定的 MiniMax Code 会话不存在');
        result.title = session.title || '';
        result.project = session.workspace_dir || session.project_workspace_dir || '';
        if (result.project) result.indexed = true;
        const rows = db.prepare('select role, data_json from local_runtime_message_rows where session_id = ? order by created_at_ms desc, id desc limit ?').all(ref.id, limit + 1);
        result.truncated = rows.length > limit;
        for (const row of rows.slice(0, limit).reverse()) {
          let d; try { d = JSON.parse(row.data_json); } catch (_) { continue; }
          const text = String((d && d.msg_content) || '').trim();
          if (!text) continue;
          const role = String((d && d.role) || row.role || '').toLowerCase();
          result.messages.push({ role: role === 'assistant' ? 'assistant' : 'user', text });
        }
      } else {
        const row = db.prepare('select value from cursorDiskKV where key=?').get('composerData:' + ref.id);
        if (!row) throw new Error('指定的 Cursor 会话不存在');
        const data = JSON.parse(row.value);
        result.title = data.name || '';
        const uri=data.workspaceIdentifier?.uri||data.workspaceUri;
        result.project = data.workspaceIdentifier?.fsPath || (typeof uri==='string'?uri:uri?.fsPath||uri?.path) || data.workspacePath || '';
        if (result.project) result.indexed = true;
        const headers = cursorHeaders(db, ref.id, data);
        const query = db.prepare("select substr(coalesce(json_extract(value, '$.text'), ''), 1, ?) text from cursorDiskKV where key=? and json_valid(value)");
        const textual = [];
        for (const h of headers) {
          if (!h || !h.bubbleId) continue;
          const bubble = query.get(maxBytes, `bubbleId:${ref.id}:${h.bubbleId}`);
          const text = bubble && bubble.text ? String(bubble.text) : '';
          if (text.length >= maxBytes) result.truncated = true;
          if (text) textual.push({ role: h.type === 1 ? 'user' : 'assistant', text });
        }
        // 尾部经常是没有正文的工具气泡。窗口里要留住最近一条用户原话，否则接手方看不到当前任务。
        let window = textual.slice(-limit);
        if (window.length < textual.length) result.truncated = true;
        if (!window.some((m) => m.role === 'user')) {
          for (let i = textual.length - window.length - 1; i >= 0; i--) {
            if (textual[i].role !== 'user') continue;
            window = [textual[i], ...window.slice(-(limit - 1))];
            result.truncated = true;
            break;
          }
        }
        result.messages.push(...window);
      }
    } finally { db.close(); }
  } else {
    const fd = fs.openSync(ref.file, 'r');
    const readAt = (offset,length) => { const b=Buffer.alloc(Math.max(0,length)); if(b.length&&offset>=0)fs.readSync(fd,b,0,b.length,offset); return b; };
    // DSH 每追加一段写一个独立 zstd 帧：按帧头切开逐帧解；半截帧跳过，不影响后面的
    const dshText = (buf) => {
      const decompress = require('node:zlib').zstdDecompressSync;
      if (!decompress) throw new Error('DSH 压缩会话需要 Node 24+ 的 zstd 支持，请使用普通交接或可用的解压工具');
      const positions=[]; for(let i=0;i+4<=buf.length;i++) if(buf.readUInt32LE(i)===0xFD2FB528) positions.push(i);
      if(!positions.length) return '';
      positions.push(buf.length); let text='', frame=positions[0];
      for(let i=1;i<positions.length;i++) {
        try { text += decompress(buf.subarray(frame,positions[i]),{maxOutputLength:MAX_BYTES*8}).toString('utf8'); frame=positions[i]; }
        catch(_) { /* 写入中的半截帧或假魔数，跳过 */ }
      }
      return text;
    };
    // 会话尾部至少要有一个带原文的用户消息，才算读到了「当前任务」；只有工具调用不算
    const DSH_USER = /"type":"user\/message"/;
    let tail;
    try {
      const size = fs.fstatSync(fd).size;
      if (ref.kind === 'dsh') {
        // session 事件（带 cwd）只写在文件头，尾部窗口里通常已经没有它：工作区得单独从头里取，
        // 否则 DSH 来源永远定位不到项目，只能让接手 AI 自己找
        const head = dshText(readAt(0, Math.min(size, 65536)));
        for(const line of head.split(/\r?\n/)) { try { const d=JSON.parse(line); if(d.type==='session'&&d.cwd) { result.project=d.cwd; result.indexed=true; break; } } catch(_) {} }
        // 尾部可能被大段工具输出占满，把用户/助手消息挤出窗口：逐级放大再读，最多 2 MiB
        for(let bytes=maxBytes;;bytes*=4) {
          const start=Math.max(0,size-bytes);
          tail=dshText(readAt(start,size-start));
          result.truncated=start>0;
          if(DSH_USER.test(tail)||start===0||bytes>=16*MAX_BYTES) break;
        }
      } else {
        const start = Math.max(0, size - maxBytes);
        if (start > 0) {
          const head = readAt(0, Math.min(MAX_BYTES,size));
          for(const line of head.toString('utf8').split(/\r?\n/)) { try { const d=JSON.parse(line); const p=d.payload||d.message||d; if(p.cwd||d.cwd) {result.project=p.cwd||d.cwd;break;} } catch(_) {} }
        }
        tail = readAt(start, size - start).toString('utf8');
        result.truncated = start > 0;
        if (start > 0) tail = tail.slice(tail.indexOf('\n') + 1);
      }
    } finally { fs.closeSync(fd); }
    for (const line of tail.split(/\r?\n/)) {
      try {
        const d = JSON.parse(line), p = d.payload || d.message || d;
        // Qoder 首行的 workspace-directories 才是它打开的项目；行内 cwd 只是运行目录。
        if (ref.kind === 'qoder' && d.type === 'workspace-directories' && Array.isArray(d.directories) && d.directories[0]) {
          result.project = String(d.directories[0]);
          continue;
        }
        if (!result.project) result.project = p.cwd || d.cwd || '';
        if (p.type === 'function_call'||p.type==='custom_tool_call') {
          const input=p.arguments||p.input||'';
          result.workspaceHints.push(...workspaceHints(input));
          result.messages.push({role:'assistant',text:`[工具调用 ${p.name||'tool'}] ${String(input).slice(0,2048)}`});
        }
        if (p.type==='function_call_output'||p.type==='custom_tool_call_output') result.messages.push({role:'assistant',text:'[工具输出尾部] '+String(p.output||'').slice(-2048)});
        for(const c of Array.isArray(p.content)?p.content:[]) if(c.type==='tool_use'||c.type==='function_call') result.workspaceHints.push(...workspaceHints(c.input||c.arguments));
        if (ref.kind==='dsh') {
          const data=d.data||{};
          if(d.type==='tool/call') result.workspaceHints.push(...workspaceHints(data.arguments));
          if(d.type==='user/message' && (!data.source||data.source.kind==='user')) {const text=textOf(data.content);if(text)result.messages.push({role:'user',text});}
          if(d.type==='assistant/message') {
            const text=textOf(data.message?.content);
            if(text)result.messages.push({role:'assistant',text});
            // 工具型回复（reasoning + tool-call）没有正文：留一行调用名，接手方才知道刚才在干什么，
            // 也能保证尾部只剩工具回合时不至于「没有可读文本」
            else {
              const calls=(Array.isArray(data.message?.content)?data.message.content:[]).filter(c=>c&&/^tool[-_]call$/.test(String(c.type))).map(c=>c.name).filter(Boolean);
              if(calls.length)result.messages.push({role:'assistant',text:`[工具调用 ${[...new Set(calls)].join(', ')}]`});
            }
          }
          continue;
        }
        let role = p.role || (d.type === 'user' || d.type === 'assistant' ? d.type : '');
        const text = d.type === 'event_msg' && p.type === 'user_message' ? (role = 'user', p.message) : textOf(p.content);
        if (['user','assistant'].includes(role) && text) result.messages.push({ role, text });
      } catch (_) { /* partial/unknown line */ }
    }
    if (result.messages.length > limit) { result.messages = result.messages.slice(-limit); result.truncated = true; }
  }
  // Bound rendered text and retain the newest messages; oversized messages carry explicit truncation.
  let remaining = maxBytes;
  result.messages = result.messages.reverse().flatMap(m => {
    if (remaining <= 0) { result.truncated = true; return []; }
    if (Buffer.byteLength(m.text) > remaining) { m.text = Buffer.from(m.text).subarray(-remaining).toString('utf8'); m.truncated = true; result.truncated = true; }
    remaining -= Buffer.byteLength(m.text); return [m];
  }).reverse();
  if(ref.kind==='jsonl') {
    const metadata=codexMetadata(ref.file);
    if(metadata?.cwd){result.project=metadata.cwd;result.indexed=true;}
    if(metadata?.title)result.title=metadata.title;
  }
  result.project=normalizeWorkspace(result.project);
  // 工具自己的配置目录不是项目；不能把目标 AI 开进内部工作区。
  result.cwd = result.project;
  result.workspaceHints = result.workspaceHints.slice(-160);
  if (/(?:^|[\\/])\.(?:codex|claude|zcode|dsh|handoff)(?:[\\/]|$)/i.test(result.project)) result.project='';
  if (!result.messages.length) throw new Error('指定会话尾部没有可读文本；请扩大指定会话范围或使用普通交接');
  return result;
}
function localPath(value) {
  const input = String(value || '').replace(/^\/{2}(?=wsl(?:\.localhost|\$)[\\/])/i, '\\\\');
  const normalized = normalizeWorkspace(input);
  if (process.platform === 'win32') return normalized;
  const drive = /^([a-z]):[\\/](.*)$/i.exec(normalized);
  if (drive && process.env.WSL_DISTRO_NAME) return '/mnt/' + drive[1].toLowerCase() + '/' + drive[2].replace(/\\/g, '/');
  const unc = /^\\\\wsl(?:\.localhost|\$)\\([^\\]+)(?:\\(.*))?$/i.exec(normalized);
  if (unc && unc[1].toLowerCase() === (process.env.WSL_DISTRO_NAME || '').toLowerCase()) return '/' + (unc[2] || '').replace(/\\/g, '/');
  return normalized;
}

function within(root, target) {
  const relative = path.relative(root, target);
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
}

function directory(value) {
  const local = localPath(value);
  if (!path.isAbsolute(local)) return '';
  try {
    const real = fs.realpathSync(local);
    return real !== path.parse(real).root && real !== require('node:os').homedir() && fs.statSync(real).isDirectory() ? real : '';
  } catch (_) { return ''; }
}

function gitAt(cwd, args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  return require('node:child_process').spawnSync('git', ['-c', 'core.fsmonitor=false', ...args], {
    cwd, encoding: 'utf8', env: { ...env, GIT_OPTIONAL_LOCKS: '0' },
    timeout: 1500, maxBuffer: 131072, windowsHide: true
  });
}

function worktree(cwd) {
  const result = gitAt(cwd, ['rev-parse', '--show-toplevel']);
  if (result.error && result.error.code !== 'ENOENT') throw new Error('Git 工作树查询失败或超出预算');
  return result.status === 0 ? directory(result.stdout.trim()) : '';
}

function navigationRoot(session, requested) {
  const recorded = directory(session.project);
  const hints = [...new Set(session.workspaceHints.map(hint => directory(hint.workdir)).filter(Boolean))];
  const explicit = directory(requested);
  if (requested && !explicit) throw new Error('工作区路径无效或在此环境不可访问');
  const source = recorded || (hints.length === 1 ? hints[0] : '');
  const sourceTree = source && worktree(source);
  const explicitTree = explicit && worktree(explicit);
  if (source && explicit && (sourceTree || source) !== (explicitTree || explicit)) {
    throw new Error('指定工作区与来源会话位于不同工作树');
  }
  const root = sourceTree || explicitTree || explicit || source;
  if (!root) throw new Error('无法确定来源工作区，请核对会话元数据后以 --workspace 指定绝对路径');
  return { root, git: Boolean(sourceTree || explicitTree) };
}

function safeEntry(root, relative) {
  try {
    const candidate = path.resolve(root, relative);
    if (!within(root, candidate)) return null;
    const real = fs.realpathSync(candidate);
    if (path.relative(candidate, real) || !within(root, real)) return null;
    return { real, stat: fs.statSync(real) };
  } catch (_) { return null; }
}

function overview(session, workspace) {
  let location;
  try { location = navigationRoot(session, workspace); }
  catch (_) { return undefined; }
  if (!location.git) return undefined;
  const { root } = location;
  const head = gitAt(root, ['rev-parse', '--verify', 'HEAD']);
  const branch = gitAt(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  const staged = gitAt(root, ['diff', '--cached', '--no-ext-diff', '--no-renames', '--name-only', '-z', '--diff-filter=ACMRT', '--']);
  const paths = new Map();
  let limited = session.truncated || staged.status !== 0 || Boolean(staged.error);
  function add(candidate, reason) {
    if (!path.isAbsolute(candidate) || !within(root, candidate)) return;
    const relative = path.relative(root, candidate);
    if (!relative || /[\x00-\x1f:]/.test(relative) || relative.split(path.sep).some(part => part.toLowerCase() === '.git')) return;
    const name = relative.split(path.sep).join('/');
    if (paths.has(name)) {
      const evidence = paths.get(name);
      if (!evidence.includes(reason)) evidence.push(reason);
      return;
    }
    if (paths.size >= 12) { limited = true; return; }
    const entry = safeEntry(root, relative);
    if (!entry?.stat.isFile()) return;
    for (let parent = path.dirname(entry.real); parent !== root; parent = path.dirname(parent)) {
      if (fs.existsSync(path.join(parent, '.git'))) return;
    }
    paths.set(name, [reason]);
  }
  for (const hint of [...session.workspaceHints].reverse()) {
    if (hint.file_path) add(localPath(hint.file_path), 'session');
  }
  if (!staged.error && staged.status === 0) {
    for (const name of staged.stdout.split('\0').filter(Boolean)) {
      add(path.join(root, name), 'staged');
    }
  }
  return {
    root,
    ...(head.status === 0 ? { head: head.stdout.trim() } : {}),
    ...(branch.status === 0 ? { branch: branch.stdout.trim() } : {}),
    scopes: [...paths].map(([scope, evidence]) => ({ scope, evidence })),
    limited
  };
}

const NAV_MAX_FILES = 160;
const NAV_MAX_BYTES = 1024 * 1024;
const NAV_FILE_BYTES = 32 * 1024;
const NAV_MAX_RESULTS = 30;

function navigate(session, { workspace, scope, find = '' }) {
  const { root, git } = navigationRoot(session, workspace);
  if (!scope || path.isAbsolute(scope) || path.win32.isAbsolute(scope) ||
      /[\x00-\x1f:]/.test(scope) || scope.split(/[\\/]/).some(part => ['.', '..', '.git'].includes(part.toLowerCase()))) {
    throw new Error('请通过 --scope 指定工作树内的相对文件或子目录');
  }
  if (find.length > 160 || /[\x00-\x1f]/.test(find)) throw new Error('--find 需要一行不超过 160 字的文字或符号');
  const selected = safeEntry(root, scope);
  if (!selected || (!selected.stat.isFile() && !selected.stat.isDirectory())) throw new Error('范围不存在，或通过符号链接/联接指向其它位置');
  const selectedTree = worktree(selected.stat.isDirectory() ? selected.real : path.dirname(selected.real));
  if (selectedTree && selectedTree !== root) throw new Error('范围属于另一个工作树');
  const relative = path.relative(root, selected.real).split(path.sep).join('/');
  const results = [];
  let scanned = 0, bytes = 0, limited = false;
  function inspect(name) {
    if (scanned >= NAV_MAX_FILES || bytes >= NAV_MAX_BYTES || results.length >= NAV_MAX_RESULTS) {
      limited = true;
      return false;
    }
    scanned++;
    const entry = safeEntry(root, name);
    if (!entry?.stat.isFile()) return true;
    if (!find) { results.push({ path: name }); return true; }
    const length = Math.min(NAV_FILE_BYTES, NAV_MAX_BYTES - bytes, entry.stat.size);
    if (length < entry.stat.size) limited = true;
    const fd = fs.openSync(entry.real, 'r');
    const buffer = Buffer.alloc(length);
    try {
      bytes += fs.readSync(fd, buffer, 0, length, 0);
    } finally { fs.closeSync(fd); }
    if (buffer.includes(0)) return true;
    const lines = buffer.toString('utf8').split(/\r?\n/);
    if (length < entry.stat.size) lines.pop();
    for (const [index, line] of lines.entries()) {
      if (!line.includes(find)) continue;
      if (results.length >= NAV_MAX_RESULTS) { limited = true; break; }
      const start = Math.max(0, line.indexOf(find) - 50);
      results.push({ path: name, line: index + 1, text: line.slice(start, start + 240) });
    }
    return true;
  }
  if (selected.stat.isFile()) inspect(relative);
  else if (git) {
    const listed = gitAt(root, ['--literal-pathspecs', 'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', relative]);
    if (listed.status !== 0 || listed.error) throw new Error('Git 文件列表超限或无法读取，请缩小 --scope');
    for (const name of new Set(listed.stdout.split('\0').filter(Boolean))) {
      if (!inspect(name)) break;
    }
  } else {
    // 非 Git 项目只接受明确文件，避免把忽略规则未知的目录展开。
    throw new Error('Git 不可用或工作区不是 Git 项目，请将 --scope 缩小为明确文件');
  }
  return { root, git, scope: relative, results, scanned, limited };
}

if (require.main === module) {
  try {
    const { values } = require('node:util').parseArgs({
      options: {
        from: { type: 'string' }, workspace: { type: 'string' }, scope: { type: 'string' },
        find: { type: 'string' }, overview: { type: 'boolean' }, limit: { type: 'string' }, bytes: { type: 'string' }
      }
    });
    if (!values.from) throw new Error('用法：node session-reader.js --from <会话引用> [--overview | --scope <相对路径> [--find <文字>]]');
    if (values.scope === '' || (values.scope === undefined && values.find !== undefined)) throw new Error('--find 需要同时指定 --scope');
    if (values.scope && values.overview) throw new Error('--overview 与 --scope 请分别使用');
    if (values.workspace !== undefined && !values.scope && !values.overview) throw new Error('--workspace 需要配合 --overview 或 --scope');
    const session = readSession(values.from, { limit: values.limit, maxBytes: values.bytes });
    const result = values.scope ? navigate(session, values) : session;
    if (values.overview) result.navigation = overview(session, values.workspace);
    console.log(JSON.stringify(result, null, 2));
  } catch (e) { console.error(e.message); process.exitCode = 1; }
}
module.exports = { parseRef, readSession, normalizeWorkspace, referenceKey, navigate };
