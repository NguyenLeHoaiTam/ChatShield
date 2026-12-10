// Entrypoint API: MongoDB → Redis → HTTP + Socket.IO. KHÔNG gọi provider kiểm duyệt (việc của worker).
const http = require('node:http');
const mongoose = require('mongoose');
const env = require('../config/env');
const { connectDB, disconnectDB } = require('../config/db');
const { createRedis, waitReady } = require('../config/redis');
const { createQueues } = require('../services/queueService');
const { createApp } = require('./app');
const { createSocketServer } = require('./socket');
const { createLimiters } = require('./middlewares/rateLimit');
const { initWebPush } = require('../config/webPush');
const logger = require('../utils/logger');

/**
 * Khởi động một instance API. Test gọi hàm này nhiều lần để có nhiều instance trong một process.
 * @param {{ port?: number }} [opts]  port 0 = cổng ngẫu nhiên
 */
const startApi = async ({ port = env.PORT } = {}) => {
  if (mongoose.connection.readyState !== 1) await connectDB();
  initWebPush(); // để GET /devices/vapid-public-key trả key (thiếu key → 503, chat vẫn chạy)

  const redis = createRedis(env.REDIS_URL, { name: 'api' });
  const pubClient = createRedis(env.REDIS_URL, { name: 'api-pub' });
  const subClient = createRedis(env.REDIS_URL, { name: 'api-sub' });
  // failFast: Redis sập lúc gửi tin → tin chuyển 'error' ngay, không treo ack (DESIGN 8.1 bước 7)
  const queueConn = createRedis(env.REDIS_QUEUE_URL, { name: 'api-queue', failFast: true });
  const clients = [redis, pubClient, subClient, queueConn];
  await Promise.all(clients.map((c) => waitReady(c)));

  const ctx = { redis, queues: createQueues(queueConn), limiters: createLimiters(redis), emitter: null };
  const app = createApp(ctx);
  const server = http.createServer(app);
  // Giữ kết nối keep-alive LÂU HƠN nginx (keepalive_timeout 30s trong upstream api). Mặc định của Node là 5 giây:
  // nginx gửi request vào đúng kết nối Node vừa đóng → "Connection reset by peer" → 502, và nginx không thử lại
  // POST (vd /media/presign). Lỗi này lộ ra khi load test (docs/LOADTEST.md).
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000; // phải lớn hơn keepAliveTimeout
  const { io, stop, drain } = createSocketServer(server, ctx, { pubClient, subClient });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, resolve);
  });
  const actualPort = server.address().port;
  logger.info({ port: actualPort }, 'API đang chạy');

  const close = async () => {
    stop();
    await new Promise((resolve) => io.close(() => resolve())); // đóng luôn HTTP server
    await drain(); // handler disconnect còn dở vẫn cần Redis (presence) và adapter (bắn 'offline')
    // redis-adapter gửi PUNSUBSCRIBE / UNSUBSCRIBE lúc đóng mà không chờ. Quit ngay thì các lệnh đó
    // bị reject "Connection is closed" và thành unhandledRejection. Lệnh chạy theo thứ tự, nên chờ
    // 2 lệnh của mình xong là các lệnh trước cũng đã xong.
    await Promise.allSettled([subClient.punsubscribe(), subClient.unsubscribe()]);
    await ctx.queues.close();
    await Promise.allSettled(clients.map((c) => c.quit()));
  };

  return { port: actualPort, server, io, ctx, close };
};

if (require.main === module) {
  startApi()
    .then((api) => {
      const shutdown = async (signal) => {
        logger.info({ signal }, 'Đang tắt API');
        await api.close();
        await disconnectDB();
        process.exit(0);
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    })
    .catch((error) => {
      logger.fatal({ err: error.message, stack: error.stack }, 'Không khởi động được API');
      process.exit(1);
    });
}

module.exports = { startApi };
