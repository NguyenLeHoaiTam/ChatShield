// MockProvider (DESIGN 9.6): chạy toàn hệ thống khi chưa có API key, viết test và load test.
// Đóng được cả vai CHÍNH lẫn DỰ PHÒNG nên demo được đủ chuỗi chính → dự phòng → tầng 3.
//
// Text:
//   [[block:<danh mục>]]  điểm 0.95       [[review:<danh mục>]]  điểm 0.6      [[allow]]  0.01
//   [[review]]            = [[review:violence]]
//   [[score:<danh mục>:<điểm>]]           điểm tuỳ ý (test ngưỡng watchlist)
//   [[error:timeout|429|500|auth|invalid]]  CHỈ provider chính lỗi (test fallback)
//   [[error:all]] hoặc [[error:all:<mã>]]   CẢ HAI lỗi (test fail-closed)
// Ảnh / khung hình (đọc từ media.originalName):
//   block-<danh mục>, review-<danh mục>, score-<danh mục>-<điểm>, error-<mã>, error-all
//   thêm @<giây> → chỉ khung hình ở giây đó (vd "clip-block-violence@12.mp4")
// Env: MOCK_LATENCY_MS ± MOCK_JITTER_MS, MOCK_FAIL_RATE (lỗi ngẫu nhiên), MOCK_PRIMARY_DOWN=1.
// Điều khiển lúc đang chạy (load test S5 / S6 / S9, DESIGN 18.2): key Redis `mock:control` chứa JSON
// { primaryDown?, fallbackDown?, failRate? } ghi đè env; worker đọc lại mỗi giây (startMockControl).
// Xoá key thì quay về theo env. Chỉ Mock đọc key này, provider thật không bị ảnh hưởng.
const env = require('../../config/env');
const { ProviderError } = require('./errors');

const SCORES = { block: 0.95, review: 0.6, allow: 0.01 };

const CONTROL_KEY = 'mock:control';
let overrides = {};

/** @param {{ primaryDown?: boolean, fallbackDown?: boolean, failRate?: number } | null} o */
const setMockOverrides = (o) => {
  const next = {};
  if (typeof o?.primaryDown === 'boolean') next.primaryDown = o.primaryDown;
  if (typeof o?.fallbackDown === 'boolean') next.fallbackDown = o.fallbackDown;
  if (Number.isFinite(o?.failRate) && o.failRate >= 0 && o.failRate <= 1) next.failRate = o.failRate;
  overrides = next;
};

const getMockOverrides = () => ({ ...overrides });

/**
 * Đọc `mock:control` mỗi everyMs. JSON hỏng = bỏ qua (giữ giá trị cũ), không làm chết worker.
 * @returns {() => void} hàm dừng
 */
const startMockControl = (redis, everyMs = 1000) => {
  const poll = async () => {
    const raw = await redis.get(CONTROL_KEY);
    if (raw === null) return setMockOverrides(null);
    try {
      return setMockOverrides(JSON.parse(raw));
    } catch {
      return undefined;
    }
  };
  const timer = setInterval(() => poll().catch(() => {}), everyMs);
  timer.unref();
  poll().catch(() => {});
  return () => {
    clearInterval(timer);
    setMockOverrides(null);
  };
};

const errorFor = (code, provider) => {
  switch (code) {
    case 'timeout':
      return new ProviderError('TIMEOUT', 'mock: timeout', { provider });
    case '429':
      return new ProviderError('RATE_LIMITED', 'mock: 429 Too Many Requests', { provider, httpStatus: 429, retryAfterMs: 1000 });
    case 'auth':
      return new ProviderError('AUTH', 'mock: 401 sai API key', { provider, httpStatus: 401 });
    case 'invalid':
      return new ProviderError('INVALID_INPUT', 'mock: 400 dữ liệu không hợp lệ', { provider, httpStatus: 400 });
    default:
      return new ProviderError('UNAVAILABLE', 'mock: 500 Internal Server Error', { provider, httpStatus: 500 });
  }
};

const label = (category, score) => ({
  category,
  rawLabel: `mock:${category}`,
  parentLabel: null,
  confidence: score,
  rawScore: score,
  scale: '0-1',
  evidence: null,
});

