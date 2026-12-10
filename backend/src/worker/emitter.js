// Worker phát event Socket.IO bằng redis-emitter: publish thẳng vào kênh mà redis-adapter của các
// instance API đang nghe. Worker không cần mở socket server (DESIGN 14.1).
const { Emitter } = require('@socket.io/redis-emitter');

const createEmitter = (redisClient) => new Emitter(redisClient);

module.exports = { createEmitter };
