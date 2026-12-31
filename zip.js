// Ordinary, one-volume ZIPs. Only headers and directory metadata enter JS.
// The file data stays in opaque Blob slices, including during verification.
export class ZipError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ZipError';
  }
}

const INVALID = '压缩包结构异常或不完整，请检查原文件。';
const LIMIT = '压缩包超出处理上限，请拆分成较小的普通 ZIP。';
const MULTI = '暂不支持 ZIP64 或分卷压缩包，请使用普通 ZIP。';
const EMPTY = '压缩包为空，或没有可处理的普通文件。';
const ENCODING = '无法识别文件名，请使用 UTF-8 或 GB18030 编码的压缩包。';
const COLLISION = '导出路径重名，请切换整理方式或检查原包。';
const VERIFY = '导出文件未通过元数据校验，已停止保存。';
const CHANGED = '原压缩包已变化，请重新选择并预览。';
const UNREADABLE = '无法读取压缩包，请确认原文件已保存在本机。';
const U32 = 0xffffffff;
const U16 = 0xffff;
const MAX_TABLE = 32 * 1024 ** 2;
const MAX_UNPACKED = 10 * 1024 ** 3;
const ZONE = 8 * 3600 * 1000;
const DAY = 86400000;
// Private ZIP extra record: tag + length, "SHY1", then an unsigned number of
// UTC+8 calendar days since 2000-01-01. 0xffff explicitly means unknown.
// This is independent of DOS/UT modification times. A repacker can remove it.
const VERSION_TAG = 0xa71e;
const VERSION_MAGIC = 0x31594853;
const VERSION_EPOCH = Date.UTC(2000, 0, 1) - ZONE;
const VERSION_BYTES = 10;
const encoder = new TextEncoder();
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const u16 = (view, at) => view.getUint16(at, true);
const u32 = (view, at) => view.getUint32(at, true);
const put16 = (view, at, n) => view.setUint16(at, n, true);
const put32 = (view, at, n) => view.setUint32(at, n, true);

function requireZip(ok, message = INVALID) {
  if (!ok) throw new ZipError(message);
}

let readBlock = block => block.arrayBuffer();
// Some file:// engines reject byte reads inside a blob worker. The host
// can transfer the same bounded metadata block back without decoding it.
export function setBlockReader(reader) { readBlock = reader; }

// This is the only byte-reading path. Every call passes an exact metadata
// range, never a window that includes part of a known member's packed data.
async function metadata(blob, offset, length) {
  requireZip(Number.isSafeInteger(offset) && Number.isSafeInteger(length) &&
    offset >= 0 && length >= 0 && offset + length <= blob.size);
  const data = await readBlock(blob.slice(offset, offset + length));
  requireZip(data.byteLength === length);
  return new DataView(data);
}

function validTime(ms) {
  return Number.isSafeInteger(ms) && ms >= VERSION_EPOCH &&
    Math.floor((ms + ZONE) / DAY) <= Math.floor((Date.now() + ZONE) / DAY);
}

function fromDOS(day, time) {
  const y = (day >>> 9) + 1980, m = (day >>> 5) & 15, d = day & 31;
  const h = time >>> 11, min = (time >>> 5) & 63, s = (time & 31) * 2;
  if (!m || m > 12 || !d || h > 23 || min > 59 || s > 59) return null;
  const utc = Date.UTC(y, m - 1, d, h, min, s);
  if (new Date(utc).getUTCDate() !== d || !validTime(utc - ZONE)) return null;
  return utc - ZONE;
}

