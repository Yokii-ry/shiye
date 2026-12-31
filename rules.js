// Pure metadata planner. The caller owns the ZIP bytes. Nothing is persisted here.
import {compileProfile} from './profile.js';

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
const revision = /(?:更新至|更至|更新到|至)\s*第?\s*\d+\s*[章回节節].*$/u;
const edition = /(?:已完结|已完結|完结|完結|连载中|連載中|全文完|正文完|全本|精校版|修订版|修訂版)\s*$/u;
const metadata = /^(?:\d+|(?:第?\d+[-~至])?第?\d+[章回节頁页]|完结|完結|连载中|連載中|连载|已完结|全本|完整版|全文完|正文完|精校版|修订版|修訂版|番外全|含番外|校对版|未完|更新.*|更至.*|共\d+.*|\d+万字|\d+字|(?:txt|epub|pdf|完结)[+\s、,，/\-·]*)$/iu;
const fullRX = /(?:(20\d{2}|2\d)[.年_/-](\d{1,2})[.月_/-](\d{1,2})[日号]?|((?:20\d{2}|2\d)\d{4})|(\d{1,2})[.月_/-](\d{1,2})[日号]?)(?!\d)/gu;
const compactRX = /(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?!\d)/gu;
const dateLabel = /(?:更新(?:于|至)?|日期|版本|修订(?:于)?|更于)\s*[:：]?\s*$/u;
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
      if (!inside && !separated && !labeled && (compact || (clean(left) && clean(right)))) return;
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
  let outerYear = null, folder = null;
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
      if (day !== null) folder = {day, source: 'folder', inferred: token.year == null};
    }
    outerYear = info.year ?? outerYear;
  }
  let chosen = null, conflict = false;
  for (const token of r.stamps) {
    const day = resolve(token, folder?.day ?? mtime, folder ? null : outerYear, today);
    if (day === null) continue;
    const prior = chosen?.day ?? folder?.day;
    if (prior != null && prior !== day) conflict = true;
    if (!chosen || day > chosen.day) chosen = {day, source: 'filename', inferred: token.year == null};
  }
  if (chosen) return {...chosen, conflict};
  return folder ?? {day: mtime, source: mtime === null ? 'unknown' : 'zip_mtime_only'};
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

