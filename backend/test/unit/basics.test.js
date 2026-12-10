require('../helpers/env');
const { test } = require('node:test');
const assert = require('node:assert/strict');

const { toPreview, escapeRegex } = require('../../src/utils/text');
const { parseCursorDate } = require('../../src/utils/cursor');
const { normalizeObjectId } = require('../../src/utils/objectId');
const { getCorsOrigin } = require('../../src/config/cors');
const { makePairKey } = require('../../src/models/Conversation');
const { moderationJobId } = require('../../src/services/queueService');
const { createResult, mostSevere } = require('../../src/moderation/result');

test('toPreview cắt theo code point, không cắt đôi emoji', () => {
  assert.equal(toPreview('abc', 5), 'abc');
  assert.equal(toPreview('😀😀😀', 2), '😀😀…');
  assert.equal(toPreview(null, 5), '');
});

test('escapeRegex vô hiệu hoá ký tự đặc biệt', () => {
  assert.ok(new RegExp(`^${escapeRegex('a.b*')}$`).test('a.b*'));
  assert.ok(!new RegExp(`^${escapeRegex('a.b')}$`).test('axb'));
});

test('parseCursorDate nhận ISO và ms, từ chối rác', () => {
  assert.equal(parseCursorDate('2026-01-01T00:00:00.000Z').toISOString(), '2026-01-01T00:00:00.000Z');
  assert.equal(parseCursorDate('1767225600000').getTime(), 1767225600000);
  assert.equal(parseCursorDate('không phải ngày'), null);
  assert.equal(parseCursorDate(undefined), null);
});

test('normalizeObjectId chuẩn hoá chữ hoa, từ chối chuỗi 12 ký tự', () => {
  assert.equal(normalizeObjectId('6AD0C1D2E3F4A5B6C7D8E9F0'), '6ad0c1d2e3f4a5b6c7d8e9f0');
  assert.equal(normalizeObjectId('abcdefghijkl'), null);
  assert.equal(normalizeObjectId(123), null);
});

test('getCorsOrigin: trống / * → "*", danh sách → mảng đã trim', () => {
  assert.equal(getCorsOrigin(''), '*');
  assert.equal(getCorsOrigin('*'), '*');
  assert.deepEqual(getCorsOrigin(' http://a , http://b ,'), ['http://a', 'http://b']);
});

test('pairKey không phụ thuộc thứ tự', () => {
  assert.equal(makePairKey('b', 'a'), makePairKey('a', 'b'));
});

test('jobId kiểm duyệt không chứa ":" (BullMQ cấm) và xác định trước', () => {
  const id = moderationJobId('text', '6ad0c1d2e3f4a5b6c7d8e9f0', 2);
  assert.equal(id, 'text-6ad0c1d2e3f4a5b6c7d8e9f0-2');
  assert.ok(!id.includes(':'));
});

test('createResult điền mặc định và từ chối giá trị lạ', () => {
  const r = createResult({ kind: 'text', decision: 'allow', tier: 1, provider: 'keyword' });
  assert.equal(r.isFallback, false);
  assert.deepEqual(r.labels, []);
  assert.ok(r.resultId);
  assert.throws(() => createResult({ kind: 'audio', decision: 'allow', tier: 1, provider: 'keyword' }), /kind/);
  assert.throws(() => createResult({ kind: 'text', decision: 'maybe', tier: 1, provider: 'keyword' }), /decision/);
});

test('mostSevere: block > review > allow', () => {
  assert.equal(mostSevere([]), 'allow');
  assert.equal(mostSevere(['allow', 'review']), 'review');
  assert.equal(mostSevere(['review', 'block', 'allow']), 'block');
});
