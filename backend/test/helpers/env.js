// Require ĐẦU TIÊN trong mọi file test, trước bất kỳ module nào trong src/ (src/config/env.js đọc
// biến môi trường một lần lúc được require).
//
// Đặt tường minh mọi biến ảnh hưởng tới hành vi, để .env của máy dev (dotenv không ghi đè biến đã
// có) không lọt vào test. MONGO_URI / REDIS_URL ở đây chỉ là giá trị giữ chỗ cho unit test;
// integration test bật hạ tầng thật rồi ghi đè TRƯỚC khi require src (xem stack.js).
const defaults = {
  NODE_ENV: 'test',
  LOG_LEVEL: process.env.TEST_LOG_LEVEL || 'silent',
  LOG_PRETTY: '0',
  ALLOWED_ORIGINS: '',
  JWT_ACCESS_SECRET: 'test-only-secret-at-least-32-characters-long',
  JWT_ACCESS_TTL: '15m',
  REFRESH_TTL_DAYS: '7',
  REFRESH_COOKIE_PATH: '/auth',
  MONGO_URI: 'mongodb://127.0.0.1:1/placeholder',
  REDIS_URL: 'redis://127.0.0.1:1',
  REDIS_QUEUE_URL: '',
  S3_ENDPOINT: '',
  S3_PUBLIC_ENDPOINT: '',
  S3_REGION: 'us-east-1',
  S3_BUCKET: 'chatshield-test',
  S3_ACCESS_KEY_ID: '',
  S3_SECRET_ACCESS_KEY: '',
  S3_FORCE_PATH_STYLE: '1',
  MOD_TEXT_PRIMARY: 'mock',
  MOD_TEXT_FALLBACK: 'mock',
  MOD_IMAGE_PRIMARY: 'mock',
  MOD_IMAGE_FALLBACK: 'mock',
  OPENAI_API_KEY: '',
  OPENAI_BASE_URL: 'https://api.openai.com/v1',
  GUARD_URL: 'http://127.0.0.1:1',
  GUARD_MAX_CHARS: '2000',
  REKOGNITION_ACCESS_KEY_ID: '',
  REKOGNITION_SECRET_ACCESS_KEY: '',
  SIGHTENGINE_API_USER: '',
  SIGHTENGINE_API_SECRET: '',
  RECHECK_BATCH: '200',
  RECHECK_EVERY_MS: '3600000',
  POSTCHECK_ENABLED: '1',
  MOCK_LATENCY_MS: '0',
  MOCK_JITTER_MS: '0',
  MOCK_FAIL_RATE: '0',
  MOCK_PRIMARY_DOWN: '0',
  ALLOW_MOCK_IN_PROD: '0',
  PROVIDER_TIMEOUT_MS: '5000',
  // Breaker là state trong RAM của worker: để mặc định (10) thì các test cố tình làm provider lỗi sẽ mở
  // breaker và làm lệch các test sau trong cùng file. Test breaker riêng tự đặt ngưỡng nhỏ.
  BREAKER_VOLUME_THRESHOLD: '1000',
  BREAKER_RESET_MS: '30000',
  TEXT_CACHE_TTL_S: '3600',
  WORKER_QUEUES: 'mod-text',
  CONCURRENCY_TEXT: '10',
  CONCURRENCY_IMAGE: '5',
  CONCURRENCY_VIDEO: '2',
  CONCURRENCY_FRAME: '5',
  CONCURRENCY_DECIDE: '5',
  IMAGE_TPS: '0',
  FRAME_TPS: '0',
  FRAME_BACKLOG_MAX: '20000',
  VIDEO_BACKLOG_MAX: '2000',
  VIDEO_SCENE_DETECT: '0',
  LOADTEST_SYNTHETIC_FRAMES: '0',
  // Retry nhanh để test "cả hai provider lỗi" không phải chờ 2 s + 4 s
  JOB_BACKOFF_MS: '100',
  BULL_LOCK_MS: '30000',
  BULL_STALLED_MS: '30000',
  STUCK_AFTER_MS: '120000',
  // Job lặp của maintenance gần như không tự chạy trong test; test gọi thẳng sweep()
  SWEEP_EVERY_MS: '3600000',
  PRESENCE_HEARTBEAT_MS: '1000',
  PRESENCE_STALE_MS: '3000',
  VAPID_PUBLIC_KEY: '',
  VAPID_PRIVATE_KEY: '',
};

/** Đặt env cho test; overrides dùng cho từng file (vd MOCK_LATENCY_MS lớn để test I1). */
const setTestEnv = (overrides = {}) => {
  for (const [k, v] of Object.entries({ ...defaults, ...overrides })) process.env[k] = String(v);
};

setTestEnv();

module.exports = { setTestEnv };
