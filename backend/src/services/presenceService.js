// Presence và "ai đang xem phòng nào" trong Redis, thay cho Map trong RAM của chat-service
// (chỉ đúng khi chạy 1 instance). DESIGN 14.2, 14.3.
//
//   presence:<userId> = ZSET { socketId → lastSeenMs }       TTL key được làm mới
//   viewing:<userId>  = HASH { socketId → conversationId }   TTL làm mới cùng heartbeat
//
// Vì sao ZSET + heartbeat mà không dùng SET: instance API crash thì không chạy được handler
// disconnect. Với SET, socketId của instance đó nằm lại mãi → user online vĩnh viễn. Với heartbeat,
// socket không được làm mới quá PRESENCE_STALE_MS thì tự được coi là chết.
const env = require('../config/env');

const presenceKey = (userId) => `presence:${userId}`;
const viewingKey = (userId) => `viewing:${userId}`;
const staleMs = () => env.PRESENCE_STALE_MS;
const keyTtlMs = () => env.PRESENCE_STALE_MS * 2;

const CONNECT_LUA = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[3])
redis.call('ZADD', KEYS[1], ARGV[1], ARGV[2])
redis.call('PEXPIRE', KEYS[1], ARGV[4])
return redis.call('ZCARD', KEYS[1])
`;

const DISCONNECT_LUA = `
redis.call('ZREM', KEYS[1], ARGV[1])
redis.call('HDEL', KEYS[2], ARGV[1])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[2])
return redis.call('ZCARD', KEYS[1])
`;

const ensureCommands = (redis) => {
  if (redis.smPresenceConnect) return;
  redis.defineCommand('smPresenceConnect', { numberOfKeys: 1, lua: CONNECT_LUA });
  redis.defineCommand('smPresenceDisconnect', { numberOfKeys: 2, lua: DISCONNECT_LUA });
};

/** @returns {Promise<number>} số socket còn sống của user SAU khi thêm (1 = vừa online) */
const connect = (redis, userId, socketId) => {
  ensureCommands(redis);
  const now = Date.now();
  return redis.smPresenceConnect(presenceKey(userId), now, socketId, now - staleMs(), keyTtlMs());
};

/** @returns {Promise<number>} số socket còn sống SAU khi bỏ (0 = vừa offline) */
const disconnect = (redis, userId, socketId) => {
  ensureCommands(redis);
  return redis.smPresenceDisconnect(presenceKey(userId), viewingKey(userId), socketId, Date.now() - staleMs());
};

/** Mỗi instance định kỳ làm mới các socket ĐANG Ở instance đó. entries: [{ userId, socketId }] */
const heartbeat = async (redis, entries) => {
  if (!entries.length) return;
  const now = Date.now();
  const pipe = redis.pipeline();
  for (const { userId, socketId } of entries) {
    pipe.zadd(presenceKey(userId), now, socketId);
    pipe.pexpire(presenceKey(userId), keyTtlMs());
    pipe.pexpire(viewingKey(userId), keyTtlMs());
  }
  await pipe.exec();
};

const isOnline = async (redis, userId) =>
  (await redis.zcount(presenceKey(userId), Date.now() - staleMs(), '+inf')) > 0;

/** @returns {Promise<Set<string>>} những userId đang online trong danh sách */
const onlineAmong = async (redis, userIds) => {
  const ids = [...new Set(userIds.map(String))];
  if (!ids.length) return new Set();
  const min = Date.now() - staleMs();
  const pipe = redis.pipeline();
  for (const id of ids) pipe.zcount(presenceKey(id), min, '+inf');
  const res = await pipe.exec();
  return new Set(ids.filter((_, i) => !res[i][0] && res[i][1] > 0));
};

const setViewing = async (redis, userId, socketId, conversationId) => {
  await redis.pipeline().hset(viewingKey(userId), socketId, conversationId).pexpire(viewingKey(userId), keyTtlMs()).exec();
};

const clearViewing = (redis, userId, socketId) => redis.hdel(viewingKey(userId), socketId);

/**
 * Những user trong danh sách đang xem phòng conversationId bằng ít nhất 1 socket còn sống.
 * Dùng để quyết định có gửi web push không (giống "không đang xem phòng" của chat-service).
 * @returns {Promise<Set<string>>}
 */
const viewersAmong = async (redis, userIds, conversationId) => {
  const ids = [...new Set(userIds.map(String))];
  if (!ids.length) return new Set();
  const min = Date.now() - staleMs();
  const pipe = redis.pipeline();
  for (const id of ids) {
    pipe.hgetall(viewingKey(id));
    pipe.zrangebyscore(presenceKey(id), min, '+inf');
  }
  const res = await pipe.exec();
  const viewers = new Set();
  ids.forEach((id, i) => {
    const viewing = res[i * 2][1] || {};
    const alive = new Set(res[i * 2 + 1][1] || []);
    if (Object.entries(viewing).some(([sid, conv]) => conv === String(conversationId) && alive.has(sid))) {
      viewers.add(id);
    }
  });
  return viewers;
};

module.exports = {
  connect,
  disconnect,
  heartbeat,
  isOnline,
  onlineAmong,
  setViewing,
  clearViewing,
  viewersAmong,
};
