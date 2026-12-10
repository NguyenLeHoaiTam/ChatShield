// Registry: chọn provider chính / dự phòng theo env (DESIGN 9.4). Pipeline không biết bên dưới là
// OpenAI, Qwen3Guard, Rekognition hay Mock.
const env = require('../../config/env');
const { createMockProvider } = require('./mock');
const { createOpenAIProvider } = require('./openai');
const { createQwen3GuardProvider } = require('./qwen3guard');
const { createRekognitionProvider, minConfidenceFrom } = require('./rekognition');
const { createSightengineProvider } = require('./sightengine');
const { guardProvider } = require('./breaker');
const { getModerationConfig } = require('../config');
const logger = require('../../utils/logger');

/** Adapter chưa bọc breaker. Thiếu key → ném lỗi rõ ràng, worker dừng lúc khởi động (DESIGN 20). */
const createAdapter = (name, role, cfg) => {
  switch (name) {
    case 'mock':
      return createMockProvider({ role });
    case 'openai':
      return createOpenAIProvider({ apiKey: env.OPENAI_API_KEY, model: env.OPENAI_MODERATION_MODEL, baseUrl: env.OPENAI_BASE_URL });
    case 'qwen3guard':
      return createQwen3GuardProvider({ url: env.GUARD_URL, model: env.GUARD_MODEL, maxChars: env.GUARD_MAX_CHARS });
    case 'rekognition':
      return createRekognitionProvider({
        region: env.REKOGNITION_REGION,
        accessKeyId: env.REKOGNITION_ACCESS_KEY_ID,
        secretAccessKey: env.REKOGNITION_SECRET_ACCESS_KEY,
        minConfidence: minConfidenceFrom(cfg),
      });
    case 'sightengine':
      return createSightengineProvider({ apiUser: env.SIGHTENGINE_API_USER, apiSecret: env.SIGHTENGINE_API_SECRET });
    default:
      throw new Error(`Provider "${name}" không có adapter`);
  }
};

const build = (name, role, kind, cfg) => {
  if (name === 'none') return null;
  // Qwen3Guard chạy CPU nên được timeout dài hơn (9.4.2)
  const timeoutMs = name === 'qwen3guard' ? env.GUARD_TIMEOUT_MS : env.PROVIDER_TIMEOUT_MS;
  return guardProvider(createAdapter(name, role, cfg), { role, kind, timeoutMs });
};

/**
 * @param {{ kinds?: ('text'|'image')[], cfg?: object }} [opts]  chỉ dựng provider mà process này cần
 * @returns {{ text?: { primary, fallback }, image?: { primary, fallback } }}
 */
const createProviders = ({ kinds = ['text', 'image'], cfg = getModerationConfig() } = {}) => {
  const providers = {};
  if (kinds.includes('text')) {
    providers.text = { primary: build(env.MOD_TEXT_PRIMARY, 'primary', 'text', cfg), fallback: build(env.MOD_TEXT_FALLBACK, 'fallback', 'text', cfg) };
  }
  if (kinds.includes('image')) {
    providers.image = { primary: build(env.MOD_IMAGE_PRIMARY, 'primary', 'image', cfg), fallback: build(env.MOD_IMAGE_FALLBACK, 'fallback', 'image', cfg) };
  }
  for (const [kind, pair] of Object.entries(providers)) {
    for (const p of [pair.primary, pair.fallback].filter(Boolean)) {
      p.breaker.on('open', () => logger.warn({ kind, role: p.role, provider: p.name }, 'Circuit breaker MỞ: chuyển sang dự phòng'));
      p.breaker.on('close', () => logger.info({ kind, role: p.role, provider: p.name }, 'Circuit breaker đóng lại'));
    }
  }
  return providers;
};

/**
 * Ghi trạng thái breaker lên Redis mỗi 10 giây cho trang admin (9.4.2) và job recheck (GĐ3).
 * Key: breaker:<kind>:<role>:<provider>:<workerId>, TTL 30 giây (worker chết thì tự biến mất).
 */
const startBreakerReporter = (redis, providers, workerId, everyMs = 10000) => {
  const report = async () => {
    const pipeline = redis.pipeline();
    for (const [kind, pair] of Object.entries(providers)) {
      for (const p of [pair.primary, pair.fallback].filter(Boolean)) {
        const s = p.breaker.stats;
        pipeline.set(
          `breaker:${kind}:${p.role}:${p.name}:${workerId}`,
          JSON.stringify({ state: p.state(), failures: s.failures, successes: s.successes, at: new Date().toISOString() }),
          'EX',
          30
        );
      }
    }
    await pipeline.exec();
  };
  const timer = setInterval(() => report().catch(() => {}), everyMs);
  timer.unref();
  report().catch(() => {});
  return () => clearInterval(timer);
};

module.exports = { createProviders, createAdapter, startBreakerReporter };
