// UI never receives member names. All file work stays in a dedicated worker.
import {setupAccount, restore} from './account.js';

let profile = null;
const el = id => document.getElementById(id);
const standalone = window.navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
const touchApple = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const supported = location.protocol === 'https:' || (location.protocol === 'http:' && ['localhost','127.0.0.1'].includes(location.hostname));
const sections = ['home','result','busy','error'];
let output, worker, grouping, genre, ready = false, starting = false, replanning = false;
function lockInputs(locked) {
  el('choose').disabled=locked;
  el('demo').disabled=locked;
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
}
function reset() {
  discardDraft();
  revoke();
  worker?.postMessage({action:'clear'});
  el('details').replaceChildren();
  el('notes').replaceChildren();
  el('problem').textContent = '';
  el('portion').style.removeProperty('transform');
  for(const key of ['otherCounts','packed','saved','noteSummary']) el(key).textContent='';
  el('more').open=false;
  el('modes').removeAttribute('aria-busy');
  el('sampleTag').hidden=true;
  el('editTerms').disabled=el('modes').disabled=el('build').disabled=false;
  el('termStatus').textContent='';
  replanning=false;
  for (const id of ['sourceCount','excluded','retained']) el(id).textContent = '';
  display('home');
  if (!worker && ready) startWorker().then(()=>el('choose').focus({preventScroll:true})).catch(unavailable);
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
function render({counts: c, packed, skipped, termCount}) {
  el('editTerms').hidden = !genre || !grouping.editable;
  el('termStatus').textContent = termCount ? '已设 '+termCount+' 个词' : '可选';
  el('caption').textContent='整理预览';
  el('receiptTitle').textContent='去重清单';
  el('sourceCount').textContent=formatNumber(c.source_files);
  el('excluded').textContent=formatNumber(c.duplicate_files_excluded);
  el('retained').textContent=formatNumber(c.retained_files);
  el('portion').style.transform = 'scaleX(' + (c.source_files ? c.retained_files/c.source_files : 0) + ')';
  el('details').replaceChildren();
  if (genre) {
    detail(grouping.title,formatNumber(c.collection_files)+' 个',true);
    detail(grouping.otherTitle,formatNumber(c.other_files)+' 个',true);
  } else detail('保留原目录',formatNumber(c.directory_entries_written-1)+' 个子目录',true);
  el('sizeTitle').textContent='保留项压缩大小';
  el('packed').textContent=size(packed);
  el('otherCounts').textContent='同名书籍 '+formatNumber(c.duplicate_title_groups)+' 组，保留附件 '+formatNumber(c.supplementary_files)+' 个。';
  const notes = el('notes');
  notes.replaceChildren();
  const note = (number, text) => {
    if(!number) return;
    const li = document.createElement('li');
    li.textContent = formatNumber(number)+' '+text;
    notes.append(li);
  };
  note(skipped,'项被跳过，可能是隐藏、加密、链接或路径异常的条目。');
  note(c.groups_with_unresolved_versions_preserved,'组同名书籍保留多个版本，作者不同或新旧难分。');
  note(c.files_with_conflicting_genre_tags,'个文件的分类信息有冲突，已归入「'+grouping.otherTitle+'」。');
  note(c.conflicting_version_date_labels,'个文件的日期标记有冲突，已优先参考文件名。');
  note((c.output_abnormal_times_replaced_from_version_date||0)+(c.output_abnormal_times_estimated_from_parent||0),'个异常时间已按版本或上级目录日期补正。');
  note(c.output_times_unknown,'个文件缺少可用日期，将使用 ZIP 起始日期。');
  note(c.flattened_name_collisions_renamed||c.source_duplicate_member_paths,'个重名文件已加序号，避免覆盖。');
  notes.hidden = !notes.children.length;
  el('noteSummary').textContent=skipped ? '跳过 '+formatNumber(skipped)+' 项，查看详情' : (notes.children.length ? '整理详情 · '+notes.children.length+' 条提示' : '查看整理详情');
  el('printFinish').hidden=true;
  el('build').disabled=false;
  el('prepare').hidden = false;
  el('save').hidden = true;
  if(replanning){
    replanning=false;
    el('editTerms').disabled=el('modes').disabled=false;
    el('modes').removeAttribute('aria-busy');
    if(document.activeElement===document.body) document.querySelector('input[name=mode]:checked').focus({preventScroll:true});
    return;
  }
  el('more').open=Boolean(skipped);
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
function startWorker() {
  lockInputs(true);
  worker?.terminate();
  return later(new Promise((resolve, reject) => {
    const task = new Worker('./worker.js', {type:'module', name:'shiye-local'});
    worker = task;
    task.postMessage({action:'init',profile});
    let initialized = false;
    task.onmessage = ({data}) => {
      if (task !== worker) return;
      if (data.kind === 'invalid') { reject(new Error('profile')); return; }
      if (data.kind === 'ready') {
        grouping = data.grouping;
        el('groupHelp').hidden = !grouping.editable;
        initialized = true;
        lockInputs(!ready);
        resolve();
      } else if (data.kind === 'error') fail(data.message);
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
  }));
}
function updateMode() {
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
      await startWorker();
      ready = true;
      updateMode();
      lockInputs(false);
    } catch { unavailable(); }
  }
});
function unavailable() {
  ready = false;
  lockInputs(true);
  worker?.terminate();
  worker = null;
  el('state').className='';
  el('state').textContent='离线资源未就绪';
  el('setupError').hidden=false;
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
    await startWorker();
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
  el('installHelp').hidden=!installation && standalone;
  el('guideTitle').textContent = installation ? '离线使用' : '使用说明';
  el('guide').showModal();
  el('guide').scrollTop = 0;
}
el('install').onclick=()=>help(true);
el('help').onclick=()=>help(false);
el('dismiss').onclick=()=>el('guide').close();
el('recover').onclick=()=>start(true);
el('choose').onclick=()=>{if(ready && worker) el('source').click();};
el('source').onchange=()=>{
  const file=el('source').files[0];
  el('source').value='';
  if (!file || !ready || !worker) return;
  if (!/\.zip$/i.test(file.name)) {fail('请选择扩展名为 .zip 的本机文件。');return;}
  begin(file.slice(0,file.size),false);
};
el('demo').onclick=()=>{
  if(!ready || !worker) return;
  begin(null,true);
};
function begin(blob,demo){
  genre=demo || grouping.groupByDefault;
  document.querySelector(genre?'input[value="genre"]':'input[value="original"]').checked=true;
  el('sampleTag').hidden=!demo;
  el('progress').textContent='正在核对书名与日期…';
  display('busy');
  // Pass an anonymous file slice, not the source filename.
  worker.postMessage({action:demo?'demo':'preview',blob,genre});
}
function replan(mode, keywords) {
  if(!worker || replanning || output || el('result').hidden) return;
  genre=mode;
  replanning=true;
  el('editTerms').disabled=el('build').disabled=el('modes').disabled=true;
  el('modes').setAttribute('aria-busy','true');
  worker.postMessage({action:'replan',genre,keywords});
}
el('modes').onchange=event=>replan(event.target.value==='genre');
function discardDraft(){
  el('termsInput').value='';
  el('termsError').textContent='';
  if(el('termsDialog').open) el('termsDialog').close();
}
el('editTerms').onclick=()=>{
  discardDraft();
  el('termsDialog').showModal();
  el('termsInput').focus();
};
el('termsDialog').oncancel=discardDraft;
el('closeTerms').onclick=discardDraft;
el('clearTerms').onclick=()=>{ discardDraft(); replan(true,[]); };
el('applyTerms').onclick=()=>{
  const terms=el('termsInput').value.split(/[,，、;；\n]/u).map(s=>s.normalize('NFKC').trim()).filter(Boolean);
  const words=[...new Set(terms.map(s=>s.toLowerCase()))];
  if(!words.length || words.length>20 || words.some(s=>[...s].length>32)){
    el('termsError').textContent='请输入 1 至 20 个关键词，每个不超过 32 个字。';
    return;
  }
  discardDraft();
  replan(true,words);
};
el('build').onclick=()=>{
  el('progress').textContent='正在生成并核对新包…';
  display('busy');
  worker.postMessage({action:'build'});
};
el('download').onclick=()=>{
  el('saved').textContent='已请求保存。请在「文件」里确认新 ZIP，再清空本次结果。';
};
el('retry').onclick=el('reset').onclick=()=>{
  if(replanning){worker?.terminate();worker=null;}
  reset();
};
el('cancel').onclick=()=>{
  worker?.terminate(); worker=null; reset();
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
  discardDraft();
  worker?.terminate();worker=null;
  profile = grouping = null;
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
start();