const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (ms <= 0) return resolve();
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new ProviderError('TIMEOUT', 'mock: đã huỷ', { provider: 'mock' }));
      },
      { once: true }
    );
    return undefined;
  });

/** Marker trong text: [[...]] */
const parseText = (text) => {
  const labels = [];
  let error = null;
  for (const m of String(text ?? '').matchAll(/\[\[([a-z0-9_:.]+)\]\]/g)) {
    const [kind, a, b] = m[1].split(':');
    if (kind === 'block' || kind === 'review') labels.push(label(a || 'violence', SCORES[kind]));
    else if (kind === 'allow') labels.push(label(a || 'violence', SCORES.allow));
    else if (kind === 'score' && a && b) labels.push(label(a, Number(b)));
    else if (kind === 'error') error = a === 'all' ? { scope: 'all', code: b ?? '500' } : { scope: 'primary', code: a ?? '500' };
  }
  return { labels, error };
};

/** Marker trong tên file; @giây chỉ áp cho khung hình ở giây đó. */
const parseName = (name, tMs) => {
  const labels = [];
  let error = null;
  const applies = (sec) => sec === undefined || tMs === undefined || Math.floor(tMs / 1000) === Number(sec);
  for (const m of String(name ?? '').toLowerCase().matchAll(/(block|review)-([a-z_]+)(?:@(\d+))?/g)) {
    if (applies(m[3])) labels.push(label(m[2], SCORES[m[1]]));
  }
  for (const m of String(name ?? '').toLowerCase().matchAll(/score-([a-z_]+)-(\d+(?:\.\d+)?)(?:@(\d+))?/g)) {
    if (applies(m[3])) labels.push(label(m[1], Number(m[2])));
  }
  const e = /error-(all|timeout|429|500|auth|invalid)(?:@(\d+))?/.exec(String(name ?? '').toLowerCase());
  if (e && applies(e[2])) error = e[1] === 'all' ? { scope: 'all', code: '500' } : { scope: 'primary', code: e[1] };
  return { labels, error };
};

/**
 * @param {{ role: 'primary'|'fallback' }} opts
 */
const createMockProvider = ({ role }) => {
  const name = 'mock';

  const run = async (parsed, signal) => {
    const started = Date.now();
    const jitter = env.MOCK_JITTER_MS ? Math.round((Math.random() * 2 - 1) * env.MOCK_JITTER_MS) : 0;
    await sleep(Math.max(0, env.MOCK_LATENCY_MS + jitter), signal);

    const primaryDown = overrides.primaryDown ?? env.MOCK_PRIMARY_DOWN;
    const failRate = overrides.failRate ?? env.MOCK_FAIL_RATE;
    if (role === 'primary' && primaryDown) throw new ProviderError('UNAVAILABLE', 'mock: provider chính đang sập (MOCK_PRIMARY_DOWN)', { provider: name, httpStatus: 503 });
    if (role === 'fallback' && overrides.fallbackDown) throw new ProviderError('UNAVAILABLE', 'mock: provider dự phòng đang sập (mock:control)', { provider: name, httpStatus: 503 });
    if (failRate > 0 && Math.random() < failRate) throw new ProviderError('UNAVAILABLE', 'mock: lỗi ngẫu nhiên (MOCK_FAIL_RATE)', { provider: name, httpStatus: 503 });
    if (parsed.error && (parsed.error.scope === 'all' || role === 'primary')) throw errorFor(parsed.error.code, name);

    return { provider: name, modelVersion: `mock-1@${role}`, labels: parsed.labels, units: 1, latencyMs: Date.now() - started, raw: { role } };
  };

  return {
    name,
    role,
    moderateText: (text, { signal } = {}) => run(parseText(text), signal),
    // Mock không nhìn ảnh, chỉ đọc marker trong tên file (hints.name) và mốc thời gian của khung (hints.tMs)
    moderateImage: (buffer, { signal, hints = {} } = {}) => run(parseName(hints.name, hints.tMs), signal),
  };
};

module.exports = { createMockProvider, parseText, parseName, setMockOverrides, getMockOverrides, startMockControl, CONTROL_KEY };
