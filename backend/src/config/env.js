// Đọc và kiểm tra biến môi trường MỘT LẦN, thiếu biến bắt buộc thì dừng ngay (fail fast).
// Mọi module khác đọc cấu hình từ đây, không đọc process.env trực tiếp.
const path = require('node:path');

// .env nằm ở gốc repo (cạnh docker-compose.yml), dùng chung cho compose và cho npm run dev.
// Biến đã có trong process.env (do compose / test đặt) được ưu tiên, dotenv không ghi đè.
require('dotenv').config({ path: path.resolve(__dirname, '../../../.env'), quiet: true });

class EnvError extends Error {}

const str = (name, fallback) => {
  const v = process.env[name];
  return v === undefined || v === '' ? fallback : v;
};

const required = (name) => {
  const v = str(name);
  if (v === undefined) throw new EnvError(`Thiếu biến môi trường bắt buộc: ${name}`);
  return v;
};

const int = (name, fallback) => {
  const raw = str(name);
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n)) throw new EnvError(`${name} phải là số nguyên, nhận "${raw}"`);
  return n;
};

const num = (name, fallback, { min = -Infinity, max = Infinity } = {}) => {
  const raw = str(name);
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min || n > max) throw new EnvError(`${name} phải là số trong [${min}, ${max}], nhận "${raw}"`);
  return n;
};

const bool = (name, fallback) => {
  const raw = str(name);
  if (raw === undefined) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(raw.toLowerCase());
};

const oneOf = (name, allowed, fallback) => {
  const v = str(name, fallback);
  if (!allowed.includes(v)) {
    throw new EnvError(`${name} phải là một trong ${allowed.join(' | ')}, nhận "${v}"`);
  }
  return v;
};

