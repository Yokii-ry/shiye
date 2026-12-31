import assert from 'node:assert/strict';
import {plan, RuleError} from '../web/rules.js';

const start = Date.UTC(2024, 0, 1);
function rows(...paths) {
  return paths.map((path, index) => Object.freeze({
    path, index, modified: start, size: 5, crc: index + 1, isDirectory: path.endsWith('/')
  }));
}
const paths = result => result.entries.filter(e => e.sourceIndex !== null).map(e => e.path);

const input = rows('选集/初夏.txt', '沿海/五月/《潮汐》.epub', '山间/ＰＩＮＥ.txt', '薄雾.jpg');
const defaults = plan(input, true);
assert.equal(defaults.counts.collection_files, 1);
assert.equal(defaults.counts.other_files, 3);
assert.equal(defaults.entries[0].path, 'myFolder/');
const custom = plan(input, true, ['海', 'Pine', 'pine', ' ']);
assert.deepEqual(paths(custom), [
  'myFolder/选集/初夏.txt', 'myFolder/选集/《潮汐》.epub',
  'myFolder/选集/ＰＩＮＥ.txt', 'myFolder/其它/薄雾.jpg'
]);
assert.deepEqual(plan(input, true, []), defaults);
assert.deepEqual(paths(plan(input, false, ['海'])), input.map(item => 'myFolder/' + item.path));

const editions = rows('2024-03-17/【山水】清晨.txt', '2025-02-18/清晨.txt');
const result = plan(editions, true, ['山水']);
assert.equal(result.counts.duplicate_files_excluded, 1);
assert.deepEqual(paths(result), ['myFolder/选集/清晨.txt']);
assert.deepEqual(paths(plan(editions, false, ['山水'])), ['myFolder/2025-02-18/清晨.txt']);
assert.equal(plan(editions, true, ['山']).counts.retained_files, 2);
assert.equal(plan(editions, true).counts.retained_files, 2);

const authors = rows('海边/《晨光》作者：松.txt', '山川/《晨光》作者：柏.txt');
assert.deepEqual(paths(plan(authors, true, ['海边'])), [
  'myFolder/选集/《晨光》作者：松.txt', 'myFolder/其它/《晨光》作者：柏.txt'
]);
const tied = rows('海边/日出.txt', '远山/日出.txt');
assert.deepEqual(paths(plan(tied, true, ['海边'])), ['myFolder/选集/日出.txt', 'myFolder/其它/日出.txt']);
const literal = rows('.*朝霞.txt', '星空.txt', '山间/露水.txt');
assert.equal(plan(literal, true, ['.*']).counts.collection_files, 1);
assert.equal(plan(literal, true, ['txt']).counts.collection_files, 0);
assert.equal(plan(literal, true, ['[']).counts.collection_files, 0);

const prior = rows('myFolder/选集/浮云.txt', 'myFolder/其它/晨雾.txt');
assert.deepEqual(paths(plan(prior, true)), prior.map(r => r.path));
assert.deepEqual(paths(plan(prior, false)), prior.map(r => r.path));
for (const bad of [['雨'.repeat(33)], Array(21).fill('雪'), [null], '云']) {
  assert.throws(() => plan(input, true, bad), RuleError);
}
assert.equal(plan(input, true, ['🌿'.repeat(32)]).counts.retained_files, input.length);
console.log('通过。已验证目录、临时关键词、日期去重、同名书与原目录保留。');
