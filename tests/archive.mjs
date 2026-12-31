import assert from 'node:assert/strict';
import { readArchive, writeArchive, ZipError } from '../web/zip.js';
import { plan } from '../web/rules.js';

// Each input below is an empty file with a made-up name.
const paths = ['2024-02-01/《山行》.txt', '2024-05-01/《山行》.txt', '手册/《云海》.txt'];
const members = new Map();
const entries = paths.map((path, sourceIndex) => {
  members.set(sourceIndex, {method: 0, item: {size: 0, compressedSize: 0, crc: 0}});
  return {path, sourceIndex, modified: Date.UTC(2024, 0, 1)};
});
const zip = await writeArchive({blob: new Blob(), sourceSize: 0, members}, entries);
const source = await readArchive(zip);
assert.equal(source.items.length, 3);
for (const mode of [false, true]) {
  const result = plan(source.items, mode, ['山行']);
  assert.equal(result.counts.retained_files, 2);
  const out = await readArchive(await writeArchive(source, result.entries));
  assert.equal(out.items[0].path, 'myFolder/');
  assert.ok(out.items.every(item => item.path.startsWith('myFolder/')));
  const files = out.items.filter(f => !f.isDirectory).map(f => f.path);
  assert.deepEqual(files, mode
    ? ['myFolder/选集/《山行》.txt', 'myFolder/其它/《云海》.txt']
    : ['myFolder/2024-05-01/《山行》.txt', 'myFolder/手册/《云海》.txt']);
}
await assert.rejects(readArchive(new Blob(['invalid'])), ZipError);
console.log('通过。已验证 ZIP 读写、保留版本、目录与异常输入。');
