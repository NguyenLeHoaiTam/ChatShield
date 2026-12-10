// Socket.IO server: redis-adapter (nhiều instance), kiểm tra JWT ngay lúc kết nối (DESIGN 5.2, 14.1).
const { Server } = require('socket.io');
const { createAdapter } = require('@socket.io/redis-adapter');
const env = require('../../config/env');
const { getCorsOrigin } = require('../../config/cors');
const { room } = require('../../config/constants');
const { authenticate } = require('../../services/authService');
const presence = require('../../services/presenceService');
const logger = require('../../utils/logger');
const { onConnectPresence, onDisconnectPresence } = require('./presence');
const registerConversationHandlers = require('./handlers/conversation');
const registerMessageHandlers = require('./handlers/message');
const registerReadHandlers = require('./handlers/read');
const registerTypingHandlers = require('./handlers/typing');

/**
 * @param {import('http').Server} httpServer
 * @param {object} ctx  { redis, queues, limiters } — hàm này gán thêm ctx.emitter = io
 * @param {{ pubClient: import('ioredis').Redis, subClient: import('ioredis').Redis }} adapterClients
 */
const createSocketServer = (httpServer, ctx, { pubClient, subClient }) => {
  const origin = getCorsOrigin();
  const io = new Server(httpServer, {
    cors: { origin: origin === '*' && !env.isProd ? true : origin, credentials: true },
    adapter: createAdapter(pubClient, subClient),
    // Chỉ websocket: polling gồm nhiều HTTP request phải về cùng một instance (cần sticky
    // session). Websocket là một kết nối nên nginx round-robin là đủ.
    transports: ['websocket'],
  });
  ctx.emitter = io;

  // KHÔNG đọc auth.userId hay query.userId như chat-service. Token sai / hết hạn → client refresh
  // rồi kết nối lại (client truyền auth dạng hàm để mỗi lần reconnect lấy token mới).
  io.use(async (socket, next) => {
    try {
      const { userId, role } = await authenticate(socket.handshake.auth?.token, { fresh: true });
      socket.data.userId = userId;
      socket.data.role = role;
      next();
    } catch (error) {
      const err = new Error('UNAUTHORIZED');
      err.data = { code: error.code ?? 'UNAUTHORIZED', message: error.status ? error.message : 'Không xác thực được' };
      if (!error.status) logger.error({ err: error.message }, 'Lỗi xác thực socket');
      next(err);
    }
  });

  // Tác vụ presence đang chạy dở. Lúc tắt phải chờ chúng xong rồi mới đóng Redis: không thì lệnh
  // publish của adapter (vd 'offline' bắn sau khi query xong) chạy trên kết nối đã đóng → lỗi
  // không ai bắt (redis-adapter không catch lệnh publish).
  const inflight = new Set();
  const track = (promise, what, userId) => {
    const p = promise
      .catch((e) => logger.error({ err: e.message, userId }, `${what} lỗi`))
      .finally(() => inflight.delete(p));
    inflight.add(p);
  };

  io.on('connection', (socket) => {
    const { userId, role } = socket.data;
    socket.join(room.user(userId));
    if (role === 'admin') socket.join(room.admins); // nhận cập nhật hàng chờ duyệt realtime

    // Đăng ký disconnect NGAY (trước mọi await): socket ngắt sớm vẫn được dọn khỏi presence
    socket.on('disconnect', () => track(onDisconnectPresence(io, ctx, socket), 'Xử lý disconnect', userId));

    registerConversationHandlers(io, ctx, socket);
    registerMessageHandlers(io, ctx, socket);
    registerReadHandlers(io, ctx, socket);
    registerTypingHandlers(io, ctx, socket);

    // Đặt cuối: mọi socket.on ở trên đều đăng ký đồng bộ, không phụ thuộc phần async này
    track(onConnectPresence(io, ctx, socket), 'Xử lý presence lúc kết nối', userId);
  });

  // Heartbeat: làm mới các socket ĐANG Ở instance này (DESIGN 14.2)
  const timer = setInterval(() => {
    const entries = [];
    for (const s of io.of('/').sockets.values()) {
      if (s.data.userId) entries.push({ userId: s.data.userId, socketId: s.id });
    }
    presence.heartbeat(ctx.redis, entries).catch((e) => logger.warn({ err: e.message }, 'Heartbeat presence lỗi'));
  }, env.PRESENCE_HEARTBEAT_MS);
  timer.unref();

  const stop = () => clearInterval(timer);
  /** Chờ các tác vụ presence dở dang (gọi SAU io.close(), TRƯỚC khi đóng Redis). */
  const drain = async () => {
    while (inflight.size) await Promise.allSettled([...inflight]);
  };
  return { io, stop, drain };
};

module.exports = { createSocketServer };
