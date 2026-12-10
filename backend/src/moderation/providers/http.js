// Gọi HTTP cho adapter (OpenAI, Qwen3Guard, Sightengine) và quy mọi lỗi về ProviderError (DESIGN 9.4.1).
const { ProviderError } = require('./errors');

/** Retry-After: số giây hoặc ngày giờ HTTP → ms */
const parseRetryAfter = (value) => {
  if (!value) return null;
  const sec = Number(value);
  if (Number.isFinite(sec)) return Math.max(0, Math.round(sec * 1000));
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : null;
};

/**
 * HTTP status → ProviderError.
 * badRequest: mã dùng cho 400 / 413 / 415 / 422. Ảnh: 'INVALID_INPUT' (lỗi do dữ liệu, không fallback).
 * Text: API đã kiểm tra độ dài tin, nên 400 nghĩa là request của mình sai → coi như provider lỗi ('UNAVAILABLE').
 */
const errorFromStatus = (status, { provider, message, retryAfter, badRequest = 'UNAVAILABLE' }) => {
  const text = `${provider}: HTTP ${status}${message ? ` ${message}` : ''}`;
  if (status === 429) return new ProviderError('RATE_LIMITED', text, { provider, httpStatus: status, retryAfterMs: parseRetryAfter(retryAfter) ?? 1000 });
  if (status === 401 || status === 403) return new ProviderError('AUTH', text, { provider, httpStatus: status });
  if ([400, 413, 415, 422].includes(status)) return new ProviderError(badRequest, text, { provider, httpStatus: status, retryable: false });
  return new ProviderError('UNAVAILABLE', text, { provider, httpStatus: status });
};

/** Lỗi mạng / huỷ (timeout) → ProviderError */
const errorFromException = (error, provider) => {
  if (error instanceof ProviderError) return error;
  if (error?.name === 'AbortError' || error?.name === 'TimeoutError') return new ProviderError('TIMEOUT', `${provider}: đã huỷ do quá thời gian`, { provider });
  return new ProviderError('UNAVAILABLE', `${provider}: ${error?.cause?.code ?? error?.message ?? String(error)}`, { provider });
};

/**
 * @param {Function} fetchImpl
 * @param {string} url
 * @param {RequestInit} init
 * @param {{ provider: string, badRequest?: string }} o
 * @returns {Promise<{ status: number, json: any }>}  json đã parse; HTTP lỗi thì ném ProviderError
 */
const requestJson = async (fetchImpl, url, init, { provider, badRequest }) => {
  let res;
  let body;
  try {
    res = await fetchImpl(url, init);
    body = await res.text();
  } catch (error) {
    throw errorFromException(error, provider);
  }
  let json = null;
  try {
    json = body ? JSON.parse(body) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    const message = json?.error?.message ?? (typeof json?.error === 'string' ? json.error : null);
    throw errorFromStatus(res.status, { provider, message, retryAfter: res.headers?.get?.('retry-after'), badRequest });
  }
  if (json === null) throw new ProviderError('INVALID_OUTPUT', `${provider}: response không phải JSON`, { provider, httpStatus: res.status });
  return { status: res.status, json };
};

/** Nhãn đã map về danh mục chung (DESIGN 10.1) */
const makeLabel = ({ category, rawLabel, parentLabel = null, rawScore, scale, confidence, evidence = null }) => ({
  category,
  rawLabel,
  parentLabel,
  confidence: confidence ?? rawScore,
  rawScore,
  scale,
  evidence,
});

module.exports = { requestJson, errorFromStatus, errorFromException, parseRetryAfter, makeLabel };
