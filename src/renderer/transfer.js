'use strict';
(() => {
  const $=s=>document.querySelector(s), esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
  let flow=window.TransferFlow.initial(),data=null,busy=false,polls=0,loadSequence=0,workspaceInfo=null,probing=false,probeSequence=0,pickModel='',modelHtml='',summaryArmed=false;
  // 状态行按语义分色：进度=中性、错误=危险、成功=完成。文案没变就不重复写 DOM。
  const STATUS_KINDS=['progress','error','ok'];
  function setStatus(text,kind){
    const el=$('#status');
    if(el.textContent!==text)el.textContent=text;
    for(const k of STATUS_KINDS)el.classList.toggle('status-'+k,k===kind);
  }
  // 「更多方式」只在换了视图时收起：同视图内的动作（例如在来源页再点一次「更换」）保持展开态
  const act=action=>{const before=flow.view;flow=window.TransferFlow.change(flow,action);setStatus('');summaryArmed=false;if(flow.view!==before)$('#more').open=false;if(action.type==='session'){workspaceInfo=null;probing=false;probeSequence++;}render();if(action.type==='session')locateWorkspace();if(action.type==='sessions'||action.type==='sources'||action.type==='pick')reload();};
  // 列表只在「数据集合本身」变化时重建（首次渲染、条目增删）；搜索过滤只切 hidden。
  // 按钮节点身份不变 ⇒ hover 不闪断、键盘焦点不丢、滚动位置不跳、已选条目仍在。
  const targetList={sig:null,rows:[],empty:null},sessionList={sig:null,rows:[],empty:null},sourceList={sig:null,rows:[],empty:null};
  const listHtml={
    targets:data=>data.tools.map(t=>`<button class="choice" data-target="${t.index}"><strong>${esc(t.label)}</strong><small>${esc(t.kindLabel)} · ${t.workspace?'带目录':'仅指令'}${t.models&&t.models.length?` · ${t.models.length} 个模型`:''}</small></button>`).join(''),
    sessions:data=>data.sessions.map(s=>`<button class="choice" data-session="${esc(s.file)}"><strong>${esc(s.name)}</strong><small>${esc([s.project,s.fresh].filter(Boolean).join(' / '))}</small>`).join(''),
    sources:data=>(data.sources||[]).map(s=>`<button class="choice" data-source="${esc(s.kind)}"><strong>${esc(s.label)}</strong></button>`).join(''),
  };
  // 用渲染出来的标记当签名：任一影响外观的字段变了就重建，没变就复用既有节点
  function syncList(cache,box,html,items,textOf){
    if(cache.sig!==html){
      box.innerHTML=html+'<p hidden></p>';
      cache.sig=html;
      const buttons=box.querySelectorAll('button');
      cache.rows=items.map((item,i)=>({button:buttons[i],text:textOf(item),item}));
      cache.empty=box.querySelector('p');
    }
    return cache;
  }
  function showRows(cache,match,emptyText){
    let shown=0;
    // hidden 只在真的翻转时才写：连续打字时绝大多数行的命中结果没变，不必每键重写一遍
    for(const row of cache.rows){const hit=match(row.text);if(row.button.hidden!==!hit)row.button.hidden=!hit;if(hit)shown++;}
    cache.shown=shown;
    if(cache.empty){if(cache.empty.textContent!==emptyText)cache.empty.textContent=emptyText;if(cache.empty.hidden!==(shown>0))cache.empty.hidden=shown>0;}
  }
  function render() {
    if(!data)return;
    for(const view of ['targets','sessions','modes','sources'])$('#'+view).hidden=flow.view!==view;
    $('#back').hidden=flow.view==='targets';
    const tool=data.tools.find(t=>t.index===flow.target), session=flow.session;
    $('#heading').textContent=flow.view==='sources'?'选择来源工具':flow.view==='sessions'?'选择来源会话':flow.view==='modes'?`${tool?.label||'目标工具'} · 接手方式`:'转接工具';
    // 只在「看起来不能用」的时候解释一句：没读来源 / 没有别的工具可选
    const canSwitch = (data.sources || []).some(s => !s.current);
    const intro=!data.readable?(canSwitch ? '选择来源工具后继续。' : '尚未找到来源会话。请先打开要转接的对话。')
      :!data.tools.length?'可在设置的「启动方式」添加目标工具。':'';
    $('#intro').textContent=intro;$('#intro').hidden=!intro;
    $('#source-name').textContent=session?.name||workspaceInfo?.name||data.autoName||data.sourceLabel||'尚未识别来源工具';
    $('#source-project').textContent=session?.project||data.sourceLabel||'';
    $('.source').title=[session?.name||data.autoName||'',session?.project||data.sourceLabel||''].filter(Boolean).join('\n');
    $('#change-source').disabled=!canSwitch;
    $('#change-source').hidden=!canSwitch;
    // 首页来源区给一条直达会话列表的路：「更换」只到来源工具页，再点一次才能挑会话，入口太绕
    $('#pick-session').hidden=flow.view!=='targets'||!data.readable;
    $('#pick-session').disabled=!data.readable;
    const project=workspaceInfo?.project||'';
    $('#workspace').hidden=!data.readable;
    $('#workspace').textContent='工作区：'+(project?project.replace(/[\\/]+$/,'').split(/[\\/]/).pop():probing?'自动定位中…':'由接手 AI 自动定位');
    $('#workspace').title=project||'无需手动选目录；接手 AI 会先从来源记录定位项目，再开始工作';
    const targetScroll=$('#target-list').scrollTop,sessionScroll=$('#session-list').scrollTop;
    const query=$('#search').value.toLowerCase();
    syncList(targetList,$('#target-list'),listHtml.targets(data),data.tools,t=>t.label.toLowerCase());
    showRows(targetList,text=>text.includes(query),data.tools.length?'没有匹配的工具。':'没有可转接的其他工具。');
    // 多模型 harness（pi 等）：接手方式页给一个启动模型下拉，默认它当前在用的模型
    const withModels=flow.view==='modes'?data.tools.find(t=>t.index===flow.target&&t.models&&t.models.length):null;
    $('#model-row').hidden=!withModels;
    if(withModels){if(!pickModel||!withModels.models.some(m=>m.id===pickModel))pickModel=withModels.currentModel||withModels.models[0].id;
      // 选项与当前值都没变就不重建下拉：modes 视图里每次 render 都重建会打断原生下拉的展开态
      const html=withModels.models.map(m=>`<option value="${esc(m.id)}" ${m.id===pickModel?'selected':''}>${esc(m.name)}${m.provider?' · '+esc(m.provider):''}</option>`).join('');
      if(html!==modelHtml){modelHtml=html;$('#model-select').innerHTML=html;}}
    else pickModel='';
    const sessionQuery=$('#session-search').value.toLowerCase();
    syncList(sessionList,$('#session-list'),listHtml.sessions(data),data.sessions,s=>`${s.name} ${s.project}`.toLowerCase());
    showRows(sessionList,text=>!sessionQuery||text.includes(sessionQuery),data.loading?'正在读取来源会话…':data.sessions.length?'没有匹配的会话。':'没有读到会话。可返回使用自动识别，或重新打开此窗口检查。');
    // 选中态是流程状态而不是数据：只在既有按钮上切 class，不因此重建
    for(const row of sessionList.rows)row.button.classList.toggle('selected',!!session&&session.file===row.button.dataset.session);
    // 来源页复用 .choices/.choice，当前来源标 selected；没有可选项时给与首页一致的提示
    syncList(sourceList,$('#source-list'),listHtml.sources(data),data.sources||[],s=>s.label.toLowerCase());
    showRows(sourceList,()=>true,(data.sources||[]).length?'':'尚未找到可读取的来源会话。');
    for(const row of sourceList.rows)row.button.classList.toggle('selected',!!row.item&&!!row.item.current);
    $('#target-list').scrollTop=targetScroll;$('#session-list').scrollTop=sessionScroll;
    $('#start-direct').disabled=busy||probing||!data.readable;
    $('#start-summary').disabled=busy||probing||!data.canSummarize;
    $('#summary-option').hidden=!data.canSummarize;
    $('#start-direct').hidden=!data.readable;
    $('#more').hidden=!data.canSummarize && !data.hasFile;
    // DS 总结会把会话材料发给 DeepSeek API：先把按钮本身变成确认态，说清发什么、去哪里
    $('#start-summary-label').textContent=summaryArmed?'确认：把会话材料发给 DeepSeek API':'DS 总结后接手';
    $('#start-summary-hint').textContent=summaryArmed?'再点一次确认；点「直接接手」或返回即可取消':'使用 API，会发送会话材料';
    $('#start-file').hidden=!data.hasFile;
    // 用哪个交接文件要说出来：latest.txt 里最后一条可能来自别的项目
    $('#start-file').textContent=data.hasFile?`接手已有交接文件${data.fileDir?`（${data.fileDir}）`:''}`:'';
    $('#start-file').title=data.file?`用的是最近一次交接：${data.file}`:'';
    applyColors(data.colors);
    requestSize();
  }
  // 根变量只在值真的变了才写：render() 每敲一个键就跑一次，无条件 setProperty 等于每键三次整文档样式失效
  const COLOR_KEYS=['--line','--text','--hint'],appliedColors=[null,null,null];
  function applyColors(colors){
    if(!colors)return;
    for(let i=0;i<COLOR_KEYS.length;i++){const v=colors[i];if(appliedColors[i]===v)continue;appliedColors[i]=v;document.documentElement.style.setProperty(COLOR_KEYS[i],v);}
  }
  // 决定菜单高度的全部输入：视图、可见行数、各段文案长度与折叠态、窗口高度。
  // 这组值没变 ⇒ 高度不会变 ⇒ 不排 rAF、不读布局（scrollHeight/clientHeight 会强制同步布局）。
  const SIZE_TEXT=['#intro','#source-name','#source-project','#workspace','#status','#start-file','#start-summary-label','#start-summary-hint'];
  const SIZE_FLAGS=['#intro','#back','#targets','#sessions','#modes','#model-row','#start-file','#pick-session','#more','#summary-option','#start-direct','#change-source','#workspace'];
  function currentSizeKey(){
    let key=flow.view+'|'+(targetList.shown??-1)+'|'+(sessionList.shown??-1)+'|'+$('#more').open+'|'+innerHeight;
    for(const sel of SIZE_TEXT)key+='|'+$(sel).textContent.length;
    for(const sel of SIZE_FLAGS)key+='|'+(($(sel).hidden)?0:1);
    return key;
  }
  let resizeFrame=0,requestedSize=null,sizeKey=null;
  function requestSize(force){
    if(!data)return;
    const key=currentSizeKey();
    if(!force&&key===sizeKey)return;
    sizeKey=key;
    cancelAnimationFrame(resizeFrame);resizeFrame=requestAnimationFrame(()=>{
      const menu=$('.menu'),list=flow.view==='targets'?$('#target-list'):flow.view==='sessions'?$('#session-list'):flow.view==='sources'?$('#source-list'):null;
      let height=menu.scrollHeight;
      if(list){
        const overhead=height-list.clientHeight;
        height=overhead+Math.min(248,list.scrollHeight);
        const maxHeight=Math.max(40,Math.min(248,innerHeight-14-overhead))+'px';
        if(list.style.maxHeight!==maxHeight)list.style.maxHeight=maxHeight;
      }else if(flow.view==='modes'){
        const mode=$('#modes'),overhead=height-mode.clientHeight;
        height=overhead+mode.scrollHeight;
        const modeMax=Math.max(60,innerHeight-14-overhead)+'px';
        if(mode.style.maxHeight!==modeMax)mode.style.maxHeight=modeMax;
      }
      const size={height:Math.ceil(height)+14};
      // 只在真的变了才上报：主进程改窗口 → resize 事件 → 又测一次，量到同一个高度就不再发，
      // measure → resize → measure 的回环到此为止（±1px 只吸收取整抖动）。
      if(requestedSize&&Math.abs(requestedSize.height-size.height)<=1)return;
      requestedSize=size;
      window.pet.send('transfer:size',size);
    });
  }
  // 折叠态与窗口尺寸变了必须重量：这两条路径不走 render()，不能只靠尺寸键判断
  $('#more').addEventListener('toggle',()=>requestSize(true));
  window.addEventListener('resize',()=>requestSize(true));
  async function locateWorkspace(){
    if(!data?.readable||probing)return;
    const sequence=++probeSequence,selection=flow.session?.file||null;probing=true;render();
    try{const result=await window.pet.invoke('transfer:workspace',{session:selection});if(sequence===probeSequence)workspaceInfo=result;}
    catch(_){if(sequence===probeSequence)workspaceInfo={project:'',delegated:true};}
    finally{if(sequence===probeSequence){probing=false;render();}}
  }
  // 一轮加载 = 一次 transfer:data + 最多 60 次续轮。轮次号让上一轮遗留的定时器作废，
  // 计数在一轮结束时归零，所以第二轮（用户点「更换」重新读来源会话）拿回完整的 60 次预算。
  async function load(sequence){
    if(sequence!==loadSequence)return;
    try {const next=await window.pet.invoke('transfer:data');if(sequence!==loadSequence)return;data=next;render();if(!workspaceInfo&&!probing)locateWorkspace();if(data.loading&&polls++<60)setTimeout(()=>load(sequence),700);else polls=0;}
    catch(e){if(sequence===loadSequence)setStatus('读取失败：'+e.message,'error');}
  }
  function reload(){const sequence=++loadSequence;polls=0;return load(sequence);}
  async function start(mode) {
    if(busy||probing)return;busy=true;summaryArmed=false;render();setStatus('正在启动接手…','progress');
    try {const r=await window.pet.invoke('transfer:start',{target:flow.target,mode,session:flow.session?.file||null,model:pickModel});if(!r.ok)throw Error(r.error);setStatus('已启动接手，正在关闭菜单…','ok');window.pet.send('transfer:close');}
    catch(e){busy=false;render();setStatus(e.message,'error');}
  }
  // 换来源工具：主进程校验并重算 payload，这里用返回值整页重画，再按新来源定位工作区/续轮会话扫描
  async function switchSource(kind) {
    if(busy||probing)return;
    busy=true;setStatus('正在切换来源…','progress');render();
    try {
      const next=await window.pet.invoke('transfer:source',{kind});
      if(!next||next.ok===false)throw new Error((next&&next.error)||'切换来源失败');
      const sequence=++loadSequence;polls=0;
      data=next;
      flow=window.TransferFlow.change(flow,{type:'source',kind});
      workspaceInfo=null;probing=false;probeSequence++;pickModel='';summaryArmed=false;
      $('#session-search').value='';
      $('#more').open=false;
      render();
      if(!workspaceInfo&&!probing)locateWorkspace();
      if(data.loading)load(sequence);
    } catch(e) { setStatus('切换来源失败：'+(e&&e.message||e),'error'); }
    finally { busy=false;render(); }
  }
  $('#target-list').addEventListener('click',e=>{const b=e.target.closest('[data-target]');if(b){act({type:'target',target:Number(b.dataset.target)});$('#start-direct').focus();}});
  $('#session-list').addEventListener('click',e=>{const b=e.target.closest('[data-session]');if(b)act({type:'session',session:data.sessions.find(s=>s.file===b.dataset.session)});});
  $('#change-source').addEventListener('click',()=>act({type:'sources'}));
  $('#pick-session').addEventListener('click',()=>act({type:'pick'}));
  $('#source-list').addEventListener('click',e=>{const b=e.target.closest('[data-source]');if(b)switchSource(b.dataset.source);});
  $('#auto-source').addEventListener('click',()=>act({type:'session',session:null}));
  $('#back').addEventListener('click',()=>act({type:'back'}));
  $('#search').addEventListener('input',render);
  $('#session-search').addEventListener('input',()=>{$('#session-list').scrollTop=0;render();});
  $('#start-direct').addEventListener('click',()=>{summaryArmed=false;start('direct');});
  // 危险动作二次确认：第一次只进入确认态（按钮自己写清「会发什么到哪里」），第二次才真的发 transfer:start
  $('#start-summary').addEventListener('click',()=>{if(busy||probing||!data?.canSummarize)return;if(!summaryArmed){summaryArmed=true;render();return;}summaryArmed=false;start('summary');});
  $('#start-file').addEventListener('click',()=>{summaryArmed=false;start('file');});
  $('#more').addEventListener('toggle',()=>{if(!$('#more').open&&summaryArmed){summaryArmed=false;render();}});
  $('#model-select').addEventListener('change',e=>{pickModel=e.target.value;});
  $('#close').addEventListener('click',()=>window.pet.send('transfer:close'));
  window.addEventListener('keydown',e=>{if(e.key==='Escape'){if(flow.view==='targets')window.pet.send('transfer:close');else act({type:'back'});}});
  reload();
})();
