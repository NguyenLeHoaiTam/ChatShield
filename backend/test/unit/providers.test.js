require('../helpers/env');
const { describe, test, mock } = require('node:test');
const assert = require('node:assert/strict');
const { parseText, parseName, createMockProvider, setMockOverrides, getMockOverrides, startMockControl, CONTROL_KEY } = require('../../src/moderation/providers/mock');

const waitUntil = async (cond, timeoutMs = 1000) => {
  const end = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > end) throw new Error('waitUntil: hết giờ');
    await new Promise((r) => setTimeout(r, 2)); // eslint-disable-line no-await-in-loop
  }
};
const { guardProvider } = require('../../src/moderation/providers/breaker');
const { ProviderError, AllProvidersFailedError, InvalidMediaError } = require('../../src/moderation/providers/errors');
const tier2 = require('../../src/moderation/pipeline/tier2');
const ProviderCall = require('../../src/models/ProviderCall');

// Không có MongoDB trong unit test: chặn việc ghi provider_calls
mock.method(ProviderCall, 'insertMany', async () => []);

const base = { kind: 'text', attempt: 1, contentHash: null, thresholdsVersion: 'test' };
const fake = (name, impl) => ({ name, moderateText: impl, moderateImage: impl });

describe('MockProvider (9.6)', () => {
  test('marker trong text', () => {
    assert.deepEqual(parseText('a [[block:gore]] b').labels.map((l) => [l.category, l.rawScore]), [['gore', 0.95]]);
    assert.deepEqual(parseText('[[review]]').labels.map((l) => [l.category, l.rawScore]), [['violence', 0.6]]);
    assert.deepEqual(parseText('[[score:hate:0.42]]').labels.map((l) => [l.category, l.rawScore]), [['hate', 0.42]]);
    assert.deepEqual(parseText('[[error:429]]').error, { scope: 'primary', code: '429' });
    assert.deepEqual(parseText('[[error:all]]').error, { scope: 'all', code: '500' });
    assert.deepEqual(parseText('bình thường').labels, []);
  });

  test('marker trong tên file; @giây chỉ áp cho khung ở giây đó', () => {
    assert.deepEqual(parseName('anh-block-gore.png').labels.map((l) => l.category), ['gore']);
    assert.deepEqual(parseName('score-sexual-0.7.jpg').labels.map((l) => l.rawScore), [0.7]);
    assert.equal(parseName('clip-block-violence@12.mp4', 12400).labels.length, 1);
    assert.equal(parseName('clip-block-violence@12.mp4', 11000).labels.length, 0);
    assert.equal(parseName('x-error-all@3.mp4', 3000).error.scope, 'all');
    assert.equal(parseName('x-error-all@3.mp4', 2000).error, null);
  });

  test('[[error:<mã>]] chỉ làm provider CHÍNH lỗi; [[error:all]] làm cả hai lỗi', async () => {
    const primary = createMockProvider({ role: 'primary' });
    const fallback = createMockProvider({ role: 'fallback' });
    await assert.rejects(primary.moderateText('[[error:429]]'), (e) => e.code === 'RATE_LIMITED' && e.httpStatus === 429);
    assert.deepEqual((await fallback.moderateText('[[error:429]]')).labels, []);
    await assert.rejects(fallback.moderateText('[[error:all]]'), (e) => e.code === 'UNAVAILABLE');
  });

  test('mock:control (load test): bật / tắt sự cố lúc đang chạy, JSON hỏng thì giữ giá trị cũ', async () => {
    const primary = createMockProvider({ role: 'primary' });
    const fallback = createMockProvider({ role: 'fallback' });
    let value = JSON.stringify({ primaryDown: true });
    const redis = { get: async (key) => (key === CONTROL_KEY ? value : null) };
    const stop = startMockControl(redis, 5);
    try {
      await waitUntil(() => getMockOverrides().primaryDown === true);
      await assert.rejects(primary.moderateText('xin chào'), (e) => e.code === 'UNAVAILABLE');
      assert.deepEqual((await fallback.moderateText('xin chào')).labels, []);

      value = JSON.stringify({ primaryDown: true, fallbackDown: true });
      await waitUntil(() => getMockOverrides().fallbackDown === true);
      await assert.rejects(fallback.moderateImage(Buffer.alloc(1), { hints: { name: 'a.png' } }), (e) => e.code === 'UNAVAILABLE');

      value = '{hỏng';
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(getMockOverrides().fallbackDown, true);

      value = null; // xoá key → quay về theo env (MOCK_PRIMARY_DOWN=0 trong test)
      await waitUntil(() => Object.keys(getMockOverrides()).length === 0);
      assert.deepEqual((await primary.moderateText('xin chào')).labels, []);
    } finally {
      stop();
    }
  });

  test('setMockOverrides bỏ giá trị sai kiểu / ngoài khoảng', () => {
    setMockOverrides({ primaryDown: 'yes', failRate: 2, fallbackDown: false });
    assert.deepEqual(getMockOverrides(), { fallbackDown: false });
    setMockOverrides(null);
    assert.deepEqual(getMockOverrides(), {});
  });
});

