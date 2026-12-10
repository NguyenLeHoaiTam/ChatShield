// Bọc provider bằng timeout + circuit breaker (opossum) (DESIGN 9.4.2).
//
// Timeout tự làm theo từng lần gọi (AbortController riêng) thay cho `timeout` của opossum, để huỷ được
// request đang treo. Breaker nằm trong RAM của từng process worker: N worker tự phát hiện sự cố độc lập,
// không cần đồng bộ qua Redis. Đây là state duy nhất trong RAM, chỉ ảnh hưởng hiệu năng, không ảnh hưởng
// tính đúng.
const CircuitBreaker = require('opossum');
const env = require('../../config/env');
const { ProviderError } = require('./errors');

/**
 * @param {object} provider        { name, moderateText?, moderateImage? }
 * @param {object} opts
 * @param {'primary'|'fallback'} opts.role
 * @param {'text'|'image'} opts.kind
 * @param {number} [opts.timeoutMs]
 */
const guardProvider = (provider, { role, kind, timeoutMs = env.PROVIDER_TIMEOUT_MS, volumeThreshold = env.BREAKER_VOLUME_THRESHOLD, resetTimeout = env.BREAKER_RESET_MS } = {}) => {
  const exec = async (method, input, opts = {}) => {
    const ac = new AbortController();
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        ac.abort();
        reject(new ProviderError('TIMEOUT', `timeout after ${timeoutMs}ms`, { provider: provider.name }));
      }, timeoutMs);
    });
    try {
      return await Promise.race([provider[method](input, { ...opts, signal: ac.signal }), timeout]);
    } finally {
      clearTimeout(timer);
    }
  };

  const breaker = new CircuitBreaker(exec, {
    name: `${kind}:${role}:${provider.name}`,
    timeout: false,
    errorThresholdPercentage: 50,
    volumeThreshold,
    resetTimeout,
    // Lỗi do DỮ LIỆU (ảnh hỏng) không có nghĩa provider hỏng: không tính vào tỉ lệ lỗi
    errorFilter: (error) => error?.code === 'INVALID_INPUT',
  });

  const call = async (method, input, opts) => {
    try {
      return await breaker.fire(method, input, opts);
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      if (error?.code === 'EOPENBREAKER') {
        throw new ProviderError('CIRCUIT_OPEN', 'circuit breaker đang mở', { provider: provider.name });
      }
      throw new ProviderError('UNAVAILABLE', error?.message ?? String(error), { provider: provider.name });
    }
  };

  const state = () => (breaker.opened ? 'open' : breaker.halfOpen ? 'half_open' : 'closed');

  return { name: provider.name, role, kind, call, breaker, state };
};

module.exports = { guardProvider };
