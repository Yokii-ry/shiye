// Pure metadata planner. The caller owns the ZIP bytes. Nothing is persisted here.
import {compileProfile} from './profile.js';
import {assignCategories, categoryTitles, validateCategories, pairedRuleTitle} from './categories.js';

export class RuleError extends Error {
  constructor(message) {
    super(message);
    this.name = 'RuleError';
  }
}

const root = 'myFolder/';
const collection = '选集';
const other = '其它';
export const grouping = Object.freeze({
  title: collection,
  otherTitle: other,
  editable: true,
  groupByDefault: false
});
const books = new Set(['txt', 'epub', 'pdf', 'mobi', 'azw', 'azw3', 'rtf', 'doc', 'docx']);
const offset = 8 * 3600000;
const oneDay = 86400000;
const edge = ' \t_.-—·:：~【】[]()';
const quotes = /《([^》]+)》/gu;
const brackets = /【([^】]*)】|\[([^\]]*)\]|\(([^()]*)\)/gu;
const authorRX = /作者\s*[:：]?|(^|[^a-z])by(?:\s*[:：]\s*|\s+|(?=[\u3400-\u9fff]))/i;
const chapter = /^\s*[章回节節卷页頁集本部]/u;
const revision = /(?:更新至|更至|更新到|更到)\s*第?\s*\d+\s*[章回节節].*$/u;
const edition = /(?:已完结|已完結|完结|完結|连载中|連載中|全文完|正文完|全本|精校版|修订版|修訂版)\s*$/u;
const editionSuffix = /(?:(?:全文|正文)完[结結]|完[结結]版|[连連][载載]版|校[订訂]版)\s*$/u;
const metadata = /^(?:(?:第?\d+[-~至])?第?\d+[頁页]|完结|完結|连载中|連載中|连载|已完结|全本|完整版|全文完|正文完|精校版|修订版|修訂版|番外全|含番外|校对版|未完|更新.*|更至.*|共\d+.*|\d+万字|\d+字|(?:txt|epub|pdf|完结)[+\s、,，/\-·]*)$/iu;
const fullRX = /(?:(20\d{2}|2\d)[.年_/-](\d{1,2})[.月_/-](\d{1,2})[日号]?|((?:20\d{2}|2\d)\d{4})|(\d{1,2})[.月_/-](\d{1,2})[日号]?)(?!\d)/gu;
const compactRX = /(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?!\d)/gu;
const dateLabel = /(?:更新(?:于|至)?|日期|版本|修订(?:于)?|更于)\s*[:：]?\s*$/u;
const partNumber = '[0-9零〇一二三四五六七八九十百千两]+';
const ordinal = '(?:第\\s*)?' + partNumber;
const chapterWord = ordinal + '\\s*(?:(?:[章回节節]\\s*)?[-~至到—–]\\s*' + ordinal + '\\s*)?[章回节節]';
const chapterUpdate = new RegExp('(?:更新至|更至|更新到|更到|至)\\s*' + chapterWord, 'gu');
const rangeStart = /[0-9零〇一二三四五六七八九十百千两章回节節]\s*$/u;
const volumeWord = '(?:[上中下][卷册冊部篇集]|第?' + partNumber + '[卷册冊部篇集]|[卷册冊]' + partNumber + ')';
const partWord = '(?:' + volumeWord + '|' + chapterWord + '|正文|番外(?:篇)?(?:' + partNumber + ')?|外传|外傳|后记|後記|序章)';
const partBefore = new RegExp(partWord + '$', 'u');
const partAfter = new RegExp('^' + partWord, 'u');
const volumeFolder = new RegExp('^' + partWord + '$', 'u');
const extraNumber = new RegExp('(番外(?:篇)?)\\s*[【\\[(]\\s*(' + partNumber + ')\\s*[】\\])]', 'gu');
const partEdge = '[\\s_.·:：—\\-【】\\[\\]()]';
// A numbered volume may run directly into its subtitle. Short labels still
// need both boundaries so that a status such as 正文完 is not a separate part.
const partToken = new RegExp('(^|' + partEdge + ')(' + volumeWord + '|' + chapterWord + '|番外(?:篇)?' + partNumber +
  '|(?:' + partWord + '|[上中下])(?=$|' + partEdge + '))', 'gu');
const progress = new RegExp('(?:更新至|更至|更新到|至)\\s*第?\\s*' + partNumber + '\\s*[卷册冊部篇集]', 'gu');
const aliasesRX = [
  /^(?:txt|epub|pdf)(.+)$/iu,
  /^(.+?)(?:txt|epub|pdf)$/iu,
  /^(.+?)(?:完结版|完結版|完结|完結|连载|連載|修订版|修訂版|精校版|完整版|全本)$/u
];
const utf8 = new TextEncoder();

function bump(counts, key, n = 1) {
  counts[key] = (counts[key] ?? 0) + n;
}
function clean(text) {
  let start = 0, end = text.length;
  while (start < end && edge.includes(text[start])) start++;
  while (end > start && edge.includes(text[end - 1])) end--;
  return text.slice(start, end);
}
function parentOf(path) {
  const i = path.lastIndexOf('/');
  return i < 0 ? '' : path.slice(0, i);
}
function leaf(path) {
  return path.slice(path.lastIndexOf('/') + 1);
}
function fold(text) {
  return text.normalize('NFC').toLowerCase().replace(/ß/g, 'ss').replace(/ς/g, 'σ');
}
function key(text) {
  return fold(text).replace(/[^\p{L}\p{N}]/gu, '');
}
function author(text) {
  const m = authorRX.exec(text);
  return m && {start: m.index + (m[1]?.length ?? 0), end: m.index + m[0].length};
}