const load = () => {
  const nodeEnv = str('NODE_ENV', 'development');
  const jwtSecret = required('JWT_ACCESS_SECRET');
  if (jwtSecret.length < 32) throw new EnvError('JWT_ACCESS_SECRET phải dài ít nhất 32 ký tự');

  const env = {
    NODE_ENV: nodeEnv,
    isProd: nodeEnv === 'production',
    isTest: nodeEnv === 'test',
    PORT: int('PORT', 3000),
    ALLOWED_ORIGINS: str('ALLOWED_ORIGINS', ''),
    LOG_LEVEL: str('LOG_LEVEL', 'info'),
    LOG_PRETTY: bool('LOG_PRETTY', false),

    MONGO_URI: required('MONGO_URI'),
    MONGO_MAX_POOL_SIZE: int('MONGO_MAX_POOL_SIZE', 10),
    REDIS_URL: required('REDIS_URL'),
    REDIS_QUEUE_URL: str('REDIS_QUEUE_URL') || required('REDIS_URL'),

    JWT_ACCESS_SECRET: jwtSecret,
    JWT_ACCESS_TTL: str('JWT_ACCESS_TTL', '15m'),
    REFRESH_TTL_DAYS: int('REFRESH_TTL_DAYS', 7),
    REFRESH_COOKIE_PATH: str('REFRESH_COOKIE_PATH', '/auth'),

    S3_ENDPOINT: str('S3_ENDPOINT', ''),
    S3_PUBLIC_ENDPOINT: str('S3_PUBLIC_ENDPOINT') || str('S3_ENDPOINT', ''),
    S3_REGION: str('S3_REGION', 'us-east-1'),
    S3_BUCKET: str('S3_BUCKET', 'chatshield-media'),
    S3_ACCESS_KEY_ID: str('S3_ACCESS_KEY_ID', ''),
    S3_SECRET_ACCESS_KEY: str('S3_SECRET_ACCESS_KEY', ''),
    S3_FORCE_PATH_STYLE: bool('S3_FORCE_PATH_STYLE', true),

    MOD_TEXT_PRIMARY: oneOf('MOD_TEXT_PRIMARY', ['openai', 'mock'], 'mock'),
    MOD_TEXT_FALLBACK: oneOf('MOD_TEXT_FALLBACK', ['qwen3guard', 'mock', 'none'], 'mock'),
    MOD_IMAGE_PRIMARY: oneOf('MOD_IMAGE_PRIMARY', ['rekognition', 'mock'], 'mock'),
    MOD_IMAGE_FALLBACK: oneOf('MOD_IMAGE_FALLBACK', ['sightengine', 'mock', 'none'], 'mock'),

    MOCK_LATENCY_MS: int('MOCK_LATENCY_MS', 300),
    MOCK_JITTER_MS: int('MOCK_JITTER_MS', 100),
    MOCK_FAIL_RATE: num('MOCK_FAIL_RATE', 0, { min: 0, max: 1 }),
    MOCK_PRIMARY_DOWN: bool('MOCK_PRIMARY_DOWN', false),
    ALLOW_MOCK_IN_PROD: bool('ALLOW_MOCK_IN_PROD', false),

    // Provider thật (DESIGN 9.4, 11). Thiếu key của provider đang được chọn → worker dừng lúc khởi động
    OPENAI_API_KEY: str('OPENAI_API_KEY', ''),
    OPENAI_BASE_URL: str('OPENAI_BASE_URL', 'https://api.openai.com/v1'),
    // Ghim phiên bản model: ngưỡng đo bằng dataset không bị lệch khi OpenAI nâng cấp model (11.3)
    OPENAI_MODERATION_MODEL: str('OPENAI_MODERATION_MODEL', 'omni-moderation-2024-09-26'),
    OPENAI_RPS: int('OPENAI_RPS', 5),
    GUARD_URL: str('GUARD_URL', 'http://localhost:8081'),
    GUARD_MODEL: str('GUARD_MODEL', 'Qwen3Guard-Gen-0.6B@Q8_0'),
    GUARD_TIMEOUT_MS: int('GUARD_TIMEOUT_MS', 10000),
    // Tin dài hơn thì cắt thành nhiều đoạn, lấy kết quả nặng nhất (vừa context của mỗi slot llama.cpp)
    GUARD_MAX_CHARS: int('GUARD_MAX_CHARS', 2000),
    REKOGNITION_REGION: str('REKOGNITION_REGION', 'ap-southeast-1'),
    REKOGNITION_ACCESS_KEY_ID: str('REKOGNITION_ACCESS_KEY_ID', ''),
    REKOGNITION_SECRET_ACCESS_KEY: str('REKOGNITION_SECRET_ACCESS_KEY', ''),
    SIGHTENGINE_API_USER: str('SIGHTENGINE_API_USER', ''),
    SIGHTENGINE_API_SECRET: str('SIGHTENGINE_API_SECRET', ''),
    // recheck / postcheck (9.4.4): mỗi lượt xử lý tối đa RECHECK_BATCH tin
    RECHECK_BATCH: int('RECHECK_BATCH', 200),
    RECHECK_EVERY_MS: int('RECHECK_EVERY_MS', 60000),
    POSTCHECK_ENABLED: bool('POSTCHECK_ENABLED', true),

    // Provider: timeout mỗi lần gọi + circuit breaker (DESIGN 9.4.2)
    PROVIDER_TIMEOUT_MS: int('PROVIDER_TIMEOUT_MS', 5000),
    BREAKER_VOLUME_THRESHOLD: int('BREAKER_VOLUME_THRESHOLD', 10),
    BREAKER_RESET_MS: int('BREAKER_RESET_MS', 30000),
    TEXT_CACHE_TTL_S: int('TEXT_CACHE_TTL_S', 7 * 24 * 3600),

    // Web push (giữ từ chat-service, DESIGN 8.2 bước 4). Thiếu key thì không gửi push, mọi thứ khác vẫn chạy
    VAPID_PUBLIC_KEY: str('VAPID_PUBLIC_KEY', ''),
    VAPID_PRIVATE_KEY: str('VAPID_PRIVATE_KEY', ''),
    VAPID_SUBJECT: str('VAPID_SUBJECT', 'mailto:admin@localhost'),

    // Mặc định một process chạy mọi queue (tiện khi dev bằng npm). Compose tách theo vai trò.
    WORKER_QUEUES: str('WORKER_QUEUES', 'mod-text,mod-image,mod-video,mod-frame,mod-video-decide,maintenance,notify')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    CONCURRENCY_TEXT: int('CONCURRENCY_TEXT', 50),
    CONCURRENCY_IMAGE: int('CONCURRENCY_IMAGE', 10),
    CONCURRENCY_VIDEO: int('CONCURRENCY_VIDEO', 2),
    CONCURRENCY_FRAME: int('CONCURRENCY_FRAME', 20),
    CONCURRENCY_DECIDE: int('CONCURRENCY_DECIDE', 10),
    CONCURRENCY_NOTIFY: int('CONCURRENCY_NOTIFY', 10),
    // Rate limit toàn cục cho queue (0 = không giới hạn). IMAGE_TPS + FRAME_TPS ≤ quota Rekognition (13.1)
    IMAGE_TPS: int('IMAGE_TPS', 0),
    FRAME_TPS: int('FRAME_TPS', 0),
    FRAME_BACKLOG_MAX: int('FRAME_BACKLOG_MAX', 20000),
    VIDEO_BACKLOG_MAX: int('VIDEO_BACKLOG_MAX', 2000),
    VIDEO_SCENE_DETECT: bool('VIDEO_SCENE_DETECT', false),
    // CHỈ load test (DESIGN 18.2): > 0 thì video-prepare bỏ ffmpeg, dùng N khung dựng sẵn. Chỉ chạy với Mock
    LOADTEST_SYNTHETIC_FRAMES: int('LOADTEST_SYNTHETIC_FRAMES', 0),
    // BullMQ: backoff mũ bắt đầu từ JOB_BACKOFF_MS; lock / stalled để phát hiện worker chết (9.7)
    JOB_BACKOFF_MS: int('JOB_BACKOFF_MS', 2000),
    BULL_LOCK_MS: int('BULL_LOCK_MS', 30000),
    BULL_STALLED_MS: int('BULL_STALLED_MS', 30000),
    // Sweeper (8.5)
    STUCK_AFTER_MS: int('STUCK_AFTER_MS', 120000),
    SWEEP_EVERY_MS: int('SWEEP_EVERY_MS', 60000),

    // Chu kỳ heartbeat presence (DESIGN 14.2). Test đặt nhỏ để chạy nhanh.
    PRESENCE_HEARTBEAT_MS: int('PRESENCE_HEARTBEAT_MS', 20000),
    PRESENCE_STALE_MS: int('PRESENCE_STALE_MS', 60000),
  };

  return Object.freeze(env);
};

let cached;
try {
  cached = load();
} catch (error) {
  if (error instanceof EnvError) {
    // Chưa có logger ở đây (logger phụ thuộc env), in thẳng ra stderr rồi dừng
    console.error(`[env] ${error.message}. Xem .env.example`);
    process.exit(1);
  }
  throw error;
}

module.exports = cached;
