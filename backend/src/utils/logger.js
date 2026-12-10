// Logger dùng chung (pino). Không log nội dung tin nhắn ở mức info, chỉ log id (DESIGN 1.3).
const pino = require('pino');
const env = require('../config/env');

const prettyAvailable = () => {
  try {
    require.resolve('pino-pretty');
    return true;
  } catch {
    return false;
  }
};

const logger = pino({
  level: env.LOG_LEVEL,
  base: { pid: process.pid },
  redact: {
    // Phòng khi ai đó lỡ log cả object request / token
    paths: ['password', '*.password', 'token', '*.token', 'accessToken', 'refreshToken', 'req.headers.authorization', 'req.headers.cookie'],
    censor: '[redacted]',
  },
  ...(env.LOG_PRETTY && prettyAvailable()
    ? { transport: { target: 'pino-pretty', options: { translateTime: 'SYS:HH:MM:ss.l', ignore: 'pid,hostname' } } }
    : {}),
});

module.exports = logger;