// Midnight in the archive's fixed time zone, independent of the device's location.
function midnight(ms) {
  return Math.floor((ms + offset) / oneDay) * oneDay - offset;
}
function valid(year, month, day, today) {
  if (year < 2000 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const utc = Date.UTC(year, month - 1, day);
  if (utc - offset > today || new Date(utc).getUTCDate() !== day) return null;
  return utc - offset;
}
function spans(text, rx) {
  const out = [];
  for (const m of text.matchAll(rx)) {
    // Explicit left boundary avoids lookbehind on older Safari.
    if ((rx === fullRX || rx === compactRX) && m.index > 0 && /\d/.test(text[m.index - 1])) continue;
    out.push({start: m.index, end: m.index + m[0].length, m});
  }
  return out;
}
function dates(text, filename, today) {
  if (!/\d/.test(text)) return [];
  const full = spans(text, fullRX);
  const protectedRanges = filename ? spans(text, quotes) : [];
  const wrapped = filename ? spans(text, brackets) : [];
  const result = [];
  function accept({start, end}, year, month, day, compact) {
    if (valid(year ?? 2000, month, day, today) === null) return;
    const left = text.slice(0, start), right = text.slice(end);
    if (chapter.test(right) && (filename || compact)) return;
    if (filename) {
      if (protectedRanges.some(q => start < q.end && end > q.start)) return;
      const separated = (!left || edge.includes(left[left.length - 1])) && (!right || edge.includes(right[0]));
      const labeled = dateLabel.test(left);
      if (compact && left && right && !separated && !labeled) return;
      const inside = wrapped.some(q => q.start < start && end < q.end);
      const nextToPart = !compact && (partBefore.test(left) || partAfter.test(right));
      if (!inside && !separated && !labeled && !nextToPart && (compact || (clean(left) && clean(right)))) return;
    } else if (clean(left)) return;
    result.push({year, month, day, start, end});
  }
  for (const s of full) {
    const m = s.m;
    let y = null, month, day;
    if (m[1]) {
      y = +m[1]; month = +m[2]; day = +m[3];
    } else if (m[4]) {
      y = +m[4].slice(0, -4); month = +m[4].slice(-4, -2); day = +m[4].slice(-2);
    } else {
      month = +m[5]; day = +m[6];
    }
    if (y !== null && y < 100) y += 2000;
    accept(s, y, month, day, false);
  }
  for (const s of spans(text, compactRX)) {
    if (!full.some(q => s.start < q.end && s.end > q.start)) accept(s, null, +s.m[1], +s.m[2], true);
  }
  return result.sort((a, b) => a.start - b.start);
}
function resolve(token, anchor, outerYear, today) {
  const year = token.year ?? outerYear;
  if (year != null) return valid(year, token.month, token.day, today);
  const reference = anchor ?? today;
  const y = new Date(reference + offset).getUTCFullYear();
  let best = null;
  for (let i = y - 1; i <= y + 1; i++) {
    const date = valid(i, token.month, token.day, today);
    if (date !== null && (best === null || Math.abs(date - reference) < Math.abs(best - reference))) best = date;
  }
  return best;
}
function version(r, folders, today) {
  const mtime = r.item.modified == null ? null : midnight(r.item.modified);
  let outerYear = null, folder = null, conflict = false;
  for (const name of r.parent ? r.parent.split('/') : []) {
    if (!folders.has(name)) {
      const text = name.normalize('NFKC').trim();
      const year = /^(20\d{2})年?$/u.exec(clean(text));
      const parts = dates(text, false, today);
      folders.set(name, {parts, year: year ? +year[1] : parts.find(p => p.year)?.year});
    }
    const info = folders.get(name);
    for (const token of info.parts) {
      const day = resolve(token, mtime, outerYear, today);
      if (day !== null) {
        if (folder && folder.day !== day) conflict = true;
        folder = {day, source:'folder', inferred:token.year == null};
      }
    }
    outerYear = info.year ?? outerYear;
  }
  let chosen = null;
  for (const token of r.stamps) {
    const day = resolve(token, folder?.day ?? mtime, folder ? null : outerYear, today);
    if (day === null) continue;
    const prior = chosen?.day ?? folder?.day;
    if (prior != null && prior !== day) conflict = true;
    if (!chosen || day > chosen.day) chosen = {day, source: 'filename', inferred: token.year == null};
  }
  if (chosen) return {...chosen, conflict};
  return folder ? {...folder, conflict} : {day: mtime, source: mtime === null ? 'unknown' : 'zip_mtime_only'};
}

// The caller supplies literal search terms for this operation only.
function normalize(text) {
  return fold(text.normalize('NFKC').trim());
}
function keywordSet(keywords) {
  if (!Array.isArray(keywords) || keywords.length > 20) {
    throw new RuleError('最多可输入 20 个关键词。');
  }
  const terms = new Set();
  for (const word of keywords) {
    if (typeof word !== 'string' || word.length > 64 || [...word].length > 32) {
      throw new RuleError('每个关键词最多 32 个字符。');
    }
    const text = normalize(word);
    if (text) terms.add(text);
  }
  return terms;
}

function withoutDates(text, tokens) {
  for (let i = tokens.length - 1; i >= 0; i--) {
    const t = tokens[i];
    text = text.slice(0, t.start).replace(dateLabel, '') + ' ' + text.slice(t.end);
  }
  return text;
}

// Leave text inside 《…》 alone. A progress note such as 更新至第三卷 is
// different from the discrete volume 第三卷.
function takeParts(text, parts) {
  // A bare 至 in 第1章至第3章 joins a range. Only standalone progress
  // markers can be discarded before identifying the chapter itself.
  const body = text.replace(progress, ' ').replace(chapterUpdate, (match, at, input) =>
    match.startsWith('至') && rangeStart.test(input.slice(0, at)) ? match : ' ');
  return body.replace(extraNumber, '$1$2').replace(partToken, (_, boundary, part) => {
    parts.push(part.length === 1 ? part + '卷' : part.replace('冊', '册').replace(/\s/g, ''));
    return boundary + ' ';
  });
}

function folderParts(parent) {
  // Adjacent labels can carry different information, e.g. 第一卷/正文.
  // Stop at the first unrelated folder, allowing intervening date folders.
  const parts = [];
  for (const folder of parent.split('/').reverse()) {
    const value = clean(folder.normalize('NFKC').replace(extraNumber, '$1$2'));
    if (volumeFolder.test(value)) {
      parts.push(value.replace('冊', '册').replace(/\s/g, ''));
      continue;
    }
    if (!/^(?:20\d\d[年._-])?\d{1,2}[月._-]\d{1,2}[日号]?$|^20\d{6}$/u.test(value)) break;
  }
  return parts.reverse();
}

// Unknown text adjoining a quoted title may be a subtitle or an edition
// marker. Keep it in a separate key, after progress, dates and known labels
// have been removed. Only the count of split groups ever leaves the planner.
function titleNote(text, terms, profile) {
  const notes = [];
  function add(value) {
    const note = clean(value.replace(editionSuffix, '').replace(edition, ''));
    if (!note || metadata.test(note)) return;
    if (!/^\d+$/u.test(note) && (profile ? profile.isNote(note) : terms.has(normalize(note)))) return;
    const valueKey = key(note);
    if (valueKey) notes.push(valueKey);
  }
  const rest = text.replace(brackets, raw => {
    add(raw.slice(1, -1));
    return ' ';
  }).replace(revision, '');
  for (const word of rest.split(/[\s_.·:：—\-【】\[\]()]+/u)) add(word);
  return notes.join('/');
}

// Flattening appends part names and possibly a copy number. Read those
// suffixes separately so that the original stem still ends at its date,
// author, chapter or legacy number. A bracketed author is never a suffix.
function splitExportLabels(stem) {
  const parts = [], copies = [];
  while (stem.endsWith('】')) {
    const start = stem.lastIndexOf('【');
    if (start < 1) break;
    const value = stem.slice(start + 1,-1);
    const prefix = stem.slice(0,start);
    if (!prefix.trim() || /(?:作者|\bby)\s*:?\s*$/iu.test(prefix)) break;
    const copy = /^副本([2-9]|[1-9]\d+)$/u.exec(value);
    if (copy) copies.push('!' + copy[1]);
    else if (volumeFolder.test(value)) parts.push(value.replace('冊','册').replace(/\s/g,''));
    else break;
    stem = prefix;
  }
  return {base:stem, parts:parts.reverse(), copies:copies.reverse()};
}

function identify(item, today, terms, profile) {
  const name = leaf(item.path);
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  const stem = (dot > 0 ? name.slice(0, dot) : name).normalize('NFKC');
  const isBook = books.has(ext);
  const labels = isBook ? splitExportLabels(stem) : null;
  const r = {item, name, parent: parentOf(item.path), ext, stem, isBook,
    key: '', writer: '', stamps: dates(labels?.base ?? stem, true, today)};
  if (!r.isBook) return r;
  const quoted = /《([^》]+)》/u.exec(stem);
  r.quoted = Boolean(quoted);
  // Old flat exports appended （2）, （3）, … to collisions. A trailing
  // 番外（2） could be a copy of 番外, or an explicitly numbered story.
  // Keep that ambiguity distinct from both 番外 and 番外2.
  const undated = withoutDates(labels.base, r.stamps).trimEnd();
  const copy = /\(([2-9]|[1-9]\d+)\)$/u.exec(undated);
  const legacy = copy && !/(?:作者|by)\s*:?\s*$/iu.test(undated.slice(0, copy.index));
  const unquoted = (legacy ? undated.slice(0, copy.index) : undated).replace(quotes, ' ');
  const mark = author(unquoted);
  const parts = [];
  const title = mark ? unquoted.slice(0, mark.start) : unquoted;
  const stripped = takeParts(title, parts);
  let outside = quoted ? stripped : '';
  if (mark) {
    // Preserve the name itself, even when the author's name is a part word.
    // Bracketed or separated labels following it still belong to the book.
    const tail = unquoted.slice(mark.end).trimStart();
    const wrapped = /^(?:【([^】]+)】|\[([^\]]+)\]|\(([^()]+)\))/u.exec(tail);
    const end = wrapped ? wrapped[0].length : tail.search(/[\s【】\[\]()]/u);
    const head = wrapped ? wrapped[0].slice(1, -1) : end < 0 ? tail : tail.slice(0, end);
    const suffix = end < 0 ? '' : takeParts(tail.slice(end), parts);
    const label = head + suffix.replace(brackets, '').replace(revision, '').replace(editionSuffix, '').replace(edition, '');
    outside += ' ' + (suffix.match(brackets) ?? []).join(' ');
    const firstDate = dates(label, true, today)[0];
    r.writer = key(firstDate ? label.slice(0, firstDate.start) : label);
  }
  let text = quoted ? quoted[1] : stripped.replace(/[【\[(]\s*$/u, '').trim();
  if (!quoted && !key(text)) {
    text = title;
    parts.length = 0;
  }
  const others = quoted ? Array.from(stem.matchAll(quotes), m => key(m[1])).slice(1) : [];
  r.titleNote = [titleNote(outside, terms, profile), ...others,
    legacy && '@' + copy[1], ...labels.copies].filter(Boolean).join('/');
  parts.push(...labels.parts);
  if (r.parent) {
    for (const folder of folderParts(r.parent)) {
      if (parts.includes(folder) || key(text).endsWith(folder)) continue;
      (r.folderParts ??= []).push(folder);
      parts.push(folder);
    }
  }
  r.part = parts.join('/');
  // Keep unknown bracketed text, which can distinguish separate volumes.
  text = text.replace(brackets, raw => {
    const content = raw.slice(1, -1);
    const note = clean(content);
    if (/^\d+$/u.test(note)) return raw;
    if (!note || metadata.test(note) || author(note) ||
        (profile ? profile.isNote(note) : terms.has(normalize(content)))) return '';
    return raw;
  });
  text = clean(text.replace(revision, ''));
  for (let i = 0; i < 4; i++) {
    const next = clean(text.replace(edition, ''));
    if (next === text) break;
    text = next;
  }
  r.key = key(text);
  return r;
}

function canonicalize(records, counts, today, aliasesRX) {
  const keys = new Set(records.map(r => r.key).filter(Boolean));
  const aliases = new Map();
  for (const value of keys) {
    const candidates = new Set(), stamps = new Map();
    for (const rx of aliasesRX) {
      const m = rx.exec(value);
      if (m) candidates.add(m[1]);
    }
    for (const prefix of [true, false]) {
      const digits = prefix ? value.slice(0, 4) : value.slice(-4);
      if (!/^\d{4}$/.test(digits)) continue;
      const month = +digits.slice(0, 2), day = +digits.slice(2);
      if (valid(2000, month, day, today) === null) continue;
      const base = prefix ? value.slice(4) : value.slice(0, -4);
      candidates.add(base);
      stamps.set(base, {year: null, month, day});
    }
    const matches = [...candidates].filter(x => keys.has(x) && [...x].length >= 2);
    if (matches.length === 1) aliases.set(value, {base: matches[0], stamp: stamps.get(matches[0])});
    else if (matches.length > 1) bump(counts, 'ambiguous_addition_variants_retained');
  }
  const folders = new Map();
  for (const r of records) {
    const old = r.key;
    let compact;
    while (aliases.has(r.key)) {
      const alias = aliases.get(r.key);
      // Digits explicitly inside a title are part of the title, even if an
      // unquoted variant with the same digits can be parsed as month/day.
      if (r.quoted && alias.stamp) break;
      compact = compact ?? alias.stamp;
      r.key = alias.base;
    }
    if (compact) r.stamps.push(compact);
    if (old !== r.key) bump(counts, 'additional_variant_files_matched');
    r.version = version(r, folders, today);
    if (r.isBook) {
      bump(counts, 'date_source_' + r.version.source);
      if (r.version.inferred) bump(counts, 'dates_with_inferred_year');
      if (r.version.conflict) bump(counts, 'conflicting_version_date_labels');
    }
  }
}

function group(records, field) {
  const groups = new Map();
  for (const r of records) {
    if (!groups.has(r[field])) groups.set(r[field], []);
    groups.get(r[field]).push(r);
  }
  return groups;
}
// Append only after alias matching, so aliases never collapse separate parts.
function separateParts(records, counts) {
  const first = new Map(), split = new Set();
  const notes = new Map(), distinctNotes = new Set();
  for (const r of records) {
    if (!r.key) continue;
    if (!first.has(r.key)) first.set(r.key, r.part);
    else if (first.get(r.key) !== r.part) split.add(r.key);
    if (r.part) r.key += '/' + r.part;
    const note = r.titleNote || '';
    if (!notes.has(r.key)) notes.set(r.key, note);
    else if (notes.get(r.key) !== note) distinctNotes.add(r.key);
    if (note) r.key += '/#' + note;
  }
  counts.titles_with_separate_parts = split.size;
  counts.groups_with_distinct_title_notes = distinctNotes.size;
}

const fromLibrary = r => (r.item.archiveIndex ?? 0) === 0;
const relativePath = r => r.source.wrapped ? r.item.path.slice(root.length) : r.item.path;
// Keep both 32-bit fields distinct, even on devices with 53-bit integer precision.
const signature = r => r.item.crc + ':' + r.item.size;

// A flat export no longer has its date folders. Keep the ordering evidence
// separate from the original filesystem timestamp. Explicitly unknown dates
// stay unknown even if an archiver gave the file an estimated display time.
function restoreVersionDays(records, counts, today) {
  for (const r of records) {
    const day = r.version.conflict ? null : r.item.versionDay;
    if (!r.isBook || day === undefined) continue;
    if (day !== null && (!Number.isSafeInteger(day) || day !== midnight(day) ||
        day < Date.UTC(2000,0,1) - offset || day > today)) continue;
    if (day !== null && r.version.source === 'filename' && !r.version.inferred && r.version.day !== day) continue;
    bump(counts, 'date_source_' + r.version.source, -1);
    r.version = {day, source:day === null ? 'unknown' : 'saved'};
    bump(counts, 'date_source_' + r.version.source);
  }
}

function chosen(records, incremental, counts) {
  // An archiver can strip the date saved during flattening. A filesystem
  // timestamp alone cannot disprove a different, explicitly dated edition.
  // Keep the uncertainty in the next export instead of inventing a version.
  if (incremental) {
    const dated = records.some(r => ['filename','folder','saved'].includes(r.version.source));
    // Replaying the same batch must not upgrade a saved "unknown" date to a
    // filesystem time merely because its dated sibling now has a copy suffix.
    const unknown = new Set(records.filter(r=>fromLibrary(r) && r.item.versionDay === null).map(signature));
    // A manually chosen category can double as a part name. Keep that
    // original if a different file might represent a different part.
    const ambiguousPart = records.some(r=>r.partCategory) &&
      records.some(r=>r.version.day !== records[0].version.day || r.item.modified !== records[0].item.modified) &&
      new Set(records.map(r=>r.partCategory)).size > 1 && new Set(records.map(signature)).size > 1;
    for (const r of records) {
      if ((r.version.source === 'zip_mtime_only' && (dated || unknown.has(signature(r)))) ||
          (ambiguousPart && r.partCategory)) {
        bump(counts, 'date_source_' + r.version.source, -1);
        r.version = {day:null, source:'unknown'};
        bump(counts, 'date_source_unknown');
      }
    }
  }
  const sorted = records.slice().sort((a, b) =>
    (b.version.day ?? -1) - (a.version.day ?? -1) ||
    (b.item.modified ?? -1) - (a.item.modified ?? -1) ||
    (incremental && Number(fromLibrary(b)) - Number(fromLibrary(a))) ||
    b.item.index - a.item.index);
  const first = sorted[0];
  const seen = new Set();
  return sorted.filter(r => {
    const tied = r.version.day === first.version.day && r.item.modified === first.item.modified;
    if (r.version.day !== null && !tied) return false;
    const id = signature(r);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

// Evaluate changes within the very same author/part/format cohort used to
// choose winners. A tie that keeps the original as well is an addition.
function changes(candidates, winners, counts) {
  const originals = candidates.filter(fromLibrary);
  const known = new Set(originals.map(signature));
  // Unknown-date copies remain alongside any dated winner. Keeping them
  // should not hide a replacement of the library's previous dated edition.
  const replaced = originals.some(r => r.version.day !== null) &&
    !winners.some(r => fromLibrary(r) && r.version.day !== null);
  for (const r of winners) {
    if (!fromLibrary(r) && !known.has(signature(r))) {
      bump(counts, replaced ? 'updated_files' : 'added_files');
    }
  }
}

// Use the same spelling before duplicate detection and after flattening.
// In particular, a part which used to be a folder is now on the filename.
function flatName(r) {
  if (!r.folderParts?.length) return r.name;
  const dot = r.name.lastIndexOf('.');
  return r.name.slice(0,dot) + '【' + r.folderParts.join('】【') + '】' + r.name.slice(dot);
}

function pick(records, counts, keepFormats, incremental, flatten) {
  if (incremental && flatten) {
    // A previously flattened library may contain two genuinely different
    // files called "name" and "name（2）". Only suppress a replay of the
    // latter when the unsuffixed sibling exists and the new metadata agrees.
    // Do not turn a number alone into a deduplication rule.
    const sibling = (r,name) => r.parent + '/' + name;
    const names = new Set(records.filter(fromLibrary).map(r=>sibling(r,fold(flatName(r)))));
    const numbered = new Set();
    const alias = (r,name)=>JSON.stringify([name,signature(r),r.writer,r.part]);
    for (const r of records) if (fromLibrary(r)) {
      const name = fold(flatName(r));
      const base = name.replace(/(?:【副本(?:[2-9]|[1-9][0-9]+)】|（(?:[2-9]|[1-9][0-9]+)）)(?=(?:\.[^.]*)?$)/u,'');
      if (base!==name && names.has(sibling(r,base))) numbered.add(alias(r,base));
    }
    if (numbered.size) {
      const before = records.length;
      records = records.filter(r=>fromLibrary(r)||!numbered.has(alias(r,fold(flatName(r)))));
      bump(counts,'duplicate_files_excluded',before-records.length);
    }
  }
  // Attachments and ambiguous, uncredited books are normally all retained.
  // On repeat imports, suppress only exact matches already in the library.
  function preserve(subset) {
    if (!incremental) return subset;
    const identity = r => JSON.stringify([signature(r),r.part,
      flatten ? fold(flatName(r)) : relativePath(r)]);
    const existing = new Set(subset.filter(fromLibrary).map(identity));
    return subset.filter(r => {
      if (fromLibrary(r)) return true;
      if (existing.has(identity(r))) return false;
      if (flatten) existing.add(identity(r));
      bump(counts, 'added_files');
      return true;
    });
  }
  const unkeyed = records.filter(r => !r.key);
  const kept = preserve(unkeyed);
  bump(counts, 'duplicate_files_excluded', unkeyed.length - kept.length);
  const groups = group(records.filter(r => r.key), 'key');
  counts.distinct_matched_titles = groups.size;
  for (const members of groups.values()) {
    if (members.length === 1) {
      kept.push(members[0]);
      if (incremental && !fromLibrary(members[0])) bump(counts, 'added_files');
      continue;
    }
    const writers = new Set(members.map(r => r.writer));
    const selected = [];
    const differentAuthors = writers.size > 1;
    if (differentAuthors) bump(counts, 'groups_with_differing_author_labels');
    const sets = differentAuthors ? group(members, 'writer').values() : [members];
    let unresolved = differentAuthors, multipleFormats = false;
    let uncertain = writers.has('') && differentAuthors;
    for (const subset of sets) {
      if (differentAuthors && !subset[0].writer) {
        for (const r of preserve(subset)) selected.push(r);
        continue;
      }
      const formats = group(subset, 'ext');
      if (formats.size > 1) multipleFormats = true;
      for (const versions of keepFormats ? formats.values() : [subset]) {
        const winners = chosen(versions, incremental, counts);
        if (winners.length > 1) unresolved = true;
        if (winners.length > 1) uncertain = true;
        if (incremental) changes(versions, winners, counts);
        for (const r of winners) selected.push(r);
      }
    }
    for (const r of selected) kept.push(r);
    bump(counts, 'duplicate_title_groups');
    bump(counts, 'duplicate_files_excluded', members.length - selected.length);
    if (unresolved) bump(counts, 'groups_with_unresolved_versions_preserved');
    if (uncertain) bump(counts, 'groups_needing_version_review');
    const latest = members.reduce((v, r) => Math.max(v, r.version.day ?? -1), -1);
    if (members.filter(r => (r.version.day ?? -1) === latest).length > 1) bump(counts, 'groups_tied_on_date');
    if (members.some(r => r.version.source === 'zip_mtime_only')) bump(counts, 'groups_using_mtime_fallback');
    if (multipleFormats) bump(counts, 'groups_with_multiple_formats');
  }
  counts.retained_files = kept.length;
  counts.retained_book_files = kept.filter(r => r.isBook).length;
  counts.retained_supplementary_files = kept.length - counts.retained_book_files;
  counts.planned_uncompressed_bytes = kept.reduce((n, r) => n + r.item.size, 0);
  return kept.sort((a, b) => a.item.index - b.item.index);
}

// Only the first directory in an already arranged library is authoritative.
// A nested keyword folder is not a manual category. Never transfer one across
// an author, format or part boundary, even if cross-format dedupe was requested.
const editionKey = r => r.key + '/' + r.writer + '/' + r.ext;
function libraryCategories(kept, all, counts, {title, otherTitle}, flatPair = false) {
  const labels = new Map();
  const survivors = new Set(kept);
  for (const r of all) {
    if (!r.key || !fromLibrary(r)) continue;
    if (flatPair && survivors.has(r)) continue;
    const path = relativePath(r);
    const slash = path.indexOf('/');
    if (slash < 0) continue;
    const folder = path.slice(0, slash);
    if (folder !== title && folder !== otherTitle) continue;
    const id = editionKey(r);
    const category = folder === title ? 1 : 2;
    labels.set(id, (labels.get(id) ?? 0) | category);
  }
  if (flatPair) {
    // A tied edition is an addition. An undated survivor does not cancel a
    // real replacement of a separate, dated library copy.
    for (const r of kept) if (r.key && fromLibrary(r) && r.version.day !== null) labels.delete(editionKey(r));
  }
  for (const r of kept) {
    if (flatPair && fromLibrary(r)) {
      // Preserve the original positions of attachments and tied editions too.
      r.libraryCategory = relativePath(r).startsWith(title + '/') ? 1 : 2;
      continue;
    }
    if (!r.key) continue;
    r.libraryCategory = labels.get(editionKey(r));
    if (r.libraryCategory && !fromLibrary(r) && !(flatPair && r.libraryCategory === 3)) {
      bump(counts, 'category_kept_from_library');
    }
    if (r.libraryCategory === 3) bump(counts, 'files_with_conflicting_genre_tags');
  }
}

function keywordMatches(kept, all, terms, keepFormats, incremental, flatPair = false) {
  const folders = new Map();
  function matches(value) {
    const text = normalize(value);
    for (const term of terms) {
      if (text.includes(term)) return true;
    }
    return false;
  }
  function selected(record) {
    if (matches(record.stem)) return true;
    const path = flatPair && record.source.wrapped ? record.parent.slice(root.length) : record.parent;
    if (!folders.has(path)) {
      folders.set(path, path.split('/').some(name => (!flatPair && name === collection) || matches(name)));
    }
    return folders.get(path);
  }

  // A discarded edition can carry the only matching term. Never transfer
  // this across authors or when several editions of the same book remain.
  const byEdition = r => keepFormats || incremental ? editionKey(r) : r.key + '/' + r.writer;
  const winners = new Map();
  for (const r of kept) {
    if (!r.key) continue;
    const id = byEdition(r);
    winners.set(id, winners.has(id) ? null : r);
  }
  const picked = new Set();
  for (const r of all) {
    if (!selected(r)) continue;
    picked.add(r);
    if (r.key && !(incremental && fromLibrary(r))) {
      const winner = winners.get(byEdition(r));
      if (winner) picked.add(winner);
    }
  }
  return picked;
}

function categorized(kept, all, counts, terms, keepFormats, incremental) {
  const picked = keywordMatches(kept, all, terms, keepFormats, incremental);
  return kept.map(r => {
    const matched = r.libraryCategory ? r.libraryCategory === 1 : picked.has(r);
    bump(counts, matched ? 'collection_files' : 'other_files');
    return (matched ? collection : other) + '/' + r.name;
  });
}

// Check the original library before deduplication. A missing explicit folder
// entry is common in ZIPs, so also infer each directory from its member paths.
function detectLibraryPair(items, source, labels) {
  if (!source) return;
  const names = new Set();
  let hasFiles = false;
  for (const item of items) {
    if ((item.archiveIndex ?? 0) !== 0) continue;
    const path = source.wrapped ? item.path.slice(root.length) : item.path;
    if (!path && item.isDirectory) continue;
    const slash = path.indexOf('/');
    if (slash <= 0 || slash !== path.lastIndexOf('/')) return;
    const folder = path.slice(0, slash);
    if (!normalize(folder) || normalize(folder) === 'myfolder') return;
    names.add(folder);
    if (names.size > 2) return;
    if (!item.isDirectory) hasFiles = true;
  }
  if (!hasFiles || names.size !== 2) return;
  const fallbacks = new Set([normalize(other), normalize(labels.otherTitle), '其他']);
  const fallback = [...names].filter(name => fallbacks.has(normalize(name)));
  if (fallback.length !== 1) return;
  const otherTitle = fallback[0];
  const title = [...names].find(name => name !== otherTitle);
  return {title, otherTitle};
}

function pairedPaths(kept, records, counts, pair, terms, extra, profile, keepFormats) {
  libraryCategories(kept, records, counts, pair, true);
  const primary = normalize(pair.title);
  const picked = keywordMatches(kept, records, new Set([...terms, primary]), keepFormats, true, true);
  const personal = profile && profileClassifier(records, counts, profile, keepFormats, true);
  if (extra?.length) {
    const targets = new Set([primary, normalize(pairedRuleTitle(pair, profile?.grouping ?? grouping))]);
    if (profile) targets.add(normalize(profile.grouping.title));
    let rules;
    try { rules = validateCategories(extra, profile?.grouping.otherTitle ?? other); }
    catch (err) { throw new RuleError(err.message); }
    // The profile's original primary name and the library name are aliases.
    // Evaluate only their rules and combine matches for the same destination.
    const incoming = records.filter(r => !fromLibrary(r));
    for (const rule of rules) {
      if (!targets.has(normalize(rule.title))) continue;
      const sorted = assignCategories(kept, incoming, [rule], profile?.grouping.otherTitle ?? other,
        false, null, {matchTargetFolders:false});
      sorted.folders.forEach((name, i) => { if (name === rule.title) picked.add(kept[i]); });
    }
  }
  const paths = kept.map(r => {
    const matched = r.libraryCategory ? r.libraryCategory === 1 : picked.has(r) || personal?.(r);
    bump(counts, matched ? 'collection_files' : 'other_files');
    return root + (matched ? pair.title : pair.otherTitle) + '/' + r.name;
  });
  counts.category_totals = [counts.collection_files, counts.other_files];
  return paths;
}

// Precompute the original profile's evidence once. Resolve each surviving
// file lazily, only when a more specific user rule did not decide its folder.
function profileClassifier(all, counts, profile, keepFormats, incremental) {
  const {grouping: {title: collection, otherTitle: other}, markers, competing, exclude} = profile;
  const PRIMARY = 1, MIXED = 3;
  function folderMarkers(name) {
    const text = name.normalize('NFKC');
    return text === collection ? PRIMARY : markers(text);
  }
  function genreTags(r, folders) {
    let label = r.stem.replace(quotes, '');
    const mark = author(label);
    if (mark) label = label.slice(0, mark.start);
    let tags = markers(label, true);
    for (const m of r.stem.matchAll(brackets)) {
      if (!author(m[0])) tags |= markers(m[0]);
    }
    for (const m of r.stem.matchAll(quotes)) tags |= markers(m[1], true);
    if (tags) return tags;
    if (folders.has(r.parent)) return folders.get(r.parent);
    for (const part of r.parent.split('/').reverse()) {
      tags = folderMarkers(part);
      if (tags) break;
    }
    folders.set(r.parent, tags);
    return tags;
  }
  const folders = new Map(), totals = new Map(), inCollection = new Map();
  const folderId = r => (r.item.archiveIndex ?? 0) + '/' + r.parent;
  // A missing writer is its own group, just as it is during deduplication.
  // Only an explicit cross-format merge may share hints between formats.
  const byEdition = incremental || keepFormats ? editionKey : r => r.key + '/' + r.writer;
  const inherited = new Map();
  for (const r of all) {
    r.tags = genreTags(r, folders);
    if (!r.isBook) continue;
    const folder = folderId(r);
    totals.set(folder, (totals.get(folder) ?? 0) + 1);
    if (r.tags === PRIMARY) inCollection.set(folder, (inCollection.get(folder) ?? 0) + 1);
    if (r.key && !(incremental && fromLibrary(r))) {
      const id = byEdition(r);
      inherited.set(id, (inherited.get(id) ?? 0) | r.tags);
    }
  }
  return r => {
    if (r.libraryCategory) return r.libraryCategory === PRIMARY;
    let tags = r.tags;
    const id = byEdition(r);
    if (!tags && r.key) {
      tags = inherited.get(id) ?? 0;
      if (tags === PRIMARY) bump(counts, 'category_inherited_from_matching_version');
    }
    if (tags === MIXED && r.tags === MIXED && r.isBook) {
      const folder = leaf(r.parent).normalize('NFKC');
      const label = r.stem.replace(quotes, '');
      const siblings = (totals.get(folderId(r)) ?? 0) - 1;
      if (siblings >= 2 && inCollection.get(folderId(r)) === siblings && folderMarkers(folder) === PRIMARY &&
          !competing.test(label) && !exclude.test(label + ' ' + folder)) {
        tags = PRIMARY;
        bump(counts, 'conflicts_resolved_by_parent');
      }
    }
    if (tags === MIXED) bump(counts, 'files_with_conflicting_genre_tags');
    return tags === PRIMARY;
  };
}

function uniquePaths(names, genre, counts, existing) {
  const reserved = new Set(names.map(fold));
  const used = new Set(), numbers = new Map();
  const result = new Array(names.length);
  function allocate(name, index) {
    const base = fold(name);
    let selected = name;
    if (used.has(base)) {
      let n = numbers.get(base) ?? 2;
      const dot = name.lastIndexOf('.');
      const split = dot > name.lastIndexOf('/') ? dot : name.length;
      do {
        selected = name.slice(0, split) + '【副本' + (n++) + '】' + name.slice(split);
      } while (used.has(fold(selected)) || reserved.has(fold(selected)));
      numbers.set(base, n);
      bump(counts, genre ? 'flattened_name_collisions_renamed' : 'source_duplicate_member_paths');
    }
    used.add(fold(selected));
    result[index] = selected;
  }
  // A ZIP's central directory can list the new batch first. Allocate names
  // to the existing library first without reordering any output records.
  if (existing) names.forEach((name,i)=>{if (fromLibrary(existing[i])) allocate(name,i);});
  names.forEach((name,i)=>{if (!existing || !fromLibrary(existing[i])) allocate(name,i);});
  return result;
}
function layout(kept, names, genre, sources, counts, labels) {
  const directories = new Set(), times = new Map();
  const preserved = new Map();
  const files = [];
  let bytes = 0;
  function account(path, hasVersion = false) {
    const length = utf8.encode(path).length;
    bytes += length + 55 + (hasVersion ? 10 : 0);
    const depth = path.split('/').length - (path.endsWith('/') ? 1 : 0);
    if (length > 4096 || depth > 128 || bytes > 32 * 1024 * 1024 || directories.size + names.length >= 65535) {
      throw new RuleError('整理后的目录过大，请改用分类模式，或把原包拆分后再试。');
    }
  }
  function directory(path) {
    if (directories.has(path)) return;
    directories.add(path);
    account(path);
  }
  directory(root);
  if (genre) for (const title of labels) directory(root + title + '/');
  // Match original folder timestamps to their new location without rewriting
  // the input records. Retain explicit empty folders in original-layout mode.
  for (const {originals, wrapped} of sources.values()) {
    for (const [path, stamp] of originals) {
      const target = wrapped ? path : root + path;
      if (!genre) {
        for (let p = target.slice(0, -1); p; p = parentOf(p)) {
          if (directories.has(p + '/')) break;
          directory(p + '/');
        }
      }
      if (stamp != null && (!genre || (wrapped && directories.has(target)))) {
        preserved.set(target, Math.max(stamp, preserved.get(target) ?? stamp));
      }
    }
  }
  for (let i = 0; i < kept.length; i++) {
    const r = kept[i], path = names[i];
    const saveVersion = r.isBook && r.version.source !== 'zip_mtime_only';
    account(path, saveVersion);
    let modified = r.item.modified ?? null;
    if (modified === null && r.version.day !== null) {
      modified = r.version.day;
      bump(counts, 'output_abnormal_times_replaced_from_version_date');
    }
    if (modified === null) {
      const {wrapped, originals} = r.source;
      for (let p = r.parent; p; p = parentOf(p)) {
        const key = p + '/';
        // Our generated wrapper and category times aggregate unrelated books.
        // They cannot supply a missing modification time on a second pass.
        if (wrapped && (key === root || labels.some(title => key === root + title + '/'))) break;
        if (r.source.libraryFolders?.has(wrapped ? key.slice(root.length) : key)) break;
        if (originals.get(key) != null) {
          modified = originals.get(key);
          bump(counts, 'output_abnormal_times_estimated_from_parent');
          break;
        }
      }
    }
    if (modified === null) bump(counts, 'output_times_unknown');
    const entry = {sourceIndex: r.item.index, path, modified};
    if (saveVersion) entry.versionDay = r.version.day;
    files.push(entry);
    for (let p = parentOf(path); p; p = parentOf(p)) {
      const key = p + '/';
      directory(key);
      if (modified !== null && modified > (times.get(key) ?? -1)) times.set(key, modified);
    }
  }
  const used = new Set(names.map(fold));
  const entries = [];
  for (const path of [...directories].sort()) {
    const key = fold(path.slice(0, -1));
    if (used.has(key)) throw new RuleError('存在同名的文件或目录。请切换至分类模式，或先调整原包中的名称。');
    used.add(key);
    const original = preserved.get(path);
    if (original != null) bump(counts, 'original_directory_times_restored');
    entries.push({sourceIndex: null, path, modified: original ?? times.get(path) ?? null});
  }
  counts.directory_entries_written = entries.length;
  return entries.concat(files);
}

export function createPlanner(data) {
  if (!data) return {plan, grouping};
  const profile = compileProfile(data);
  const affix = '(?:' + profile.affixes + '|txt|epub|pdf)';
  profile.aliases = [new RegExp('^' + affix + '(.+)$', 'iu'),
    new RegExp('^(.+?)' + affix + '$', 'iu'), aliasesRX[2]];
  return {grouping: profile.grouping, plan: (items, genre, _keywords = [], options = {}) =>
    organize(items, genre, [], profile, options)};
}

export function plan(items, genre, keywords = [], options = {}) {
  return organize(items, genre, keywords, null, options);
}

function organize(items, genre, keywords, profile, {keepFormats = true, incremental = false,
    categories = null, preserveCategories = true, libraryPair:chosenPair}) {
  const terms = keywordSet(keywords);
  const counts = {duplicate_title_groups: 0, duplicate_files_excluded: 0, book_files: 0,
    supplementary_files: 0, invalid_timestamp_entries: 0, groups_with_multiple_formats: 0,
    groups_with_unresolved_versions_preserved: 0, added_files: 0, updated_files: 0,
    category_kept_from_library: 0};
  if (genre) { counts.collection_files = 0; counts.other_files = 0; }
  const today = midnight(Date.now());
  const sources = new Map(), records = [];
  for (const item of items) {
    // Detect a wrapper per archive, before dedupe can remove a mixed root.
    const id = item.archiveIndex ?? 0;
    if (!sources.has(id)) sources.set(id, {originals: new Map(), wrapped: true});
    const source = sources.get(id);
    if (!item.path.startsWith(root)) source.wrapped = false;
    if (item.isDirectory) {
      const {originals} = source;
      if (item.modified != null || !originals.has(item.path)) originals.set(item.path, item.modified);
      continue;
    }
    // The two chosen destinations are categories. A name like “正文” or
    // “2024-06-01” must not change the edition when a file lands there.
    const category = incremental && id === 0 && chosenPair &&
      [chosenPair.title,chosenPair.otherTitle].find(label=>item.path.startsWith(label + '/'));
    const r = identify(category ? {...item,path:item.path.slice(category.length+1)} : item, today, terms, profile);
    if (category) {
      r.item = item;
      if (folderParts(category).length) r.partCategory = category;
    }
    r.source = source;
    bump(counts, r.isBook ? 'book_files' : 'supplementary_files');
    if (r.isBook && !r.key) bump(counts, 'empty_title_unmatched');
    if (item.modified == null) bump(counts, 'invalid_timestamp_entries');
    records.push(r);
  }
  if (!records.length) throw new RuleError('压缩包里没有可整理的文件。');
  counts.source_files = records.length;
  canonicalize(records, counts, today, profile?.aliases ?? aliasesRX);
  // Reset the real parent for classification and timestamp restoration.
  for (const r of records) r.parent = parentOf(r.item.path);
  restoreVersionDays(records, counts, today);
  separateParts(records, counts);
  const kept = pick(records, counts, keepFormats, incremental, genre);
  const labels = profile?.grouping ?? grouping;
  const inherit = incremental && preserveCategories;
  const knownPair = incremental ? chosenPair ?? detectLibraryPair(items, sources.get(0), labels) : undefined;
  if (knownPair && sources.has(0)) {
    sources.get(0).libraryFolders = new Set([knownPair.title + '/', knownPair.otherTitle + '/']);
  }
  const libraryPair = genre && inherit ? knownPair : undefined;
  if (libraryPair && ([libraryPair.title,libraryPair.otherTitle].some(name=>
      typeof name!=='string' || !name.trim() || name.startsWith('.') || /[\\/:\0]/.test(name) ||
      normalize(name)==='myfolder' || name==='__MACOSX') ||
      normalize(libraryPair.title)===normalize(libraryPair.otherTitle))) {
    throw new RuleError('请选择两个不同的有效文件夹。');
  }
  // When explicitly reclassifying an update, a discarded library edition
  // must not silently restore its old category via the fallback hints.
  let evidence = records;
  if (genre && incremental && !preserveCategories) {
    const winners = new Set(kept);
    evidence = records.filter(r => !fromLibrary(r) || winners.has(r));
  }
  const extra = profile ? profile.categories : categories;
  let folders = [labels.title, labels.otherTitle], base;
  if (!genre) {
    base = kept.map(r => root + relativePath(r));
  } else if (libraryPair) {
    folders = [libraryPair.title, libraryPair.otherTitle];
    base = pairedPaths(kept, records, counts, libraryPair, terms, extra, profile, keepFormats);
  } else if (extra?.length) {
    let rules;
    try { rules = validateCategories(extra, labels.otherTitle); }
    catch (err) { throw new RuleError(err.message); }
    const personal = profile ? {
      grouping: labels, isPrimary: profileClassifier(evidence, counts, profile, keepFormats, inherit)
    } : null;
    const sorted = assignCategories(kept, evidence, rules, labels.otherTitle, inherit, personal);
    folders = categoryTitles(rules, labels);
    counts.category_totals = sorted.counts;
    counts.other_files = sorted.counts.at(-1);
    counts.collection_files = kept.length - counts.other_files;
    bump(counts, 'files_with_conflicting_genre_tags', sorted.conflicts);
    counts.category_kept_from_library = sorted.inherited;
    base = kept.map((r,i) => root + sorted.folders[i] + '/' + r.name);
  } else {
    if (inherit) libraryCategories(kept, records, counts, labels);
    if (profile) {
      const isPrimary = profileClassifier(evidence, counts, profile, keepFormats, inherit);
      base = kept.map(r => {
        const selected = isPrimary(r);
        bump(counts, selected ? 'collection_files' : 'other_files');
        return root + (selected ? labels.title : labels.otherTitle) + '/' + r.name;
      });
    } else {
      base = categorized(kept, evidence, counts, terms, keepFormats, inherit).map(name => root + name);
    }
  }
  // A volume label carried only by a directory would disappear on flattening.
  // Put that label on the filename so a later re-import can still separate it.
  if (genre) kept.forEach((r,i)=>{
    if (!r.folderParts) return;
    base[i] = base[i].slice(0,-r.name.length) + flatName(r);
    bump(counts,'volume_labels_added');
  });
  const names = uniquePaths(base, genre, counts, incremental ? kept : null);
  const result = {entries: layout(kept, names, genre, sources, counts, folders), counts};
  if (libraryPair) result.libraryPair = libraryPair;
  return result;
}
