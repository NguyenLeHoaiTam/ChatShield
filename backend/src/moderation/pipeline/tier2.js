// Tầng 2: gọi provider chính, lỗi thì sang dự phòng (DESIGN 9.4.2).
//
//   1. breaker chính đóng → gọi chính. ok → kết quả. INVALID_INPUT → KHÔNG fallback (lỗi do dữ liệu).
//      Lỗi khác (TIMEOUT / 429 / 5xx / AUTH) hoặc breaker đang mở → ghi một result lỗi, sang bước 2.
//   2. gọi dự phòng → ok: kết quả (isFallback: true).
//   3. cả 2 lỗi → AllProvidersFailedError. Processor quyết định retry (BullMQ) hay chốt 'review' ở lần cuối.
// Mọi lần gọi được ghi vào provider_calls để làm số liệu (6.8).
const ProviderCall = require('../../models/ProviderCall');
const { createResult } = require('../result');
const { AllProvidersFailedError, InvalidMediaError } = require('../providers/errors');
const logger = require('../../utils/logger');

const logCalls = (calls) => {
  if (!calls.length) return;
  ProviderCall.insertMany(calls, { ordered: false }).catch((error) =>
    logger.warn({ err: error.message }, 'Không ghi được provider_calls')
  );
};

/**
 * @param {{ primary, fallback }} pair    provider đã bọc breaker (providers/index.js)
 * @param {'moderateText'|'moderateImage'} method
 * @param {*} input
 * @param {object} o
 * @param {object} o.base                 trường chung cho ModerationResult lỗi: { kind, attempt, contentHash, thresholdsVersion }
 * @param {object} [o.hints]              chỉ MockProvider dùng (tên file, mốc thời gian khung)
 * @param {boolean} [o.primaryOnly]       chỉ gọi provider chính (job recheck, GĐ3)
 * @param {{ messageId, frameIndex? }} [o.log]
 * @param {(ms: number) => void} [o.onRateLimited]  429 → làm chậm cả queue theo Retry-After
 * @returns {Promise<{ output, provider: string, isFallback: boolean, latencyMs: number, errorResults: object[] }>}
 */
const callWithFallback = async (pair, method, input, { base, hints, primaryOnly = false, log = {}, onRateLimited } = {}) => {
  const errorResults = [];
  const calls = [];
  const logKind = base.kind === 'frame' ? 'frame' : base.kind === 'text' ? 'text' : 'image';

  const attempt = async (p, isFallback) => {
    const started = Date.now();
    try {
      const output = await p.call(method, input, { hints });
      const latencyMs = Date.now() - started;
      calls.push({ messageId: log.messageId, kind: logKind, provider: p.name, isFallback, ok: true, latencyMs, units: output.units ?? 1, labels: output.labels.map((l) => ({ category: l.category, rawLabel: l.rawLabel, rawScore: l.rawScore })), frameIndex: log.frameIndex ?? null });
      return { output, provider: p.name, isFallback, latencyMs };
    } catch (error) {
      const latencyMs = Date.now() - started;
      const code = error.code ?? 'UNAVAILABLE';
      if (code !== 'CIRCUIT_OPEN') {
        calls.push({ messageId: log.messageId, kind: logKind, provider: p.name, isFallback, ok: false, errorCode: code, httpStatus: error.httpStatus ?? null, latencyMs, frameIndex: log.frameIndex ?? null });
      }
      const result = createResult({
        ...base,
        decision: 'review',
        reasons: [code === 'CIRCUIT_OPEN' ? (isFallback ? 'fallback_circuit_open' : 'primary_circuit_open') : `${isFallback ? 'fallback' : 'primary'}_failed:${code}`],
        tier: 2,
        provider: p.name,
        isFallback,
        latencyMs,
        error: { code, message: error.message, httpStatus: error.httpStatus ?? null, retryable: error.retryable ?? true, provider: p.name },
      });
      errorResults.push(result);
      if (code === 'INVALID_INPUT') throw new InvalidMediaError('INVALID_INPUT', 'Tệp không hợp lệ, hệ thống không kiểm tra được', { results: errorResults });
      if (code === 'RATE_LIMITED' && error.retryAfterMs) onRateLimited?.(error.retryAfterMs);
      if (code === 'AUTH') logger.error({ provider: p.name, kind: base.kind }, 'Provider báo sai API key: cần sửa cấu hình');
      return null;
    }
  };

  try {
    const primary = pair.primary ? await attempt(pair.primary, false) : null;
    if (primary) return { ...primary, errorResults };
    if (!primaryOnly && pair.fallback) {
      const fallback = await attempt(pair.fallback, true);
      if (fallback) return { ...fallback, errorResults };
    }
    throw new AllProvidersFailedError(errorResults);
  } finally {
    logCalls(calls);
  }
};

/**
 * Phần phụ của ProviderOutput đưa vào ModerationResult.context: context riêng của provider (vd ContentTypes
 * của Rekognition, loại gore của Sightengine) + nhãn lạ không map được (9.7) để đếm và cảnh báo.
 */
const outputContext = (output) => ({
  ...(output?.context ?? {}),
  ...(output?.unmapped?.length ? { unmapped: output.unmapped } : {}),
});

module.exports = { callWithFallback, outputContext };
