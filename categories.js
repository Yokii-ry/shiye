// Matching stays local. Temporary rules and saved profile rules share the
// same normalization, but only a personal profile has a built-in main group.
export function fold(text) {
  return text.normalize('NFKC').trim().toLowerCase().replace(/ß/g, 'ss').replace(/ς/g, 'σ');
}

function clean(value) {
  if (typeof value !== 'string') throw new Error('分类名称和条件必须是文字。');
  const text = value.normalize('NFKC').trim();
  if ([...text].length > 32) throw new Error('每个分类名、目录名和关键词最多 32 个字符。');
  if (/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(text)) {
    throw new Error('分类名称和条件中不能含有控制字符。');
  }
  return text;
}

function directory(text) {
  if (!text || /^[.]|[.]$|[\\/:*?"<>|]/u.test(text) ||
      /^(?:__macosx|(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?)$/iu.test(text)) {
    throw new Error('请填写有效的单层目录名，不能使用路径或系统保留名称。');
  }
  return text;
}

function terms(values, isFolder) {
  if (!Array.isArray(values)) throw new Error('目录名和文件名关键词需要分别填写。');
  const unique = new Map();
  for (const value of values) {
    const text = clean(value);
    if (!text) continue;
    const key = fold(text);
    if (!unique.has(key)) unique.set(key, isFolder ? directory(text) : text);
    if (unique.size > 20) throw new Error('每组最多可填 20 个目录名和 20 个文件名关键词。');
  }
  return [...unique.values()];
}

export function validateCategories(rules, fallback = '其它') {
  if (!Array.isArray(rules) || rules.length < 1 || rules.length > 8) {
    throw new Error('请设置 1 至 8 组分类。');
  }
  const names = new Set(['myfolder', fold(directory(clean(fallback)))]);
  if (names.size < 2) throw new Error('默认分类名称不能与压缩包根目录重名。');
  return Array.from(rules, rule => {
    if (!rule || typeof rule !== 'object') throw new Error('请完整填写每组分类。');
    const title = directory(clean(rule.title));
    const id = fold(title);
    if (names.has(id)) throw new Error('分类名不能重复，也不能与默认分类或根目录重名。');
    names.add(id);
    const folders = terms(rule.folders, true);
    const words = terms(rule.words, false);
    if (!folders.length && !words.length) throw new Error('每组至少填写一个目录名或文件名关键词。');
    if (rule.folderMatch !== undefined && !['contains','exact'].includes(rule.folderMatch)) {
      throw new Error('请选择文件夹名称的匹配方式。');
    }
    // Legacy rules without this field matched a whole folder name.
    return rule.folderMatch === undefined ? {title,folders,words} :
      {title,folders,words,folderMatch:rule.folderMatch};
  });
}

// An existing ZIP folder is not a newly created rule label. Display it as
// selected, but use the main category as the rule key if the archive name
// cannot be stored in the profile (length, reserved name or fallback).
export function pairedRuleTitle(pair, grouping) {
  try {
    const title = directory(clean(pair.title));
    if (fold(title) !== 'myfolder' && fold(title) !== fold(grouping.otherTitle)) return title;
  } catch { /* The existing folder stays unchanged. */ }
  return grouping.title;
}

// This order is also the contract for the preview's category_totals array.
// Keep the spelling of the built-in folder even when a user types a variant.
export function categoryTitles(rules, grouping) {
  const {title, otherTitle} = grouping;
  if (!rules?.length) return [title, otherTitle];
  const titles = new Map();
  if (!grouping.editable) titles.set(fold(title), title);
  for (const rule of rules) {
    const key = fold(rule.title);
    if (!titles.has(key)) titles.set(key, clean(rule.title));
  }
  return [...titles.values(), otherTitle];
}

// A conflict at one priority never falls through to a lower-priority match.
const conflict = -1;
function combine(a, b) {
  if (a === undefined) return b;
  return b === undefined || a === b ? a : conflict;
}
const original = r => (r.item.archiveIndex ?? 0) === 0;
const edition = r => JSON.stringify([r.key, r.part, r.writer, r.ext]);

export function assignCategories(kept, all, rules, fallback = '其它', incremental = false, personal = null,
    {matchTargetFolders = true} = {}) {
  const groups = validateCategories(rules, fallback);
  const titles = categoryTitles(groups, personal?.grouping ?? {editable:true, otherTitle:clean(fallback)});
  const defaults = titles.length - 1;
  const names = new Map(titles.map((title, i) => [fold(title), i]));
  const byFolder = new Map(), fragments = [], byName = new Map();
  for (const {title, folders, words, folderMatch} of groups) {
    const i = names.get(fold(title));
    for (const folder of folders) {
      const key = fold(folder);
      if (folderMatch === 'contains') fragments.push([key,i]);
      else byFolder.set(key, combine(byFolder.get(key), i));
    }
    byName.set(i, words.map(fold));
  }
  const cache = new Map();
  function location(r) {
    const parent = r.source?.wrapped ? r.parent.slice('myFolder/'.length) : r.parent;
    if (cache.has(parent)) return cache.get(parent);
    const parts = parent ? parent.split('/').map(fold) : [];
    const first = names.get(parts[0]);
    // A paired library already matches its actual folder name separately.
    // Its internal rule key may be an alias unrelated to any input path.
    let match = matchTargetFolders && byName.has(first) ? first : undefined;
    for (const part of parts) {
      match = combine(match, byFolder.get(part));
      for (const [key,category] of fragments) {
        if (part.includes(key)) match = combine(match, category);
      }
    }
    const info = {first, match};
    cache.set(parent, info);
    return info;
  }
  function filename(stem) {
    const name = fold(stem);
    let match;
    for (const [i, words] of byName) {
      if (words.some(word => name.includes(word))) match = combine(match, i);
    }
    return match;
  }

  // A new version inherits a manual choice only if it replaced the old one.
  // Ties that retain a library file alongside a new file are additions.
  const prior = new Map();
  if (incremental) {
    const survivors = new Set(kept);
    for (const r of all) {
      if (!r.key || !original(r) || survivors.has(r)) continue;
      const first = location(r).first;
      if (first === undefined) continue;
      const id = edition(r);
      prior.set(id, combine(prior.get(id), first));
    }
    for (const r of kept) if (r.key && original(r) && r.version?.day !== null) prior.delete(edition(r));
  }
  // Only reuse a discarded version's evidence if the winner has no match
  // and is the only retained edition of this author, part and format.
  const targets = new Map(), hints = new Map();
  for (const r of kept) if (r.key) {
    const id = edition(r);
    targets.set(id, targets.has(id) ? null : r);
  }
  for (const r of all) {
    if (!r.key) continue;
    const winner = targets.get(edition(r));
    if (!winner || r === winner) continue;
    const hint = hints.get(winner) ?? {};
    const folder = location(r).match;
    hint.folder = combine(hint.folder, folder);
    if (folder === undefined) hint.word = combine(hint.word, filename(r.stem));
    hints.set(winner, hint);
  }
  let conflicts = 0, inherited = 0;
  const counts = titles.map(() => 0);
  const folders = kept.map(r => {
    const {first, match} = location(r);
    let index;
    if (incremental && original(r)) index = first;
    else if (incremental && r.key) {
      index = prior.get(edition(r));
      if (index !== undefined && index !== conflict) inherited++;
    }
    const hint = hints.get(r);
    index ??= match ?? filename(r.stem) ?? hint?.folder ?? hint?.word;
    if (index === undefined) index = personal?.isPrimary(r) ? 0 : defaults;
    if (index === conflict) {
      conflicts++;
      index = defaults;
    }
    counts[index]++;
    return titles[index];
  });
  return {folders, counts, conflicts, inherited};
}