function toDOS(ms) {
  if (ms === null) return { day: 33, time: 0, extra: new Uint8Array(0) };
  requireZip(validTime(ms) && ms < (U32 + 1) * 1000);
  const d = new Date(ms + ZONE);
  const day = ((d.getUTCFullYear() - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate();
  const time = (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >>> 1);
  const extra = new Uint8Array(9);
  const view = new DataView(extra.buffer);
  put16(view, 0, 0x5455);
  put16(view, 2, 5);
  extra[4] = 1;
  put32(view, 5, Math.floor(ms / 1000));
  return { day, time, extra };
}

function safePath(path, directory) {
  if (typeof path !== 'string' || !path || path.endsWith('/') !== directory ||
      /[\0\\:]/.test(path) || encoder.encode(path).length > 4096) return false;
  const parts = (directory ? path.slice(0, -1) : path).split('/');
  return parts.length <= 128 && parts.every(p => p && !p.startsWith('.') && p !== '__MACOSX');
}

function decodeName(bytes, markedUTF8) {
  try { return utf8.decode(bytes); } catch {
    if (!markedUTF8) {
      try { return new TextDecoder('gb18030', { fatal: true }).decode(bytes); } catch { /* reject */ }
    }
    throw new ZipError(ENCODING);
  }
}

// Info-ZIP Unicode Path fields identify the legacy filename by CRC.
// This checksum is calculated only on the name, never the member body.
function nameCRC(bytes) {
  let crc = U32;
  for (const byte of bytes) {
    crc ^= byte;
    for (let n = 0; n < 8; n++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (~crc) >>> 0;
}

function extraFields(table, p, end, rawName) {
  let name = null, modified = null, versionDay, seenVersion = false;
  while (p + 4 <= end) {
    const tag = u16(table, p), length = u16(table, p + 2);
    p += 4;
    requireZip(p + length <= end);
    requireZip(tag !== 1, MULTI);
    if (tag === 0x5455 && length >= 5 && (table.getUint8(p) & 1)) {
      const ms = u32(table, p + 1) * 1000;
      if (validTime(ms)) modified = ms;
    }
    if (tag === 0x7075 && length > 5 && table.getUint8(p) === 1 &&
        u32(table, p + 1) === nameCRC(rawName)) {
      name = decodeName(new Uint8Array(table.buffer, p + 5, length - 5), true);
    }
    if (tag === VERSION_TAG && length >= 4 && u32(table, p) === VERSION_MAGIC) {
      // An invalid or ambiguous hint must not decide which file survives.
      // Unrelated private fields (including other versions) are ignored.
      if (seenVersion || length !== VERSION_BYTES - 4) versionDay = undefined;
      else {
        const days = u16(table, p + 4);
        const ms = VERSION_EPOCH + days * DAY;
        if (days === U16) versionDay = null;
        else if (validTime(ms)) versionDay = ms;
      }
      seenVersion = true;
    }
    p += length;
  }
  return { name, modified, versionDay };
}

// For commented archives we can skip known-size local records without
// reading their payloads. A streaming record may defer its sizes to a data
// descriptor. In that case the central directory must supply the lengths.
async function firstPossibleEnd(blob, header) {
  let pos = 0, files = 0;
  for (;;) {
    const packed = u32(header, 18);
    requireZip(packed !== U32 && u32(header, 22) !== U32, MULTI);
    pos += 30 + u16(header, 26) + u16(header, 28) + packed;
    files++;
    requireZip(files < U16 && pos + files * 46 + 22 <= blob.size);
    if (u16(header, 6) & 8) return pos + files * 46;
    const tag = u32(await metadata(blob, pos, 4), 0);
    if (tag === 0x02014b50) return pos + files * 46;
    requireZip(tag === 0x04034b50);
    header = await metadata(blob, pos, 30);
  }
}

async function directoryInfo(blob) {
  requireZip(blob.size < U32, LIMIT);
  requireZip(blob.size >= 22);
  const tag = u32(await metadata(blob, 0, 4), 0);
  requireZip(tag !== 0x06054b50, EMPTY);
  requireZip(tag !== 0x08074b50 && tag !== 0x06064b50, MULTI);
  requireZip(tag === 0x04034b50 && blob.size >= 30 + 46 + 22);
  const first = await metadata(blob, 0, 30);
  requireZip(u32(first, 18) !== U32 && u32(first, 22) !== U32, MULTI);
  const lower = 30 + u16(first, 26) + u16(first, 28) + u32(first, 18);
  requireZip(lower + 46 + 22 <= blob.size);
  const last = blob.size - 22;
  const fixed = await metadata(blob, last, 22);
  let end = last, footer = fixed;
  if (u32(fixed, 0) !== 0x06054b50 || u16(fixed, 20) !== 0) {
    // ZIP comments are variable-length. Avoid the usual 64 KiB tail read,
    // which could include books. A nonempty ZIP always has at least one
    // 46-byte central header immediately before the EOCD. With 32-byte steps
    // even the final overlapping window stays within metadata.
    const bound = Math.min(U16, last - await firstPossibleEnd(blob, first));
    requireZip(bound > 0);
    const tail = new Uint8Array(bound + 22);
    tail.set(new Uint8Array(fixed.buffer), bound);
    const view = new DataView(tail.buffer);
    let found = false;
    for (let scanned = 0; scanned < bound && !found;) {
      const next = Math.min(scanned + 32, bound);
      const window = await metadata(blob, last - next, next - scanned);
      tail.set(new Uint8Array(window.buffer), bound - next);
      for (let n = scanned + 1; n <= next; n++) {
        const p = bound - n;
        if (u32(view, p) === 0x06054b50 && u16(view, p + 20) === n) {
          end = last - n;
          footer = new DataView(tail.buffer, p, 22);
          found = true;
          break;
        }
      }
      scanned = next;
    }
    requireZip(found);
  }
  const count = u16(footer, 10), length = u32(footer, 12), start = u32(footer, 16);
  requireZip(!u32(footer, 4) && u16(footer, 8) === count && count < U16 &&
    length < U32 && start < U32, MULTI);
  requireZip(length <= MAX_TABLE, LIMIT);
  requireZip(count && count * 46 <= length && start >= lower && start + length === end);
  return { count, start, length };
}

async function localRange(blob, record, next) {
  const { local, flags, method, rawName, item } = record;
  requireZip(local + 30 <= next);
  const header = await metadata(blob, local, 30);
  requireZip(u32(header, 0) === 0x04034b50 && u16(header, 6) === flags &&
    u16(header, 8) === method && u16(header, 26) === rawName.length);
  if (!(flags & 8)) {
    requireZip(u32(header, 14) === item.crc && u32(header, 18) === item.compressedSize &&
      u32(header, 22) === item.size);
  }
  const start = local + 30 + rawName.length + u16(header, 28);
  requireZip(start + item.compressedSize <= next);
  const name = await metadata(blob, local + 30, rawName.length);
  requireZip(rawName.every((byte, i) => byte === name.getUint8(i)));
  return { item, method, start };
}

// Send only counts. Even a fast stage reports its two endpoints.
function progress(stage, total, notify) {
  if (typeof notify !== 'function' || !total) return;
  let last = performance.now();
  notify(stage, 0, total);
  return done => {
    const now = performance.now();
    if (done < total && now - last < 100) return;
    last = now;
    notify(stage, done, total);
  };
}

async function parse(blob, stage, onProgress, remaining) {
  requireZip(blob && Number.isSafeInteger(blob.size) && typeof blob.slice === 'function');
  const { count, start, length } = await directoryInfo(blob);
  // Check the aggregate budget before reading the next directory into memory.
  // Count all central records, including directories and ignored entries.
  if (remaining) {
    requireZip(count <= remaining.count && length <= remaining.bytes, LIMIT);
    remaining.count -= count;
    remaining.bytes -= length;
  }
  const report = progress(stage, count, onProgress);
  const table = await metadata(blob, start, length);
  const items = [], records = [], members = new Map();
  let p = 0, skipped = 0, encrypted = 0, unpacked = 0, packed = 0;
  for (let index = 0; index < count; index++) {
    requireZip(p + 46 <= length && u32(table, p) === 0x02014b50);
    const flags = u16(table, p + 8), method = u16(table, p + 10);
    const crc = u32(table, p + 16), compressedSize = u32(table, p + 20), size = u32(table, p + 24);
    const nameEnd = p + 46 + u16(table, p + 28);
    const extraEnd = nameEnd + u16(table, p + 30);
    const next = extraEnd + u16(table, p + 32), local = u32(table, p + 42);
    requireZip(!u16(table, p + 34) && compressedSize < U32 && size < U32 && local < U32, MULTI);
    requireZip(next <= length && local + 30 <= start);
    // Bound all advertised ranges before scheduling parallel header reads.
    // The local extra fields, checked below, may only increase this minimum.
    const record = { local, minimumEnd: local + 30 + u16(table, p + 28) + compressedSize };
    records.push(record);
    if (flags & 0x41) { encrypted++; skipped++; p = next; continue; }
    const rawName = new Uint8Array(table.buffer, p + 46, nameEnd - p - 46);
    const extra = extraFields(table, nameEnd, extraEnd, rawName);
    const decoded = extra.name ?? decodeName(rawName, flags & 0x800);
    // Keep common author/date labels while rejecting drive and stream syntax.
    const path = decoded.replace(/(作者|更新于|日期|版本|\bby)(\s*):/gi, '$1$2：');
    const isDirectory = path.endsWith('/');
    const mode = (u32(table, p + 38) >>> 16) & 0xf000;
    if (!safePath(path, isDirectory) || (mode && mode !== (isDirectory ? 0x4000 : 0x8000))) {
      skipped++; p = next; continue;
    }
    requireZip((method === 0 || method === 8) && !(flags & ~0x080e),
      '包含暂不支持的压缩方式。请使用普通 ZIP 的存储或 Deflate 模式。');
    requireZip((method !== 0 || compressedSize === size) && (!isDirectory || !size));
    unpacked += size;
    packed += compressedSize;
    requireZip(unpacked <= MAX_UNPACKED, LIMIT);
    const modified = extra.modified ?? fromDOS(u16(table, p + 14), u16(table, p + 12));
    const item = { index, path, modified, crc, size, compressedSize, isDirectory };
    if (!isDirectory && extra.versionDay !== undefined) item.versionDay = extra.versionDay;
    items.push(item);
    Object.assign(record, { item, flags, method, rawName });
    p = next;
  }
  requireZip(p === length);
  requireZip(unpacked <= Math.max(packed, 1) * 1000, LIMIT);
  records.sort((a, b) => a.local - b.local);
  requireZip(records[0].local === 0);
  for (let i = 0; i < records.length; i++) {
    requireZip(records[i].minimumEnd <= (records[i + 1]?.local ?? start));
  }
  // Keep the number of asynchronous file reads bounded on mobile Safari.
  for (let i = 0; i < records.length; i += 16) {
    await Promise.all(records.slice(i, i + 16).map(async (record, j) => {
      if (!record.item) return;
      const next = records[i + j + 1]?.local ?? start;
      const member = await localRange(blob, record, next);
      if (!record.item.isDirectory) members.set(record.item.index, member);
    }));
    if (i + 16 < count) report?.(i + 16);
  }
  requireZip(members.size, encrypted ? '没有可处理的未加密文件，请先在本机去除 ZIP 密码。' : EMPTY);
  report?.(count);
  return { items, skipped, members, blob, sourceSize: blob.size, sourceTime: blob.lastModified };
}

export async function readArchive(blob, onProgress) {
  try { return await parse(blob, 'read', onProgress); }
  catch (error) {
    if (error instanceof ZipError) throw error;
    throw new ZipError(UNREADABLE);
  }
}

// Keep member offsets relative to their own input. Only metadata is merged.
export async function readArchives(blobs, onProgress) {
  requireZip(Array.isArray(blobs) && blobs.length, EMPTY);
  const remaining = {count: U16 - 1, bytes: MAX_TABLE};
  const items = [], members = new Map(), sources = [];
  let skipped = 0;
  for (const [archiveIndex, blob] of blobs.entries()) {
    try {
      const notify = typeof onProgress === 'function'
        ? (stage, done, total) => onProgress(stage, done, total, archiveIndex) : undefined;
      const part = await parse(blob, 'read', notify, remaining);
      sources.push({blob, sourceSize:part.sourceSize, sourceTime:part.sourceTime});
      skipped += part.skipped;
      for (const item of part.items) {
        const member = part.members.get(item.index);
        item.archiveIndex = archiveIndex;
        item.index = items.length;
        if (member) members.set(item.index, member);
        items.push(item);
      }
    } catch (error) {
      throw new ZipError('第 ' + (archiveIndex + 1) + ' 个 ZIP：' +
        (error instanceof ZipError ? error.message : UNREADABLE));
    }
  }
  return {items, members, skipped, sources};
}

function makeHeaders(entry, member, offset) {
  const path = encoder.encode(entry.path);
  const stamp = toDOS(entry.modified);
  const {versionDay} = entry;
  const extraLength = stamp.extra.length + (versionDay === undefined ? 0 : VERSION_BYTES);
  const suffix = path.length + extraLength;
  const local = new Uint8Array(30 + suffix);
  const header = new DataView(local.buffer);
  put32(header, 0, 0x04034b50);
  put16(header, 4, 20);
  put16(header, 6, 0x0800); // UTF-8, known sizes, no descriptor.
  put16(header, 8, member?.method ?? 0);
  put16(header, 10, stamp.time);
  put16(header, 12, stamp.day);
  put32(header, 14, member?.item.crc ?? 0);
  put32(header, 18, member?.item.compressedSize ?? 0);
  put32(header, 22, member?.item.size ?? 0);
  put16(header, 26, path.length);
  put16(header, 28, extraLength);
  local.set(path, 30);
  local.set(stamp.extra, 30 + path.length);
  if (versionDay !== undefined) {
    requireZip(member && (versionDay === null || validTime(versionDay)), VERIFY);
    const days = versionDay === null ? U16 : (versionDay - VERSION_EPOCH) / DAY;
    requireZip(Number.isInteger(days) && (versionDay === null || days < U16), VERIFY);
    const p = local.length - VERSION_BYTES;
    put16(header, p, VERSION_TAG);
    put16(header, p + 2, VERSION_BYTES - 4);
    put32(header, p + 4, VERSION_MAGIC);
    put16(header, p + 8, days);
  }
  const central = new Uint8Array(46 + suffix);
  const record = new DataView(central.buffer);
  put32(record, 0, 0x02014b50);
  put16(record, 4, 0x0314);
  central.set(local.subarray(4, 30), 6);
  put32(record, 38, member ? 0x81a40000 : 0x41ed0010);
  put32(record, 42, offset);
  central.set(local.subarray(30), 46);
  return { local, central };
}

function ensureCurrent(archive) {
  for (const [i, source] of (archive.sources ?? [archive]).entries()) {
    requireZip(source.blob.size === source.sourceSize &&
      source.blob.lastModified === source.sourceTime,
      archive.sources ? '第 ' + (i + 1) + ' 个 ZIP：' + CHANGED : CHANGED);
  }
}

function build(archive, entries, onProgress) {
  ensureCurrent(archive);
  requireZip(Array.isArray(entries) && entries.length < U16, LIMIT);
  const report = progress('build', entries.length, onProgress);
  const parts = [], directory = [];
  const selected = new Set(), names = new Set(), parents = new Set(), files = new Set();
  let position = 0, directorySize = 0;
  for (const entry of entries) {
    const folder = entry.sourceIndex === null;
    requireZip(safePath(entry.path, folder));
    const key = (folder ? entry.path.slice(0, -1) : entry.path).normalize('NFC').toLowerCase();
    requireZip(!names.has(key), COLLISION);
    names.add(key);
    if (!folder) files.add(key);
    for (let i = key.lastIndexOf('/'); i > 0; i = key.lastIndexOf('/', i - 1)) {
      const parent = key.slice(0, i);
      if (parents.has(parent)) break;
      parents.add(parent);
    }
    const member = folder ? null : archive.members.get(entry.sourceIndex);
    if (!folder) {
      requireZip(member && !selected.has(entry.sourceIndex));
      selected.add(entry.sourceIndex);
    }
    const { local, central } = makeHeaders(entry, member, position);
    directorySize += central.length;
    position += local.length + (member?.item.compressedSize ?? 0);
    requireZip(directorySize <= MAX_TABLE && position + directorySize + 22 < U32, LIMIT);
    parts.push(local);
    if (member && member.item.compressedSize) {
      // Keep this as a Blob reference. Do not decode, inflate, hash, or
      // convert the contents to an ArrayBuffer, including for stored entries.
      const source = archive.sources ? archive.sources[member.item.archiveIndex] : archive;
      const packed = source.blob.slice(member.start, member.start + member.item.compressedSize);
      requireZip(packed.size === member.item.compressedSize, CHANGED);
      parts.push(packed);
    }
    directory.push(central);
    if (directory.length % 16 === 0 && directory.length < entries.length) report?.(directory.length);
  }
  requireZip(selected.size > 0, EMPTY);
  for (const file of files) requireZip(!parents.has(file), COLLISION);
  const trailer = new Uint8Array(22);
  const end = new DataView(trailer.buffer);
  put32(end, 0, 0x06054b50);
  put16(end, 8, entries.length);
  put16(end, 10, entries.length);
  put32(end, 12, directorySize);
  put32(end, 16, position);
  for (const record of directory) parts.push(record);
  parts.push(trailer);
  const blob = new Blob(parts, { type: 'application/zip' });
  requireZip(blob.size === position + directorySize + trailer.length, VERIFY);
  report?.(entries.length);
  return blob;
}

export async function writeArchive(archive, entries, onProgress) {
  try {
    const blob = build(archive, entries, onProgress);
    const check = await parse(blob, 'verify', onProgress);
    requireZip(!check.skipped && check.items.length === entries.length, VERIFY);
    for (const [i, actual] of check.items.entries()) {
      const entry = entries[i];
      const original = entry.sourceIndex === null ? null : archive.members.get(entry.sourceIndex);
      const ms = entry.modified === null ? null : Math.floor(entry.modified / 1000) * 1000;
      requireZip(actual.path === entry.path && actual.isDirectory === !original &&
        actual.size === (original?.item.size ?? 0) && actual.crc === (original?.item.crc ?? 0) &&
        actual.compressedSize === (original?.item.compressedSize ?? 0) && actual.modified === ms &&
        actual.versionDay === entry.versionDay &&
        check.members.get(actual.index)?.method === original?.method, VERIFY);
    }
    ensureCurrent(archive);
    return blob;
  } catch (error) {
    if (error instanceof ZipError) throw error;
    throw new ZipError('无法生成新 ZIP，请确认原文件可用且本机空间充足。');
  }
}
