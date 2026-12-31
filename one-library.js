// The ZIP reader owns the original items and member offsets. This module
// builds a temporary metadata view without changing either of them.
import {RuleError} from './rules.js';

const wrapper = 'myFolder/';
const fold = name => name.normalize('NFKC').trim().toLowerCase().replace(/ß/g, 'ss').replace(/ς/g, 'σ');

function inspectPaths(items) {
  // ZIPs may include explicit directory entries, including empty categories.
  // Ignore just the common wrapper entries as each shared layer is removed.
  let start = 0;
  while (true) {
    let prefix;
    for (const {path} of items) {
      if (path.length <= start) continue;
      const slash = path.indexOf('/', start);
      if (slash < 0 || (prefix && !path.startsWith(prefix, start))) {
        prefix = undefined;
        break;
      }
      prefix ??= path.slice(start, slash + 1);
    }
    if (!prefix || !items.some(row => row.path.indexOf('/', start + prefix.length) >= 0)) break;
    start += prefix.length;
  }

  const folders = new Set(), inner = new Set(), rows = [];
  for (const item of items) {
    let path = item.path.slice(start);
    // A previous export and fresh folders can coexist at the ZIP root.
    const wrapped = path.startsWith(wrapper);
    if (wrapped) path = path.slice(wrapper.length);
    if (!path) continue;
    const slash = path.indexOf('/');
    const folder = slash < 0 ? '' : path.slice(0, slash);
    if (folder) {
      folders.add(folder);
      if (wrapped) inner.add(folder);
    }
    rows.push({item, path, folder, wrapped});
  }
  return {folders, inner, rows};
}

function preferred(folders, candidates) {
  for (const label of candidates) {
    if (!label) continue;
    const key = fold(label);
    const matches = folders.filter(name => fold(name) === key);
    if (matches.length === 1) return matches[0];
  }
  return '';
}

// Return only immediate directory names to the local picker. Never expose
// member names, full paths, or the names of any stripped outer folders.
export function inspectLibrary(items, grouping = {}) {
  const {folders, inner} = inspectPaths(items);
  const names = [...folders];
  const fallbacks = [grouping.otherTitle, '其它', '其他'];
  const scope = inner.size >= 2 && preferred([...inner], fallbacks) ? [...inner] : names;
  const other = preferred(scope, fallbacks);
  const candidates = scope.filter(name => name !== other);
  const primary = preferred(candidates, [grouping.title ?? '选集']) ||
    (other && candidates.length === 1 ? candidates[0] : '');
  return {folders:names, primary, other};
}

export function splitLibrary(items, primary, other) {
  const {folders, inner, rows} = inspectPaths(items);
  if (!folders.has(primary) || !folders.has(other) || fold(primary) === fold(other)) {
    throw new RuleError('请选择原压缩包中两个不同的一级文件夹。');
  }
  const libraryInside = inner.has(primary) && inner.has(other);
  return rows.map(({item, path, folder, wrapped}) => {
    // If an outside folder happens to have the same name as an original
    // category, its members still belong to the incoming files.
    const original = (folder === primary || folder === other) && (!libraryInside || wrapped);
    return {...item, path, archiveIndex:original ? 0 : 1};
  });
}