describe('Khung hình tổng hợp cho load test (18.2)', () => {
  const { dhash, hamming } = require('../../src/moderation/media/dhash');
  const { writeSyntheticFrames, assertSyntheticFramesSafe } = require('../../src/moderation/media/synthetic');

  test('N khung JPEG khác hẳn nhau (dHash không bỏ khung nào), cùng dạng với extractFrames', async () => {
    const os = require('node:os');
    const fs = require('node:fs/promises');
    const path = require('node:path');
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sm-syn-'));
    try {
      const frames = await writeSyntheticFrames(dir, 5);
      assert.deepEqual(frames.map((f) => [f.index, f.tMs]), [[0, 0], [1, 1000], [2, 2000], [3, 3000], [4, 4000]]);
      const hashes = await Promise.all(frames.map((f) => dhash(f.file)));
      for (let i = 1; i < hashes.length; i += 1) assert.ok(hamming(hashes[i], hashes[i - 1]) > 4, `khung ${i} gần trùng khung trước`);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  test('chỉ cho bật khi provider ảnh là Mock (khung tổng hợp không phải nội dung thật)', () => {
    assert.doesNotThrow(() => assertSyntheticFramesSafe({ LOADTEST_SYNTHETIC_FRAMES: 0, MOD_IMAGE_PRIMARY: 'rekognition', MOD_IMAGE_FALLBACK: 'sightengine' }));
    assert.doesNotThrow(() => assertSyntheticFramesSafe({ LOADTEST_SYNTHETIC_FRAMES: 10, MOD_IMAGE_PRIMARY: 'mock', MOD_IMAGE_FALLBACK: 'none' }));
    assert.throws(() => assertSyntheticFramesSafe({ LOADTEST_SYNTHETIC_FRAMES: 10, MOD_IMAGE_PRIMARY: 'rekognition', MOD_IMAGE_FALLBACK: 'mock' }), /chỉ dùng được/);
    assert.throws(() => assertSyntheticFramesSafe({ LOADTEST_SYNTHETIC_FRAMES: 10, MOD_IMAGE_PRIMARY: 'mock', MOD_IMAGE_FALLBACK: 'sightengine' }), /chỉ dùng được/);
  });
});

describe('callWithFallback (9.4.2)', () => {
  test('chính ok → không gọi dự phòng', async () => {
    let fbCalls = 0;
    const pair = {
      primary: guardProvider(fake('openai', async () => ({ labels: [], modelVersion: 'p1' })), { role: 'primary', kind: 'text' }),
      fallback: guardProvider(fake('qwen3guard', async () => { fbCalls += 1; return { labels: [] }; }), { role: 'fallback', kind: 'text' }),
    };
    const r = await tier2.callWithFallback(pair, 'moderateText', 'x', { base });
    assert.equal(r.provider, 'openai');
    assert.equal(r.isFallback, false);
    assert.equal(fbCalls, 0);
  });

  test('chính lỗi 5xx / timeout → dự phòng, có ghi result lỗi của provider chính', async () => {
    const pair = {
      primary: guardProvider(fake('openai', () => new Promise(() => {})), { role: 'primary', kind: 'text', timeoutMs: 50 }),
      fallback: guardProvider(fake('qwen3guard', async () => ({ labels: [], modelVersion: 'f1' })), { role: 'fallback', kind: 'text' }),
    };
    const r = await tier2.callWithFallback(pair, 'moderateText', 'x', { base });
    assert.equal(r.provider, 'qwen3guard');
    assert.equal(r.isFallback, true);
    assert.equal(r.errorResults.length, 1);
    assert.deepEqual(r.errorResults[0].reasons, ['primary_failed:TIMEOUT']);
    assert.equal(r.errorResults[0].error.code, 'TIMEOUT');
  });

  test('INVALID_INPUT → KHÔNG fallback (lỗi do dữ liệu)', async () => {
    let fbCalls = 0;
    const pair = {
      primary: guardProvider(fake('openai', async () => { throw new ProviderError('INVALID_INPUT', 'ảnh hỏng'); }), { role: 'primary', kind: 'image' }),
      fallback: guardProvider(fake('qwen3guard', async () => { fbCalls += 1; return { labels: [] }; }), { role: 'fallback', kind: 'image' }),
    };
    await assert.rejects(tier2.callWithFallback(pair, 'moderateImage', Buffer.alloc(1), { base: { ...base, kind: 'image' } }), InvalidMediaError);
    assert.equal(fbCalls, 0);
  });

  test('cả hai lỗi → AllProvidersFailedError mang theo 2 result lỗi', async () => {
    const boom = async () => { throw new ProviderError('UNAVAILABLE', '503', { httpStatus: 503 }); };
    const pair = {
      primary: guardProvider(fake('openai', boom), { role: 'primary', kind: 'text' }),
      fallback: guardProvider(fake('qwen3guard', boom), { role: 'fallback', kind: 'text' }),
    };
    const err = await tier2.callWithFallback(pair, 'moderateText', 'x', { base }).catch((e) => e);
    assert.ok(err instanceof AllProvidersFailedError);
    assert.deepEqual(err.errorResults.map((r) => r.reasons[0]), ['primary_failed:UNAVAILABLE', 'fallback_failed:UNAVAILABLE']);
  });

  test('429 → báo để làm chậm cả queue theo Retry-After', async () => {
    const seen = [];
    const pair = {
      primary: guardProvider(fake('openai', async () => { throw new ProviderError('RATE_LIMITED', '429', { retryAfterMs: 1500 }); }), { role: 'primary', kind: 'text' }),
      fallback: guardProvider(fake('qwen3guard', async () => ({ labels: [] })), { role: 'fallback', kind: 'text' }),
    };
    await tier2.callWithFallback(pair, 'moderateText', 'x', { base, onRateLimited: (ms) => seen.push(ms) });
    assert.deepEqual(seen, [1500]);
  });

  test('breaker MỞ sau khoảng 10 lỗi → bỏ qua provider chính, sang dự phòng ngay (primary_circuit_open)', async () => {
    let primaryCalls = 0;
    const pair = {
      primary: guardProvider(fake('openai', async () => { primaryCalls += 1; throw new ProviderError('UNAVAILABLE', '503'); }), { role: 'primary', kind: 'text', volumeThreshold: 10 }),
      fallback: guardProvider(fake('qwen3guard', async () => ({ labels: [] })), { role: 'fallback', kind: 'text' }),
    };
    for (let i = 0; i < 12; i += 1) await tier2.callWithFallback(pair, 'moderateText', 'x', { base }); // eslint-disable-line no-await-in-loop
    assert.equal(pair.primary.state(), 'open');
    const before = primaryCalls;
    const r = await tier2.callWithFallback(pair, 'moderateText', 'x', { base });
    assert.equal(primaryCalls, before, 'breaker mở: không gọi provider chính nữa');
    assert.deepEqual(r.errorResults[0].reasons, ['primary_circuit_open']);
    assert.equal(r.isFallback, true);
    pair.primary.breaker.shutdown();
  });

  test('lỗi INVALID_INPUT không làm mở breaker', async () => {
    const p = guardProvider(fake('openai', async () => { throw new ProviderError('INVALID_INPUT', 'x'); }), { role: 'primary', kind: 'image', volumeThreshold: 3 });
    for (let i = 0; i < 6; i += 1) await p.call('moderateImage', 1).catch(() => {}); // eslint-disable-line no-await-in-loop
    assert.equal(p.state(), 'closed');
  });
});
