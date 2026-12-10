// Mọi lỗi của provider đều quy về ProviderError (DESIGN 9.4.1). Pipeline chỉ nhìn `code`:
//   TIMEOUT, RATE_LIMITED (429), UNAVAILABLE (5xx, mạng), INVALID_OUTPUT  → sang dự phòng, retry được
//   AUTH (sai key)                                                        → sang dự phòng + log ERROR
//   CIRCUIT_OPEN (breaker đang mở)                                        → sang dự phòng ngay
//   INVALID_INPUT (ảnh hỏng, quá cỡ)                                      → KHÔNG fallback: lỗi do dữ liệu
const CODES = ['TIMEOUT', 'RATE_LIMITED', 'UNAVAILABLE', 'AUTH', 'INVALID_INPUT', 'INVALID_OUTPUT', 'CIRCUIT_OPEN'];

class ProviderError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {{ retryable?: boolean, httpStatus?: number|null, provider?: string|null, retryAfterMs?: number|null }} [opts]
   */
  constructor(code, message, { retryable, httpStatus = null, provider = null, retryAfterMs = null } = {}) {
    super(message);
    this.name = 'ProviderError';
    this.code = CODES.includes(code) ? code : 'UNAVAILABLE';
    this.retryable = retryable ?? !['INVALID_INPUT', 'AUTH'].includes(this.code);
    this.httpStatus = httpStatus;
    this.provider = provider;
    this.retryAfterMs = retryAfterMs;
  }

  toJSON() {
    return { code: this.code, message: this.message, httpStatus: this.httpStatus, retryable: this.retryable, provider: this.provider };
  }
}

/** Cả chính lẫn dự phòng đều lỗi. Mang theo các ModerationResult lỗi để ghi lại [I4]. */
class AllProvidersFailedError extends Error {
  constructor(errorResults) {
    super(`Mọi provider đều lỗi: ${errorResults.map((r) => `${r.provider}:${r.error?.code}`).join(', ')}`);
    this.name = 'AllProvidersFailedError';
    this.errorResults = errorResults;
  }
}

/** File không hợp lệ: thử lại cũng ra kết quả y hệt → status 'error', retryable: false (Q12). */
class InvalidMediaError extends Error {
  constructor(code, userMessage, { results = [] } = {}) {
    super(userMessage);
    this.name = 'InvalidMediaError';
    this.code = code;
    this.results = results;
  }
}

module.exports = { ProviderError, AllProvidersFailedError, InvalidMediaError, CODES };
