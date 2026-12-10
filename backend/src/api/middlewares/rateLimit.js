// Rate limit dùng Redis, áp dụng chung cho mọi instance API (DESIGN 5.1, 8.1, 13.4).
const { RateLimiterRedis, RateLimiterRes } = require('rate-limiter-flexible');
const C = require('../../config/constants');
const { HttpError } = require('../../utils/httpError');

const createLimiters = (redis) => ({
  send: new RateLimiterRedis({
    storeClient: redis,
    keyPrefix: 'rl:send',
    points: C.SEND_RATE_POINTS,
    duration: C.SEND_RATE_DURATION_S,
  }),
  loginIp: new RateLimiterRedis({ storeClient: redis, keyPrefix: 'rl:login:ip', points: C.LOGIN_RATE_IP_POINTS, duration: 60 }),
  // Thiết kế chưa ghi con số; chặn tạo tài khoản hàng loạt từ một IP
  registerIp: new RateLimiterRedis({ storeClient: redis, keyPrefix: 'rl:register:ip', points: C.REGISTER_RATE_IP_POINTS, duration: 600 }),
  // Presign upload: 20 lần / phút / user (DESIGN 13.4)
  presign: new RateLimiterRedis({ storeClient: redis, keyPrefix: 'rl:presign', points: C.PRESIGN_RATE_POINTS, duration: 60 }),
  // Chỉ đếm lần SAI theo username: đếm mọi lần thì kẻ xấu khoá được tài khoản người khác
  loginUser: new RateLimiterRedis({ storeClient: redis, keyPrefix: 'rl:login:user', points: C.LOGIN_RATE_USER_POINTS, duration: 60 }),
});

const tooMany = (res) =>
  Object.assign(new HttpError(429, 'Thử quá nhiều lần, vui lòng đợi', 'RATE_LIMITED'), {
    headers: { 'Retry-After': String(Math.ceil(res.msBeforeNext / 1000)) },
  });

/** consume và đổi RateLimiterRes thành HttpError 429. Lỗi của Redis thì ném nguyên. */
const consumeOrThrow = async (limiter, key, points = 1) => {
  try {
    await limiter.consume(key, points);
  } catch (error) {
    if (error instanceof RateLimiterRes) throw tooMany(error);
    throw error;
  }
};

/** Đã bị khoá chưa (không trừ điểm) */
const assertNotBlocked = async (limiter, key) => {
  const res = await limiter.get(key);
  if (res && res.consumedPoints >= limiter.points) throw tooMany(res);
};

module.exports = { createLimiters, consumeOrThrow, assertNotBlocked };
