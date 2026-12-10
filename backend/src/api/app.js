// Express: helmet, CORS, cookie, JSON, routes, xử lý lỗi.
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const mongoose = require('mongoose');
const env = require('../config/env');
const { getCorsOrigin } = require('../config/cors');
const routes = require('./routes');
const { notFound, errorHandler } = require('./middlewares/errors');

const createApp = (ctx) => {
  const app = express();
  app.disable('x-powered-by');
  // Sau nginx: req.ip lấy từ X-Forwarded-For (cho rate limit theo IP). Chỉ tin proxy nội bộ.
  app.set('trust proxy', 'loopback, linklocal, uniquelocal');

  app.use(helmet());
  const origin = getCorsOrigin();
  // Có cookie (credentials) thì trình duyệt không chấp nhận '*'. Dev chưa cấu hình → phản chiếu origin.
  app.use(cors({ origin: origin === '*' && !env.isProd ? true : origin, credentials: true }));
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  app.get('/health', async (req, res) => {
    const mongoOk = mongoose.connection.readyState === 1;
    const redisOk = ctx.redis.status === 'ready';
    res.status(mongoOk && redisOk ? 200 : 503).json({ status: mongoOk && redisOk ? 'ok' : 'degraded', mongo: mongoOk, redis: redisOk });
  });

  app.use(routes(ctx));
  app.use(notFound);
  app.use(errorHandler);
  return app;
};

module.exports = { createApp };
