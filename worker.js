// The UI receives counts, progress, classification labels and the download.
import {readArchives, writeArchive, ZipError, setBlockReader} from './zip.js';
import {createPlanner, RuleError} from './rules.js';
import {inspectLibrary, splitLibrary} from './one-library.js';

let plan, grouping, job, active;
const requests = new Map();
let serial = 0;
function readInWindow(block) {
  return new Promise((resolve,reject)=>{
    const id = ++serial;
    requests.set(id,{resolve,reject});
    self.postMessage({kind:'readBlock',id,block});
  });
}

// Synthetic examples are empty or contain a single fixed placeholder byte.
// They use the same multi-source parser and planner as a real selection.
async function examples(single=false) {
  const sets = [
    [['春山记》上卷', 3], ['春山记》下卷', 3], ['折叠地图》正文', 3], ['折叠地图》番外', 3],
     ['长路来信》', 3], ['星期日列车》', 3], ['橙色日出》', 3]],
    [['春山记》上卷', 5, 'txt', true], ['长路来信》', 5, 'epub', true], ['月台笔记》', 5]],
    [['星期日列车》', 1], ['纸飞机》', 5]]
  ];
  if(single) {
    const members=new Map();
    const entries=sets.flatMap((set,batch)=>set.map(([name,month,ext='txt',marked=false],i)=>{
      const folder=batch ? (batch===1?'春季出游':'新收到的文件') : i<2?grouping.title:grouping.otherTitle;
      const sourceIndex=members.size, size=marked?1:0;
      members.set(sourceIndex,{method:0,start:0,item:{size,compressedSize:size,crc:marked?0xd3d99e8b:0}});
      return {sourceIndex,path:'myFolder/'+folder+'/《'+name+'.'+ext,modified:Date.UTC(2025,month-1,1)};
    }));
    return [await writeArchive({blob:new Blob(['A']),sourceSize:1,members},entries)];
  }
  return Promise.all(sets.map((set, batch) => {
    const members = new Map();
    const entries = set.map(([name, month, ext='txt', marked=false], sourceIndex) => {
      const folder = sourceIndex < 2 ? grouping.title : grouping.otherTitle;
      const path = (batch ? '' : 'myFolder/') + folder + '/2025-0' + month + '-01/《' + name + '.' + ext;
      const size = marked ? 1 : 0;
      members.set(sourceIndex, {method:0, start:0, item:{size, compressedSize:size, crc:marked ? 0xd3d99e8b : 0}});
      return {path, modified:Date.UTC(2025, month - 1, 1), sourceIndex};
    });
    return writeArchive({blob:new Blob(['A']),sourceSize:1,members},entries);
  }));
}

function preview(archive, genre, keywords, options, count) {
  const {entries,counts,libraryPair} = plan(archive.items, genre, keywords, options);
  const packed = entries.reduce((n,e) => n + (archive.members.get(e.sourceIndex)?.item.compressedSize ?? 0), 0);
  job = {archive, entries, keywords, options, count};
  self.postMessage({kind:'preview', counts, termCount:keywords.length, skipped:archive.skipped,
    packed, count, libraryPair, incremental:options.incremental, keepFormats:options.keepFormats});
}

self.onmessage = async ({data}) => {
  if (!plan) {
    if (data?.action !== 'init') return;
    try {
      if (data.hostRead) setBlockReader(readInWindow);
      ({plan, grouping} = createPlanner(data.profile));
      self.postMessage({kind:'ready', grouping});
    } catch { self.postMessage({kind:'invalid'}); }
    return;
  }
  if (data?.action === 'block') {
    const pending=requests.get(data.id);
    requests.delete(data.id);
    if (data.buffer) pending?.resolve(data.buffer);
    else pending?.reject(new Error('read'));
    return;
  }
  if (data?.action === 'clear') {
    job = active = null;
    return;
  }
  if (active) return;
  const request = {};
  active = request;
  let count = job?.count || 1;
  const progress = (stage,done,total,archiveIndex=0) => {
    if (active === request) self.postMessage({kind:'progress', stage, done, total, archiveIndex, count});
  };
  try {
    if (data.action === 'updateProfile') {
      ({plan, grouping} = createPlanner(data.profile));
    } else if (data.action === 'inspect') {
      job=null;
      count=1;
      const archive=await readArchives(data.demo?await examples(true):[data.blob],progress);
      if (active!==request) return;
      job={archive,inspecting:true,count};
      self.postMessage({kind:'folders',...inspectLibrary(archive.items,grouping)});
    } else if (data.action === 'single' && job?.inspecting) {
      const {archive}=job;
      const {primary,other}=data;
      const items=splitLibrary(archive.items,primary,other);
      const options={incremental:true,keepFormats:true,libraryPair:{title:primary,otherTitle:other}};
      preview({...archive,items},true,[],options,1);
    } else if (data.action === 'demo' || data.action === 'preview') {
      job = null;
      const blobs = data.action === 'demo' ? await examples() : data.blobs;
      const incremental = data.incremental === true;
      if (!Array.isArray(blobs) || !blobs.length || (incremental && blobs.length < 2) ||
          blobs.some(b => !(b instanceof Blob))) throw new RuleError('请重新选择本机上的压缩包。');
      count = blobs.length;
      const archive = await readArchives(blobs, progress);
      if (active === request) {
        progress('plan', 0, 0);
        const options={incremental,keepFormats:true};
        if (incremental && data.libraryPair) {
          const {title,otherTitle}=data.libraryPair;
          const first=archive.items.filter(item=>item.archiveIndex===0);
          const items=splitLibrary(first,title,otherTitle);
          // 0 = old categories, 1 = new folders inside the first ZIP.
          // Remap only the planning view. The raw members still address
          // their original blobs when the ZIP writer copies the payload.
          for (const item of archive.items) if (item.archiveIndex>0)
            items.push({...item,archiveIndex:item.archiveIndex+1});
          options.libraryPair={title,otherTitle};
          preview({...archive,items},data.genre===true,[],options,count);
        } else preview(archive, data.genre === true, [], options, count);
      }
    } else if (data.action === 'replan' && job && typeof data.genre === 'boolean') {
      const options = {...job.options, keepFormats:data.keepFormats ?? job.options.keepFormats,
        categories:data.categories ?? job.options.categories,
        preserveCategories:data.preserveCategories ?? job.options.preserveCategories};
      preview(job.archive, data.genre, data.keywords ?? job.keywords, options, job.count);
    } else if (data.action === 'build' && job) {
      const {archive, entries} = job;
      job = null;
      const blob = await writeArchive(archive, entries, progress);
      if (active === request) self.postMessage({kind:'output', blob});
    } else throw new RuleError('请重新选择本机上的压缩包。');
  } catch (err) {
    if (active !== request) return;
    job = null;
    self.postMessage({kind:'error', message:err instanceof ZipError || err instanceof RuleError
      ? err.message : '整理未完成，请检查本机文件和剩余空间。'});
  } finally {
    if (active === request) active = null;
  }
};
