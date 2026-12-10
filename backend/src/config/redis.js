// Tạo và quản lý kết nối Redis (ioredis). Một process có thể cần nhiều kết nối:
//   - 'general':   presence, viewing, rate limit
//   - 'pub'/'sub': redis-adapter của Socket.IO (sub ở chế độ subscriber nên phải tách riêng)
//   - 'queue':     producer BullMQ phía API
//   - worker BullMQ tự tạo kết nối blocking từ URL
const { Redis } = require('ioredis');
const logger = require('../utils/logger');

const clients = new Set();

/**
 * @param {string} url
 * @param {object} opts
 * @param {string} opts.name        tên kết nối (CLIENT SETNAME, dễ xem bằng CLIENT LIST)
 * @param {boolean} [opts.failFast] lệnh lỗi NGAY khi mất kết nối thay vì xếp hàng chờ.
 *   Dùng cho producer phía API: Redis sập lúc gửi tin thì tin phải chuyển 'error' (retryable)
 *   ngay (DESIGN 8.1 bước 7), không được treo ack của người gửi.
 */
const createRedis = (url, { name, failFast = false } = {}) => {
  const client = new Redis(url, {
    connectionName: `chatshield:${name}`,
    maxRetriesPerRequest: failFast ? 1 : 20,
    enableOfflineQueue: !failFast,
    retryStrategy: (times) => Math.min(times * 200, 5000),
  });

  let lastLog = 0;
  client.on('error', (error) => {
    // ioredis bắn 'error' liên tục khi đang reconnect; chỉ log mỗi 10 giây một lần
    const now = Date.now();
    if (now - lastLog > 10000) {
      lastLog = now;
      logger.warn({ redis: name, err: error.message }, 'Redis lỗi kết nối');
    }
  });

  clients.add(client);
  client.once('end', () => clients.delete(client));
  return client;
};

const waitReady = (client, timeoutMs = 15000) =>
  client.status === 'ready'
    ? Promise.resolve()
    : new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Redis chưa sẵn sàng sau 15 giây')), timeoutMs);
        client.once('ready', () => {
          clearTimeout(timer);
          resolve();
        });
      });

const closeAllRedis = () =>
  Promise.allSettled(
    [...clients].map((c) =>
      c.quit().catch(() => {
        c.disconnect();
      })
    )
  );

module.exports = { createRedis, waitReady, closeAllRedis };
