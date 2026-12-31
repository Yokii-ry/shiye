// File references live only in this worker. UI messages contain anonymous counts or a generated Blob.
import {readArchive, writeArchive, ZipError} from './zip.js';
import {createPlanner, RuleError} from './rules.js';

let plan, grouping;
let job = null;
let active = null;

// Example files are deliberately empty. The names below are the full sample.
async function example(){
  const titles=['春山记','折叠地图','长路来信','星期日列车','橙色日出','石榴与树','月台笔记','晚风','纸飞机'];
  const entries=[];
  const members=new Map();
  for (const [i,title] of titles.entries()) {
    const shelf=i<4?grouping.title:grouping.otherTitle;
    for(const day of ([0,2,5].includes(i)?['2025-02-01','2025-05-01']:['2025-05-01'])){
      const sourceIndex=entries.length;
      const path=shelf+'/'+day+'/《'+title+'》.txt';
      entries.push({path,modified:Date.parse(day+'T12:00:00+08:00'),sourceIndex});
      members.set(sourceIndex,{method:0,item:{size:0,compressedSize:0,crc:0}});
    }
  }
  return writeArchive({blob:new Blob(),sourceSize:0,members},entries);
}

function preview(archive, genre, keywords=[]) {
  // Always use the original directory, never paths or winners from an earlier plan.
  const result = plan(archive.items, genre, keywords);
  const included = new Set(result.entries.map(e => e.sourceIndex));
  const packed = archive.items.reduce((n,item) => included.has(item.index) ? n + item.compressedSize : n, 0);
  job = {archive, entries:result.entries, keywords};
  self.postMessage({kind:'preview', counts:result.counts, termCount:keywords.length, skipped:archive.skipped, packed});
}

self.onmessage = async ({data}) => {
  if (!plan) {
    if (data?.action !== 'init') return;
    try {
      ({plan, grouping} = createPlanner(data.profile));
      self.postMessage({kind:'ready', grouping});
    } catch { self.postMessage({kind:'invalid'}); }
    return;
  }
  // Clearing during an asynchronous read or export must also invalidate its
  // eventual response. A new selection can then start immediately.
  if (data?.action === 'clear') {
    job = null;
    active = null;
    return;
  }
  if (active) return;
  const request = {};
  active = request;
  try {
    if (data.action === 'demo' || (data.action === 'preview' && data.blob instanceof Blob)) {
      job = null;
      const archive = await readArchive(data.action==='demo' ? await example() : data.blob);
      if (active === request) preview(archive, data.genre === true);
    } else if (data.action === 'replan' && job && typeof data.genre === 'boolean') {
      preview(job.archive, data.genre, data.keywords ?? job.keywords);
    } else if (data.action === 'build' && job) {
      const {archive, entries} = job;
      job = null;
      const blob = await writeArchive(archive, entries);
      if (active === request) self.postMessage({kind:'output', blob});
    } else {
      throw new RuleError('请重新选择本机上的压缩包。');
    }
  } catch (err) {
    if (active !== request) return;
    job = null;
    self.postMessage({kind:'error', message:err instanceof ZipError || err instanceof RuleError
      ? err.message : '整理未完成，请检查本机文件和剩余空间。'});
  } finally {
    if (active === request) active = null;
  }
};
