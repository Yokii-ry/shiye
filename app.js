// UI never receives member names. All file work stays in a dedicated worker.
import {validateCategories, categoryTitles, fold, pairedRuleTitle} from './categories.js';
import {setupAccount, restore, canRevise, revise} from './account.js';

const portable = typeof __SHIYE_WORKER__ === 'string';
let profile = null;
const el = id => document.getElementById(id);
const standalone = window.navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
const touchApple = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const supported = location.protocol === 'https:' || (location.protocol === 'http:' && ['localhost','127.0.0.1'].includes(location.hostname));
const sections = ['home','result','busy','error','library'];
let library = null;
let focusAfterPlan;
let categories=[], terms=[];
let libraryPair=null, revisionUrl=null, savingRules=false, draftId=0;
let output, worker, grouping, genre, ready = false, starting = false, replanning = false;
let workerGeneration=0, cancelWorkerStart=null;
function lockInputs(locked) {
  el('choose').disabled=locked;
  el('demo').disabled=locked;
  el('taskMode').disabled=locked;
  el('manageRules').disabled=locked;
}
const later = (promise, ms = 12000) => new Promise((resolve,reject)=>{
  const timer = setTimeout(()=>reject(new Error('timeout')),ms);
  promise.then(value=>{clearTimeout(timer); resolve(value);}, reason=>{clearTimeout(timer);reject(reason);});
});
function display(id) {
  for (const name of sections) el(name).hidden = name !== id;
  scrollTo(0, 0);
}
function size(n) {
  const k = n < 1024 ? 0 : n < 1048576 ? 1 : n < 1073741824 ? 2 : 3;
  return (n / (1024 ** k)).toLocaleString('zh-CN',{maximumFractionDigits:1}) + ' ' + ['B','KB','MB','GB'][k];
}
function revoke() {
  if (output) URL.revokeObjectURL(output);
  output = null;
  el('download').removeAttribute('href');
  el('download').removeAttribute('download');
  el('source').value = '';
  el('baseSource').value = '';
  clearFolderChoices();
  library = null;
}
function reset() {
  closeRevision();
  discardDraft();
  libraryPair=null;
  categories=[]; terms=[];
  revoke();
  worker?.postMessage({action:'clear'});
  el('details').replaceChildren();
  el('notes').replaceChildren();
  el('problem').textContent = '';
  el('portion').style.removeProperty('transform');
  for(const key of ['otherCounts','packed','saved','noteSummary','formatHint','partsNote','reviewNote','delta','meterText','stageInfo']) el(key).textContent='';
  el('preserveCategories').checked=el('keepFormats').checked=true;
  el('preserveCategories').disabled=el('keepFormats').disabled=false;
  el('sortingHint').textContent='';
  el('formatRow').hidden=el('partsNote').hidden=el('reviewNote').hidden=el('delta').hidden=true;
  el('meter').removeAttribute('value');
  focusAfterPlan=null;
  el('more').open=false;
  el('modes').removeAttribute('aria-busy');
  el('sampleTag').hidden=true;
  el('editTerms').disabled=el('modes').disabled=el('build').disabled=false;
  el('termStatus').textContent='';
  replanning=false;
  for (const id of ['sourceCount','excluded','retained']) el(id).textContent = '';
  updateTask();
  display('home');
  if (!worker && ready) startWorker().then(current=>{if(current) el('choose').focus({preventScroll:true});}).catch(unavailable);
  else if (ready) el('choose').focus({preventScroll:true});
}
function fail(message) {
  revoke();
  el('problem').textContent = message;
  display('error');
  el('errorTitle').focus({preventScroll:true});
}
function formatNumber(num) {return Number(num || 0).toLocaleString('zh-CN');}
function detail(label, value, folder = false, border = false) {
  const row = document.createElement('div'), dt = document.createElement('dt'), dd = document.createElement('dd');
  if (folder) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
    const use = document.createElementNS(svg.namespaceURI, 'use');
    use.setAttribute('href','#folder');
    svg.setAttribute('aria-hidden','true');
    svg.append(use); dt.append(svg);
  }
  if (border) row.className = 'break';
  dt.append(label);dd.textContent = value;
  row.append(dt, dd);el('details').append(row);
}
function render({counts: c, packed, skipped, termCount, keepFormats, incremental, count, libraryPair:pair}) {
  libraryPair=pair || null;
  const labels=libraryPair || grouping;
  const rules=currentRules();
  el('editTerms').hidden = !genre;
  el('editTerms').querySelector('span').textContent=profile?'个人分类规则':'分类规则';
  el('termStatus').textContent = rules.length ? rules.length+' 组规则' : profile?'添加':' '+(termCount ? '已设 '+termCount+' 个词' : '可选');
  el('caption').textContent=incremental ? '更新预览' : '整理预览';
  el('receiptTitle').textContent=incremental ? (count===1?'单包更新 · 去重清单':'原书库 + '+formatNumber(count-1)+' 个新包') : count>1 ? '合并 '+formatNumber(count)+' 个压缩包' : '去重清单';
  el('delta').hidden=!incremental;
  el('delta').textContent=incremental ? '新增 '+formatNumber(c.added_files)+' 个　·　更新 '+formatNumber(c.updated_files)+' 个' : '';
  el('formatRow').hidden=!c.groups_with_multiple_formats;
  el('keepFormats').checked=keepFormats;
  el('formatHint').textContent=formatNumber(c.groups_with_multiple_formats)+' 组同名书有多种格式'+(keepFormats?'':'，将跨格式去重');
  el('partsNote').hidden=!c.titles_with_separate_parts;
  el('partsNote').textContent=c.titles_with_separate_parts ? '已分开保留 '+formatNumber(c.titles_with_separate_parts)+' 组分卷、章节或番外' : '';
  const uncertain=(c.groups_needing_version_review||0)+(c.groups_with_distinct_title_notes||0);
  const review=uncertain+(c.files_with_conflicting_genre_tags||0)+(c.conflicting_version_date_labels||0)+skipped;
  el('reviewNote').hidden=!review;
  el('reviewNote').textContent=review ? '需确认 '+formatNumber(review)+' 项'+
    (uncertain?' · 疑似重复 '+formatNumber(uncertain)+' 组已同时保留':'') : '';
  el('sortingRow').hidden=!genre || !incremental;
  el('sortingHint').textContent=genre && incremental ? (el('preserveCategories').checked ? formatNumber(c.category_kept_from_library)+' 个新版本沿用原分类' : '按本次规则重新分类') : '';
  if (pair) el('sortingHint').textContent='只用原来的两个文件夹，关闭后可分到更多目录';
  el('sourceCount').textContent=formatNumber(c.source_files);
  el('excluded').textContent=formatNumber(c.duplicate_files_excluded);
  el('retained').textContent=formatNumber(c.retained_files);
  el('portion').style.transform = 'scaleX(' + (c.source_files ? c.retained_files/c.source_files : 0) + ')';
  el('details').replaceChildren();
  if (genre && c.category_totals && !pair) {
    const titles=categoryTitles(rules,grouping);
    c.category_totals.forEach((n,i)=>detail(titles[i],formatNumber(n)+' 个',true));
  } else if (genre) {
    detail(labels.title,formatNumber(c.collection_files)+' 个',true);
    detail(labels.otherTitle,formatNumber(c.other_files)+' 个',true);
  } else detail('保留原目录',formatNumber(c.directory_entries_written-1)+' 个子目录',true);
  el('sizeTitle').textContent='保留项压缩大小';
  el('packed').textContent=size(packed);
  el('otherCounts').textContent='疑似重复 '+formatNumber(uncertain)+' 组，需确认 '+formatNumber(review)+' 项，保留附件 '+formatNumber(c.retained_supplementary_files)+' 个。';
  const notes = el('notes');
  notes.replaceChildren();
  const note = (number, text) => {
    if(!number) return;
    const li = document.createElement('li');
    li.textContent = formatNumber(number)+' '+text;
    notes.append(li);
  };
  note(skipped,'项被跳过，可能是隐藏、加密、链接或路径异常的条目。');
  note(c.groups_with_multiple_formats,keepFormats?'组同名书已按格式分别保留。':'组同名书已跨格式比较，较旧的格式可能不在新包内。');
  note(c.groups_with_unresolved_versions_preserved,'组同名书籍保留多个版本，作者不同或新旧难分。');
  note(c.groups_with_distinct_title_notes,'组同名文件的附注不同，已分开保留。');
  note(c.volume_labels_added,'个文件从目录名补入卷次，防止再次整理时丢卷。');
  note(c.files_with_conflicting_genre_tags,'个文件的分类信息有冲突，已归入「'+labels.otherTitle+'」。');
  note(c.conflicting_version_date_labels,'个文件的日期标记有冲突，已按版本日期未知处理。');
  note((c.output_abnormal_times_replaced_from_version_date||0)+(c.output_abnormal_times_estimated_from_parent||0),'个异常时间已按版本或上级目录日期补正。');
  note(c.output_times_unknown,'个文件缺少可用日期，将使用 ZIP 起始日期。');
  note(c.flattened_name_collisions_renamed||c.source_duplicate_member_paths,'个重名文件已加副本编号，避免覆盖。');
  notes.hidden = !notes.children.length;
  el('noteSummary').textContent=skipped ? '跳过 '+formatNumber(skipped)+' 项，查看详情' :
    c.files_with_conflicting_genre_tags ? formatNumber(c.files_with_conflicting_genre_tags)+' 个分类冲突，查看详情' :
    (notes.children.length ? '整理详情 · '+notes.children.length+' 条提示' : '查看整理详情');
  el('printFinish').hidden=true;
  el('build').disabled=false;
  el('prepare').hidden = false;
  el('save').hidden = true;
  if(replanning){
    replanning=false;
    el('editTerms').disabled=el('modes').disabled=el('preserveCategories').disabled=el('keepFormats').disabled=false;
    el('modes').removeAttribute('aria-busy');
    if(document.activeElement===document.body) (focusAfterPlan || document.querySelector('input[name=mode]:checked')).focus({preventScroll:true});
    focusAfterPlan=null;
    return;
  }
  el('more').open=Boolean(review);
  display('result');
  el('caption').focus({preventScroll:true});
}
function prepared(blob) {
  revoke();
  output = URL.createObjectURL(blob);
  el('download').href = output;
  el('download').download='myFolder.zip';
  el('receiptTitle').textContent='已核对目录和时间';
  el('caption').textContent='新 ZIP 已生成';
  el('sizeTitle').textContent='压缩包大小';
  el('packed').textContent=size(blob.size);
  el('printFinish').hidden=false;
  el('saved').textContent='请等系统保存完成后再清空。';
  el('save').hidden = false;
  el('prepare').hidden = true;
  display('result');
  el('caption').focus({preventScroll:true});
}
function stopWorker() {
  workerGeneration++;
  worker?.terminate();
  worker=null;
  // Settle the old startup and cancel its timeout, even if it never sent
  // ready. A superseded attempt may not stop a newer worker.
  cancelWorkerStart?.();
  cancelWorkerStart=null;
}
async function startWorker() {
  lockInputs(true);
  stopWorker();
  const current=workerGeneration;
  const initializedTask=new Promise((resolve, reject) => {
    cancelWorkerStart=resolve;
    const url = portable ? URL.createObjectURL(new Blob([__SHIYE_WORKER__],{type:'text/javascript'})) : './worker.js';
    let task;
    try { task = new Worker(url, {type:portable?'classic':'module', name:'shiye-local'}); }
    finally { if (portable) URL.revokeObjectURL(url); }
    worker = task;
    // Local WebKit rejects blob: reads in a worker spawned by a file URL.
    // Relay only the precise header/directory ranges requested by the parser.
    const hostRead = portable && location.protocol==='file:' &&
      /AppleWebKit/.test(navigator.userAgent) && !/Chrom(e|ium)/.test(navigator.userAgent);
    task.postMessage({action:'init',profile,hostRead});
    let initialized = false;
    task.onmessage = ({data}) => {
      if (task !== worker) return;
      if (hostRead && data.kind==='readBlock') {
        data.block.arrayBuffer().then(buffer=>{
          if(task===worker) task.postMessage({action:'block',id:data.id,buffer},[buffer]);
        }).catch(()=>{ if(task===worker) task.postMessage({action:'block',id:data.id}); });
        return;
      }
      if (data.kind === 'invalid') { reject(new Error('profile')); return; }
      if (data.kind === 'ready') {
        grouping = data.grouping;
        el('groupHelp').hidden = !grouping.editable;
        el('personalHelp').hidden = grouping.editable;
        initialized = true;
        lockInputs(!ready);
        resolve();
      } else if (data.kind === 'error') fail(data.message);
      else if (data.kind === 'folders') showFolders(data);
      else if (data.kind === 'progress') updateProgress(data);
      else if (data.kind === 'preview') render(data);
      else if (data.kind === 'output') prepared(data.blob);
    };
    task.onmessageerror = task.onerror = event => {
      event.preventDefault();
      if (task !== worker) return;
      task.terminate();
      worker = null;
      if (!initialized) reject(new Error('worker'));
      else fail('整理线程已停止。请检查本机空间，或用较小的 ZIP 重试。');
    };
  });
  try {
    await later(initializedTask);
    return current===workerGeneration;
  } catch(error) {
    if(current!==workerGeneration) return false;
    throw error;
  } finally {
    if(current===workerGeneration) cancelWorkerStart=null;
  }
}
function updateMode() {
  el('state').className='ready';
  el('manageRules').hidden=!profile;
  el('state').textContent = profile ? '个人 · 离线就绪' : '离线已就绪';
  el('brand').setAttribute('aria-label',profile ? '拾页，长按 3 秒管理个人模式' : '拾页，长按 3 秒打开本机登录');
}
setupAccount({
  canOpen: () => ready && !el('home').hidden,
  signedIn: () => !!profile,
  async change(next) {
    ready = false;
    reset();
    profile = next;
    grouping = null;
    try {
      if(!await startWorker()) return;
      ready = true;
      updateMode();
      lockInputs(false);
    } catch { unavailable(); }
  }
});
function unavailable() {
  ready = false;
  lockInputs(true);
  stopWorker();
  el('state').className='';
  el('state').textContent='离线资源未就绪';
  el('setupError').hidden=false;
  if (portable) {
    el('setupError').textContent='未能启动本机整理。请用新版 Chrome 或 Safari 直接打开完整的 HTML 文件。';
    el('recover').hidden=false;
    return;
  }
  el('setupError').textContent=supported && window.isSecureContext
    ? '请联网，用 Safari 普通窗口打开原网址，确保登录有效并有足够空间，再点重新检查。'
    : '请使用自己的 HTTPS 网址打开。普通局域网链接和本地 HTML 无法安装离线缓存。';
  el('recover').hidden = !supported || !window.isSecureContext;
}
async function start(repair=false) {
  if (starting) return;
  starting = true;
  el('setupError').hidden = el('recover').hidden = true;
  el('state').textContent='正在检查离线资源…';
  try {
    if (portable) {
      profile=null;
      if(!await startWorker()) return;
      ready=true;
      lockInputs(false);
      updateMode();
      el('state').className='ready';
      el('install').hidden=true;
      return;
    }
    if (!supported || !window.isSecureContext || !('serviceWorker' in navigator) || !window.Worker) throw new Error('origin');
    const sw = navigator.serviceWorker;
    let registration = await later(sw.getRegistration('./'));
    const scope = new URL('./',location.href).href;
    if (registration?.scope !== scope) registration=undefined;
    if (!registration) registration = await later(sw.register('./sw.js', {scope:'./',updateViaCache:'none'}));
    else if (repair) {
      // Only triggered by a tap on the unavailable screen, before any file can be selected.
      const previous = sw.controller;
      await later(registration.update());
      if (registration.installing || registration.waiting || sw.controller !== previous) {
        if (sw.controller === previous) {
          await later(new Promise(resolve=>sw.addEventListener('controllerchange',resolve,{once:true})));
        }
        location.reload();
        return;
      }
    }
    await later(sw.ready);
    if (!sw.controller || sw.controller.scriptURL!==new URL('sw.js',scope).href) {
      await later(new Promise(resolve=>{
        const poll = ()=>{ if (sw.controller?.scriptURL===new URL('sw.js',scope).href) {sw.removeEventListener('controllerchange',poll);resolve();} };
        sw.addEventListener('controllerchange', poll);
        poll();
      }),6000);
    }
    // The service worker checks the app shell only. No user data is sent to it.
    const channel = new MessageChannel();
    const complete = await later(new Promise(resolve=>{
      channel.port1.onmessage=({data})=>{channel.port1.close();resolve(data === 'complete');};
      sw.controller.postMessage(repair ? 'repair' : 'verify',[channel.port2]);
    }));
    if (!complete) throw new Error('cache');
    profile = await later(restore(),4000).catch(()=>null);
    if(!await startWorker()) return;
    ready=true;
    lockInputs(false);
    updateMode();
    el('state').className='ready';
    el('install').hidden = standalone;
    if (standalone && navigator.storage?.persist) navigator.storage.persist().catch(()=>{});
  } catch {unavailable();}
  finally {starting=false;}
}
function help(installation) {
  el('installHelp').hidden=portable || (!installation && standalone);
  el('guideTitle').textContent = installation ? '离线使用' : '使用说明';
  el('guide').showModal();
  el('guide').scrollTop = 0;
}
el('install').onclick=()=>help(true);
el('help').onclick=()=>help(false);
el('dismiss').onclick=()=>el('guide').close();
el('recover').onclick=()=>start(true);
function updating() { return el('updateTask').checked; }
function updateTask() {
  el('taskHelp').textContent=updating() ? '用一个 ZIP，把新增文件归入原来的两类。' : '可多选 ZIP，自动去重并保留分卷。';
  el('chooseText').textContent=updating() ? '选择书库 ZIP' : '选择 ZIP 文件';
}
function clearFolderChoices() {
  el('primaryFolder').replaceChildren();
  el('otherFolder').replaceChildren();
  el('pairHint').textContent='';
}
function pairReady() {
  const a=el('primaryFolder').value,b=el('otherFolder').value;
  const same=a && b && fold(a)===fold(b);
  const partial=!el('choosePair').hidden && Boolean(a)!==Boolean(b);
  el('singlePreview').disabled=!a || !b || same;
  el('changeLibrary').disabled=Boolean(same || partial);
  el('pairHint').textContent=same?'请选择两个不同的文件夹。':partial?
    '请补选另一个文件夹。原书库有多个分类时，可将两项都设为「请选择文件夹」再添加 ZIP。':(a && b?
    '新文件的名称或上级目录含「'+a+'」时，归入「'+a+'」。可在预览中补充规则。':'直接添加其它 ZIP 会按普通规则更新。要保留两类，请先选择两个文件夹。');
}
function showFolders({folders,primary,other}){
  clearFolderChoices();
  for(const [id,value] of [['primaryFolder',primary],['otherFolder',other]]){
    const list=el(id);
    list.add(new Option('请选择文件夹',''));
    const fragment=document.createDocumentFragment();
    for (const folder of folders) fragment.append(new Option(folder,folder));
    list.append(fragment);
    list.value=value || '';
  }
  el('choosePair').hidden=folders.length<2;
  el('libraryHelp').textContent=folders.length<2 ?
    '未找到两个现有文件夹。可以返回「整理压缩包」新建分类，或在这里添加其它 ZIP。' :
    '选择要保留的两个文件夹。旧书保留原分类，更新版本也会归回原处。';
  el('changeLibrary').hidden=!library;
  pairReady();
  display('library');
  el('libraryTitle').focus({preventScroll:true});
}
function inspect(blob){
  library=blob;
  el('sampleTag').hidden=!!blob;
  beginProgress('正在识别书库目录');
  worker.postMessage({action:'inspect',blob,demo:!blob});
}
el('taskMode').onchange=updateTask;
el('primaryFolder').onchange=el('otherFolder').onchange=pairReady;
el('singlePreview').onclick=()=>{
  const primary=el('primaryFolder').value,other=el('otherFolder').value;
  if(!primary || !other || primary===other || !worker) return;
  clearFolderChoices();
  genre=true;library=null;
  document.querySelector('input[value="genre"]').checked=true;
  beginProgress('正在核对书名与版本');
  worker.postMessage({action:'single',primary,other});
};
el('cancelLibrary').onclick=reset;
el('changeLibrary').onclick=()=>{ if(library) el('source').click(); };
el('choose').onclick=()=>{
  if(ready && worker) el(updating()?'baseSource':'source').click();
};
function selected(input) {
  const files=Array.from(input.files);
  input.value='';
  if(!files.length || !ready || !worker) return;
  if (files.some(f=>!/[.]zip$/i.test(f.name))) {
    fail('请只选择扩展名为 .zip 的本机文件。'); return;
  }
  // Remove original names and lastModified before passing files to the worker.
  return files.map(file=>file.slice(0,file.size));
}
el('baseSource').onchange=()=>{
  const files=selected(el('baseSource'));
  if(!files || !updating()) return;
  inspect(files[0]);
};
el('source').onchange=()=>{
  const files=selected(el('source'));
  if(!files) return;
  if(updating() && !library) { fail('请先选择原书库 ZIP。');return; }
  if(library && el('changeLibrary').disabled) { pairReady();return; }
  if(library) files.unshift(library);
  const pair=library && !el('singlePreview').disabled ?
    {title:el('primaryFolder').value,otherTitle:el('otherFolder').value} : undefined;
  clearFolderChoices();
  library=null;
  begin(files,false,pair);
};
el('demo').onclick=()=>{
  if(ready && worker && !library) { if(updating()) inspect(null); else begin(null,true); }
};
function updateProgress({stage,done,total,archiveIndex,count}) {
  if(el('busy').hidden) return;
  const labels={read:'正在读取目录',plan:'正在核对书名与版本',build:'正在生成新包',verify:'正在核对新包'};
  const label=labels[stage];
  if(el('progress').textContent!==label) el('progress').textContent=label;
  el('stageInfo').textContent=stage==='read' ? '压缩包 '+(archiveIndex+1)+' / '+count :
    stage==='plan' ? '比对版本与分类' : stage==='build' ? '导出 1 / 2' : '导出 2 / 2';
  const meter=el('meter');
  if(total) {
    meter.max=total;
    meter.value=done;
    el('meterText').textContent=formatNumber(done)+' / '+formatNumber(total)+' 项';
  } else {
    meter.removeAttribute('value');
    el('meterText').textContent='';
  }
}
function beginProgress(message) {
  el('progress').textContent=message;
  el('stageInfo').textContent=el('meterText').textContent='';
  el('meter').removeAttribute('value');
  display('busy');
  el('progress').focus({preventScroll:true});
}
function begin(blobs,demo,pair){
  genre=demo || updating() || grouping.groupByDefault;
  document.querySelector(genre?'input[value="genre"]':'input[value="original"]').checked=true;
  el('sampleTag').hidden=!demo;
  beginProgress('正在读取目录');
  worker.postMessage({action:demo?'demo':'preview',blobs,genre,incremental:updating(),libraryPair:pair});
}
function replan(mode, keywords) {
  if(!worker || replanning || output || el('result').hidden) return;
  genre=mode;
  replanning=true;
  focusAfterPlan=[el('preserveCategories'),el('keepFormats')].includes(document.activeElement) ? document.activeElement :
    document.activeElement===el('editTerms') ? el('editTerms') : null;
  el('preserveCategories').disabled=el('keepFormats').disabled=el('editTerms').disabled=el('build').disabled=el('modes').disabled=true;
  el('modes').setAttribute('aria-busy','true');
  worker.postMessage({action:'replan',genre,keywords,categories,preserveCategories:el('preserveCategories').checked,keepFormats:el('keepFormats').checked});
}
el('preserveCategories').onchange=el('keepFormats').onchange=()=>replan(genre);
el('modes').onchange=event=>replan(event.target.value==='genre');
function closeRevision() {
  if(el('revisionDialog').open) el('revisionDialog').close();
  if(revisionUrl) URL.revokeObjectURL(revisionUrl);
  revisionUrl=null;
  el('revisionFile').removeAttribute('href');
  el('revisionFile').removeAttribute('download');
}
el('revisionDone').onclick=closeRevision;
el('revisionDialog').oncancel=closeRevision;
el('revisionFile').onclick=()=>{
  el('revisionStatus').textContent='已请求下载。请确认新版文件保存成功后再关闭。';
};
function lockEditor(value) {
  savingRules=value;
  for(const e of el('termsDialog').querySelectorAll('input,button,select,textarea')) e.disabled=value;
}
function discardDraft(){
  draftId++;
  lockEditor(false);
  el('priorityGuide').textContent=el('scopeHint').textContent=el('termGuide').textContent='';
  el('termsInput').value='';
  el('ruleList').replaceChildren();
  el('termsError').textContent='';
  if(el('termsDialog').open) el('termsDialog').close();
}
function updateRuleList(){
  const list=el('ruleList');
  Array.from(list.children).forEach((row,i)=>{
    row.querySelector('legend').textContent='分类 '+(i+1);
    row.querySelector('button').hidden=list.childElementCount===1 && !profile;
    row.querySelector('button').setAttribute('aria-label','移除分类 '+(i+1));
  });
  el('addRule').hidden=list.childElementCount>=(libraryPair?1:8);
}
function addRule(rule) {
  const row=el('ruleTemplate').content.firstElementChild.cloneNode(true);
  row.querySelector('select').value=rule ? rule.folderMatch || 'exact' : 'contains';
  if(!rule && !el('ruleList').childElementCount && (profile || libraryPair)){
    row.querySelector('input').value=libraryPair?.title ?? grouping.title;
  }
  if(rule) for(const input of row.querySelectorAll('input')){
    const v=rule[input.dataset.field];
    input.value=Array.isArray(v)?v.join('，'):v;
  }
  if(libraryPair) {
    const target=row.querySelector('input');
    const ruleTitle=pairedRuleTitle(libraryPair,grouping);
    target.dataset.ruleTitle=rule?.title ?? ruleTitle;
    if(fold(target.dataset.ruleTitle)===fold(ruleTitle)) target.value=libraryPair.title;
    target.readOnly=true;
  }
  row.querySelector('button').onclick=()=>{
    row.remove(); updateRuleList(); el('termsError').textContent='';
    (el('ruleList').lastElementChild?.querySelector('input') ?? el('addRule')).focus();
  };
  el('ruleList').append(row);
  updateRuleList();
  return row;
}
function showRuleType(){
  const custom=el('customRules').checked;
  el('termsError').textContent='';
  el('customPane').hidden=!custom;
  el('simplePane').hidden=custom;
  if(custom && !el('ruleList').childElementCount) addRule();
}
el('ruleType').onchange=showRuleType;
el('termsDialog').oninput=()=>{ el('termsError').textContent=''; };
el('addRule').onclick=()=>addRule().querySelector('input').focus();
// When updating just two folders, edit only conditions that can apply to
// the primary folder. Keep all unrelated rules intact in the saved profile.
function appliesToPair(rule) {
  return fold(rule.title)===fold(pairedRuleTitle(libraryPair,grouping)) ||
    Boolean(profile && fold(rule.title)===fold(grouping.title));
}
function currentRules(){
  const all=profile?.categories ?? categories;
  return libraryPair ? all.filter(appliesToPair) : all;
}
function mergeRules(rows){
  if(!libraryPair) return rows;
  const previous=profile?.categories ?? categories;
  const pending=new Map(rows.map(rule=>[fold(rule.title),rule]));
  const result=[];
  for(const prior of previous){
    if(!appliesToPair(prior)) result.push(prior);
    else {
      const key=fold(prior.title);
      if(pending.has(key)) result.push(pending.get(key));
      pending.delete(key);
    }
  }
  return result.concat([...pending.values()]);
}
function editRules(){
  if(!ready || replanning || !grouping || savingRules) return;
  discardDraft();
  const active=currentRules();
  const labels=libraryPair ?? grouping;
  el('termsTitle').textContent=profile?'个人分类规则':'分类规则';
  el('termGuide').textContent='文件名或上级目录包含任意一个词，就归入「'+labels.title+'」，其余放入「'+labels.otherTitle+'」。';
  el('ruleType').hidden=!!profile;
  el('termsInput').value=terms.join('，');
  el('clearTerms').textContent=libraryPair?'清除补充条件':'清除本次规则';
  el('priorityGuide').textContent=profile ?
    '新规则优先，未命中时继续按原有个人规则分类。同级冲突放入「'+labels.otherTitle+'」。' :
    '先匹配目录，再看文件名。未命中或同级冲突时，放入「'+labels.otherTitle+'」。';
  el('scopeHint').textContent=(libraryPair?'当前只用原来的两个文件夹。要增加目录，请先关闭「沿用原书库分类」。':'')+
    (profile?'多个词用逗号分隔。保存后启用新版，沿用原密码。':'多个词用逗号分隔。规则仅本次有效，清空后不保留。');
  el('applyTerms').textContent=profile?'生成并启用新版配置':'应用并预览';
  el('clearTerms').hidden=!!profile;
  el('folderGuide').textContent=libraryPair ?
    '文件夹名只填共同的字，例如「出游」能匹配「春季出游」及其子目录。文件名条件可以不填。' :
    '目标填完整的文件夹名。条件任选一项，填「出游」也能匹配「春季出游」及其子目录。';
  if(libraryPair) {
    if (profile && fold(pairedRuleTitle(libraryPair,grouping))!==fold(libraryPair.title)) {
      el('scopeHint').textContent='保留原目录名。这些条件会保存到个人主分类「'+grouping.title+'」，下次也会生效。';
    }
    el('termGuide').textContent='文件名或上级目录含「'+labels.title+'」或下方任意一个词，就归入「'+labels.title+'」，其余放入「'+labels.otherTitle+'」。';
    el('priorityGuide').textContent='新增文件只要符合任一条件，或文件名、上级目录含「'+labels.title+'」，就归入「'+labels.title+'」。'+(profile?'原有个人规则继续生效，其它分类的设置会保留。':'其余放入「'+labels.otherTitle+'」。');
  }
  active.forEach(addRule);
  el(profile || active.length || (libraryPair && !terms.length)?'customRules':'simpleRules').checked=true;
  showRuleType();
  if(profile && !canRevise()){
    el('termsError').textContent='旧版记住的凭据只支持读取。请在首页长按标志退出并重新登录一次，之后编辑无需再次输入密码。';
    el('applyTerms').disabled=true;
    el('termsError').scrollIntoView({block:'nearest'});
    el('scopeHint').textContent=el('termsError').textContent;
  }
  el('termsDialog').showModal();
  el('termsDialog').scrollTop=0;
}
el('editTerms').onclick=el('manageRules').onclick=editRules;
el('termsDialog').oncancel=e=>{ e.preventDefault(); if(!savingRules) discardDraft(); };
el('closeTerms').onclick=discardDraft;
function applyRules(words,custom){
  discardDraft();
  categories=custom;
  terms=words;
  replan(true,terms);
}
el('clearTerms').onclick=()=>applyRules([],mergeRules([]));
function splitWords(text){
  return text.split(/[,，、;；\n]/u).map(s=>s.normalize('NFKC').trim()).filter(Boolean);
}
async function saveExtraRules(rules){
  const draft=draftId;
  const next={...profile};
  if(rules.length) next.categories=rules;
  else delete next.categories;
  lockEditor(true);
  el('applyTerms').textContent='正在本机保存…';
  try {
    const bytes=await revise(next);
    if(draft!==draftId) return;
    profile=next;
    worker.postMessage({action:'updateProfile', profile});
    discardDraft();
    if(!el('result').hidden) replan(true,[]);
    closeRevision();
    revisionUrl=URL.createObjectURL(new Blob([bytes],{type:'application/octet-stream'}));
    el('revisionFile').href=revisionUrl;
    el('revisionFile').download='Shiye-'+new Date().toISOString().replace(/[^0-9]/g,'')+'.shiye';
    el('revisionHint').textContent=portable ?
      '本次已启用新规则。请下载新版配置，下次打开单文件版时选择它。' :
      '本机已更新加密配置，下次打开会沿用。也可下载一份，供换设备或还原时使用。';
    el('revisionStatus').textContent='沿用原密码。请保存到本机，保留旧文件。';
    el('revisionDialog').showModal();
  } catch {
    if(draft!==draftId) return;
    lockEditor(false);
    el('applyTerms').textContent='生成并启用新版配置';
    el('termsError').textContent='新版未保存。请检查本机空间和登录状态，再试一次。';
    el('termsError').scrollIntoView({block:'center'});
  }
}
el('applyTerms').onclick=()=>{
  if(savingRules) return;
  if(el('customRules').checked) {
    const rows=Array.from(el('ruleList').children,row=>{
      const [title,folders,words]=row.querySelectorAll('input');
      return {title:title.dataset.ruleTitle ?? title.value,folderMatch:row.querySelector('select').value,folders:splitWords(folders.value),words:splitWords(words.value)};
    });
    try {
      if(profile && !rows.length && !currentRules().length) throw new Error('请先添加一条规则。');
      const merged=mergeRules(rows);
      if(merged.length>8) throw new Error('最多保存 8 组分类，请先在首页编辑已有规则。');
      const custom=profile && !merged.length ? [] : validateCategories(merged,grouping.otherTitle);
      if(profile) saveExtraRules(custom);
      else applyRules([],custom);
    } catch(err) { el('termsError').textContent=err.message;el('termsError').scrollIntoView({block:'center'}); }
    return;
  }
  const words=[...new Set(splitWords(el('termsInput').value).map(s=>s.toLowerCase()))];
  if(!words.length || words.length>20 || words.some(s=>[...s].length>32)){
    el('termsError').textContent='请输入 1 至 20 个关键词，每个不超过 32 个字。';
    return;
  }
  applyRules(words,[]);
};
el('build').onclick=()=>{
  if(replanning || !worker || output || el('result').hidden) return;
  beginProgress('正在生成新包');
  worker.postMessage({action:'build'});
};
el('download').onclick=()=>{
  el('saved').textContent='已请求保存。请在「文件」里确认新 ZIP，再清空本次结果。';
};
el('retry').onclick=el('reset').onclick=()=>{
  if(replanning) stopWorker();
  reset();
};
el('cancel').onclick=()=>{
  stopWorker(); reset();
};
if (!touchApple) {
  el('saveInfo').textContent='选择本机的下载目录，避免自动同步到云盘。';
  el('privacyDetails').textContent='选择本机目录，不要从网盘或自动同步文件夹中选择或保存。严格离线时请先断开网络。';
} else if (/iPad/.test(navigator.userAgent) || (!/iPhone|iPod/.test(navigator.userAgent) && navigator.platform === 'MacIntel')) {
  for (const item of document.querySelectorAll('#saveInfo,#guide p,#guide h3,#guide li')) {
    item.textContent = item.textContent.replaceAll('iPhone','iPad');
  }
}
addEventListener('pagehide',()=>{
  closeRevision();
  discardDraft();
  stopWorker();
  library = profile = grouping = libraryPair = null;
  clearFolderChoices();
  categories=[]; terms=[];
  // Safari may open a local download in a separate viewer. Do not invalidate
  // the download while it is still being handed off to that viewer.
  if (!output) revoke();
});
addEventListener('pageshow',e=>{
  if (!e.persisted) return;
  ready=false;
  lockInputs(true);
  reset();
  start();
});
updateTask();
start();
