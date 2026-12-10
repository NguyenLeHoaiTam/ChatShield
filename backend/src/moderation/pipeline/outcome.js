// "Kết cục" của một lượt kiểm duyệt, chung cho text / ảnh / video. Processor đổi kết cục thành
// publishMessage() hoặc finalizeHidden().
//
//   { status: 'approved'|'blocked'|'review'|'error', tier, category, results, error?, postcheck?, media? }
const { createResult } = require('../result');
const { AllProvidersFailedError, InvalidMediaError } = require('../providers/errors');

/** decide() → kết cục */
const fromDecision = (d, results, { kind, isFallback = false } = {}) => {
  if (d.decision === 'block') return { status: 'blocked', tier: 2, category: d.category, results };
  if (d.decision === 'review') return { status: 'review', tier: 2, category: d.category, results };
  // Text do dự phòng cho qua → hậu kiểm bằng provider chính khi nó sống lại (9.4.4, Q1c)
  return { status: 'approved', tier: 2, results, postcheck: kind === 'text' && isFallback };
};

/** File không hợp lệ: 'error' KHÔNG retry được, kèm lý do cho người gửi (Q12) */
const invalidMedia = (code, message, { kind, attempt, contentHash = null, thresholdsVersion = null, results = [] } = {}) => ({
  status: 'error',
  error: { code, retryable: false, message },
  results: [
    ...results,
    createResult({ kind, decision: 'review', reasons: [`invalid_media:${code}`], tier: 1, provider: 'system', contentHash, thresholdsVersion, attempt }),
  ],
});

/**
 * Tầng 2 không ra kết quả.
 *   InvalidMediaError                 → 'error' không retry được
 *   AllProvidersFailedError, còn lượt → ném lại để BullMQ retry với backoff mũ
 *   AllProvidersFailedError, lượt cuối → 'review' (all_providers_failed): fail-closed, KHÔNG BAO GIỜ tự cho qua [I2]
 */
const fromTier2Failure = (error, results, base, isLastAttempt) => {
  if (error instanceof InvalidMediaError) {
    return invalidMedia(error.code, error.message, { ...base, results: [...results, ...error.results] });
  }
  if (error instanceof AllProvidersFailedError && isLastAttempt) {
    return {
      status: 'review',
      tier: 2,
      category: null,
      results: [
        ...results,
        ...error.errorResults,
        createResult({ ...base, decision: 'review', reasons: ['all_providers_failed'], tier: 2, provider: 'system' }),
      ],
    };
  }
  throw error;
};

module.exports = { fromDecision, invalidMedia, fromTier2Failure };