function identify(item, today, terms, profile) {
  const name = leaf(item.path);
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  const stem = (dot > 0 ? name.slice(0, dot) : name).normalize('NFKC');
  const r = {item, name, parent: parentOf(item.path), ext, stem, isBook: books.has(ext),
    key: '', writer: '', stamps: dates(stem, true, today)};
  if (!r.isBook) return r;
  const unquoted = stem.replace(quotes, '');
  const mark = author(unquoted);
  if (mark) {
    const label = unquoted.slice(mark.end).replace(brackets, '');
    const firstDate = dates(label, true, today)[0];
    r.writer = key(firstDate ? label.slice(0, firstDate.start) : label);
  }
  const quoted = /《([^》]+)》/u.exec(stem);
  let text;
  if (quoted) text = quoted[1];
  else {
    text = (mark ? stem.slice(0, mark.start) : stem).replace(/[【\[(]\s*$/u, '').trim();
    const tokens = text === stem ? r.stamps : dates(text, true, today);
    for (let i = tokens.length - 1; i >= 0; i--) {
      const t = tokens[i];
      text = text.slice(0, t.start).replace(dateLabel, '') + ' ' + text.slice(t.end);
    }
  }
  // Keep unknown bracketed text, which can distinguish separate volumes.
  text = text.replace(brackets, raw => {
    const content = raw.slice(1, -1);
    const note = clean(content);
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
function chosen(records) {
  const sorted = records.slice().sort((a, b) =>
    (b.version.day ?? -1) - (a.version.day ?? -1) ||
    (b.item.modified ?? -1) - (a.item.modified ?? -1) ||
    b.item.index - a.item.index);
  const first = sorted[0];
  const seen = new Set();
  return sorted.filter(r => {
    const tied = r.version.day === first.version.day && r.item.modified === first.item.modified;
    if (r.version.day !== null && !tied) return false;
    // Never combine the two 32-bit integers into a potentially lossy JS number.
    const signature = r.item.crc + ':' + r.item.size;
    if (seen.has(signature)) return false;
    seen.add(signature);
    return true;
  });
}
function pick(records, counts) {
  const kept = records.filter(r => !r.key);
  const groups = group(records.filter(r => r.key), 'key');
  counts.distinct_matched_titles = groups.size;
  for (const members of groups.values()) {
    if (members.length === 1) { kept.push(members[0]); continue; }
    const writers = new Set(members.map(r => r.writer).filter(Boolean));
    let selected;
    if (writers.size > 1) {
      selected = [];
      for (const [writer, subset] of group(members, 'writer')) {
        for (const r of writer ? chosen(subset) : subset) selected.push(r);
      }
      bump(counts, 'groups_with_differing_author_labels');
    } else selected = chosen(members);
    for (const r of selected) kept.push(r);
    bump(counts, 'duplicate_title_groups');
    bump(counts, 'duplicate_files_excluded', members.length - selected.length);
    if (selected.length > 1) bump(counts, 'groups_with_unresolved_versions_preserved');
    const latest = members.reduce((v, r) => Math.max(v, r.version.day ?? -1), -1);
    if (members.filter(r => (r.version.day ?? -1) === latest).length > 1) bump(counts, 'groups_tied_on_date');
    if (members.some(r => r.version.source === 'zip_mtime_only')) bump(counts, 'groups_using_mtime_fallback');
    if (new Set(members.map(r => r.ext)).size > 1) bump(counts, 'groups_with_multiple_formats');
  }
  counts.retained_files = kept.length;
  counts.retained_book_files = kept.filter(r => r.isBook).length;
  counts.planned_uncompressed_bytes = kept.reduce((n, r) => n + r.item.size, 0);
  return kept.sort((a, b) => a.item.index - b.item.index);
}

function categorized(kept, all, counts, terms) {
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
    const path = record.parent;
    if (!folders.has(path)) {
      folders.set(path, path.split('/').some(name => name === collection || matches(name)));
    }
    return folders.get(path);
  }

  // A discarded edition can carry the only matching term. Never transfer
  // this across authors or when several editions of the same book remain.
  const byEdition = r => r.key + '/' + r.writer;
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
    if (r.key) {
      const winner = winners.get(byEdition(r));
      if (winner) picked.add(winner);
    }
  }
  return kept.map(r => {
    const matched = picked.has(r);
    bump(counts, matched ? 'collection_files' : 'other_files');
    return (matched ? collection : other) + '/' + r.name;
  });
}

function categorizedByProfile(kept, all, counts, profile) {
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
  const inherited = new Map(), authors = new Map();
  for (const r of all) {
    r.tags = genreTags(r, folders);
    if (!r.isBook) continue;
    totals.set(r.parent, (totals.get(r.parent) ?? 0) + 1);
    if (r.tags === PRIMARY) inCollection.set(r.parent, (inCollection.get(r.parent) ?? 0) + 1);
    if (r.key) {
      inherited.set(r.key, (inherited.get(r.key) ?? 0) | r.tags);
      if (r.writer) {
        if (!authors.has(r.key)) authors.set(r.key, new Set());
        authors.get(r.key).add(r.writer);
      }
    }
  }
  return kept.map(r => {
    let tags = r.tags;
    if (!tags && r.key && (authors.get(r.key)?.size ?? 0) <= 1) {
      tags = inherited.get(r.key) ?? 0;
      if (tags === PRIMARY) bump(counts, 'category_inherited_from_matching_version');
    }
    if (tags === MIXED && r.tags === MIXED && r.isBook) {
      const folder = leaf(r.parent).normalize('NFKC');
      const label = r.stem.replace(quotes, '');
      const siblings = (totals.get(r.parent) ?? 0) - 1;
      if (siblings >= 2 && inCollection.get(r.parent) === siblings && folderMarkers(folder) === PRIMARY &&
          !competing.test(label) && !exclude.test(label + ' ' + folder)) {
        tags = PRIMARY;
        bump(counts, 'conflicts_resolved_by_parent');
      }
    }
    if (tags === MIXED) bump(counts, 'files_with_conflicting_genre_tags');
    bump(counts, tags === PRIMARY ? 'collection_files' : 'other_files');
    return (tags === PRIMARY ? collection : other) + '/' + r.name;
  });
}

function uniquePaths(names, genre, counts) {
  const reserved = new Set(names.map(fold));
  const used = new Set(), numbers = new Map();
  return names.map(name => {
    const base = fold(name);
    let selected = name;
    if (used.has(base)) {
      let n = numbers.get(base) ?? 2;
      const dot = name.lastIndexOf('.');
      const split = dot > name.lastIndexOf('/') ? dot : name.length;
      do {
        selected = name.slice(0, split) + '（' + (n++) + '）' + name.slice(split);
      } while (used.has(fold(selected)) || reserved.has(fold(selected)));
      numbers.set(base, n);
      bump(counts, genre ? 'flattened_name_collisions_renamed' : 'source_duplicate_member_paths');
    }
    used.add(fold(selected));
    return selected;
  });
}
function layout(kept, names, genre, originals, wrapped, counts, {title: collection, otherTitle: other}) {
  const directories = new Set(), times = new Map();
  const preserved = new Map();
  const files = [];
  let bytes = 0;
  function account(path) {
    const length = utf8.encode(path).length;
    bytes += length + 55;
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
  if (genre) {
    directory(root + collection + '/');
    directory(root + other + '/');
  }
  // Match original folder timestamps to their new location without rewriting
  // the input records. Retain explicit empty folders in original-layout mode.
  for (const [path, stamp] of originals) {
    const target = wrapped && path.startsWith(root) ? path : root + path;
    if (!genre) {
      for (let p = target.slice(0, -1); p; p = parentOf(p)) {
        if (directories.has(p + '/')) break;
        directory(p + '/');
      }
    }
    if (stamp != null && (!genre || (wrapped && target === path && directories.has(target)))) {
      preserved.set(target, stamp);
    }
  }
  for (let i = 0; i < kept.length; i++) {
    const r = kept[i], path = names[i];
    account(path);
    let modified = r.item.modified ?? null;
    if (modified === null && r.version.day !== null) {
      modified = r.version.day;
      bump(counts, 'output_abnormal_times_replaced_from_version_date');
    }
    if (modified === null) {
      for (let p = r.parent; p; p = parentOf(p)) {
        const key = p + '/';
        // Our generated wrapper and category times aggregate unrelated books.
        // They cannot supply a missing modification time on a second pass.
        if (wrapped && (key === root || key === root + collection + '/' || key === root + other + '/')) break;
        if (originals.get(key) != null) {
          modified = originals.get(key);
          bump(counts, 'output_abnormal_times_estimated_from_parent');
          break;
        }
      }
    }
    if (modified === null) bump(counts, 'output_times_unknown');
    files.push({sourceIndex: r.item.index, path, modified});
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
  return {grouping: profile.grouping, plan: (items,genre) => organize(items,genre,[],profile)};
}

export function plan(items, genre, keywords = []) {
  return organize(items, genre, keywords, null);
}

function organize(items, genre, keywords, profile) {
  const terms = keywordSet(keywords);
  const counts = {duplicate_title_groups: 0, duplicate_files_excluded: 0, book_files: 0,
    supplementary_files: 0, invalid_timestamp_entries: 0};
  if (genre) { counts.collection_files = 0; counts.other_files = 0; }
  const today = midnight(Date.now());
  const originals = new Map(), records = [];
  for (const item of items) {
    if (item.isDirectory) {
      if (item.modified != null || !originals.has(item.path)) originals.set(item.path, item.modified);
      continue;
    }
    const r = identify(item, today, terms, profile);
    bump(counts, r.isBook ? 'book_files' : 'supplementary_files');
    if (r.isBook && !r.key) bump(counts, 'empty_title_unmatched');
    if (item.modified == null) bump(counts, 'invalid_timestamp_entries');
    records.push(r);
  }
  if (!records.length) throw new RuleError('压缩包里没有可整理的文件。');
  counts.source_files = records.length;
  canonicalize(records, counts, today, profile?.aliases ?? aliasesRX);
  const kept = pick(records, counts);
  // Decide against all eligible input files, before excluding older versions.
  // Preserve a real nested folder named myFolder when the source has mixed roots.
  const wrapped = records.every(r => r.item.path.startsWith(root));
  const base = genre
    ? (profile ? categorizedByProfile(kept, records, counts, profile)
      : categorized(kept, records, counts, terms)).map(name => root + name)
    : kept.map(r => wrapped ? r.item.path : root + r.item.path);
  const names = uniquePaths(base, genre, counts);
  return {entries: layout(kept, names, genre, originals, wrapped, counts, profile?.grouping ?? grouping), counts};
}
