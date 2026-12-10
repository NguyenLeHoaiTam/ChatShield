// Phần dùng chung của load test (DESIGN 18): stack Docker riêng, kết nối DB / Redis của stack đó, tạo user,
// gọi REST và socket như trình duyệt, thống kê.
//
// Mọi script chạy TRÊN MÁY HOST và nói chuyện với stack `chatshield-lt` (infra/loadtest/docker-compose.loadtest.yml)
// qua các cổng 18080 / 27018 / 6380 / 19000. Không bao giờ trỏ vào stack dev.
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '../../..');
require('dotenv').config({ path: path.join(ROOT, '.env'), quiet: true });

const PROJECT = 'chatshield-lt';
const PORTS = Object.freeze({ nginx: 18080, mongo: 27018, redis: 6380, storage: 19000 });
const BASE = `http://127.0.0.1:${PORTS.nginx}`;
const API = `${BASE}/api`;
const OUT_DIR = path.join(__dirname, 'out');

// Trỏ code backend (models, queue, redis) vào stack load test. Phải gọi TRƯỚC khi require bất kỳ file src/ nào:
// src/config/env.js đọc biến môi trường một lần lúc được require.
const { MONGO_APP_USER, MONGO_APP_PASSWORD } = process.env;
if (!MONGO_APP_USER || !MONGO_APP_PASSWORD || !process.env.JWT_ACCESS_SECRET) {
  console.error('[loadtest] Thiếu MONGO_APP_USER / MONGO_APP_PASSWORD / JWT_ACCESS_SECRET trong .env ở gốc repo');
  process.exit(1);
}
Object.assign(process.env, {
  MONGO_URI: `mongodb://${MONGO_APP_USER}:${MONGO_APP_PASSWORD}@127.0.0.1:${PORTS.mongo}/chatshield`,
  MONGO_MAX_POOL_SIZE: '20',
  REDIS_URL: `redis://127.0.0.1:${PORTS.redis}`,
  REDIS_QUEUE_URL: `redis://127.0.0.1:${PORTS.redis}`,
  LOG_LEVEL: 'warn',
  LOG_PRETTY: '0',
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ===== Docker Compose =====

const COMPOSE_FILES = ['-f', 'docker-compose.yml', '-f', 'infra/loadtest/docker-compose.loadtest.yml'];
// LT_STORAGE=disk: storage ghi xuống volume trên đĩa (đối chứng), mặc định là tmpfs
const composeFiles = () => [...COMPOSE_FILES, ...(process.env.LT_STORAGE === 'disk' ? ['-f', 'infra/loadtest/storage-disk.yml'] : [])];

/** docker compose -p chatshield-lt ... (cwd = gốc repo để compose đọc .env cho phần nội suy) */
const compose = (args, { env = {}, quiet = false } = {}) => {
  const r = spawnSync('docker', ['compose', '-p', PROJECT, ...composeFiles(), ...args], {
    cwd: ROOT,
    env: { ...process.env, ...env },
    stdio: quiet ? 'pipe' : 'inherit',
    encoding: 'utf8',
  });
  if (r.status !== 0) throw new Error(`docker compose ${args.join(' ')} lỗi (exit ${r.status})${quiet ? `: ${r.stderr}` : ''}`);
  return r.stdout ?? '';
};

const docker = (args) => {
  const r = spawnSync('docker', args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`docker ${args.join(' ')} lỗi: ${r.stderr}`);
  return r.stdout.trim();
};

/** Tên container đang chạy của một service trong stack load test */
const containersOf = (service) =>
  docker(['ps', '--filter', `label=com.docker.compose.project=${PROJECT}`, '--filter', `label=com.docker.compose.service=${service}`, '--format', '{{.Names}}'])
    .split('\n')
    .filter(Boolean)
    .sort();

const waitHealthy = async (timeoutMs = 120000) => {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const res = await fetch(`${API}/health`); // eslint-disable-line no-await-in-loop
      if (res.ok) return;
    } catch {
      // chưa lên
    }
    await sleep(1000); // eslint-disable-line no-await-in-loop
  }
  throw new Error(`API load test không lên sau ${timeoutMs / 1000} giây (${API}/health)`);
};

/**
 * Bật / đổi quy mô stack. LT_* trong env đổi cấu hình worker (compose tự tạo lại container có env khác).
 * Sau khi đổi số API phải khởi động lại nginx: nginx chỉ phân giải tên `api` lúc khởi động.
 */
const stackUp = async ({ apis = 2, frameWorkers = 1, videoWorkers = 1, env = {}, build = false, freshStorage = true } = {}) => {
  if (freshStorage) {
    // Storage trống cho mỗi lượt để các lượt so được với nhau (tmpfs thì tạo lại container là trống;
    // với --disk-storage thì xoá volume). Chỉ đụng tới project load test.
    compose(['rm', '-sf', 'storage', 'storage-init'], { quiet: true });
    docker(['volume', 'rm', '-f', `${PROJECT}_storage-data`]);
  }
  compose(['up', '-d', ...(build ? ['--build'] : []), '--remove-orphans', '--scale', `api=${apis}`, '--scale', `worker-frame=${frameWorkers}`, '--scale', `worker-video=${videoWorkers}`], {
    env,
  });
  compose(['restart', 'nginx'], { quiet: true });
  await waitHealthy();
  // Chờ worker đăng ký xong với Redis (BullMQ) trước khi đẩy việc
  await sleep(3000);
};

// ===== Kết nối tới stack =====

let conns = null;

/** Mongo (models của backend), Redis, queue BullMQ của stack load test. */
const connect = async () => {
  if (conns) return conns;
  const { connectDB } = require('../../src/config/db');
  const { createRedis, waitReady } = require('../../src/config/redis');
  const { createQueues } = require('../../src/services/queueService');
  await connectDB();
  const redis = createRedis(process.env.REDIS_URL, { name: 'loadtest' });
  await waitReady(redis);
  conns = {
    redis,
    queues: createQueues(redis),
    models: {
      User: require('../../src/models/User'),
      Message: require('../../src/models/Message'),
      Conversation: require('../../src/models/Conversation'),
      Upload: require('../../src/models/Upload'),
      ProviderCall: require('../../src/models/ProviderCall'),
      MediaHash: require('../../src/models/MediaHash'),
      RefreshToken: require('../../src/models/RefreshToken'),
    },
  };
  return conns;
};

const disconnect = async () => {
  if (!conns) return;
  await conns.queues.close();
  await conns.redis.quit();
  await require('../../src/config/db').disconnectDB();
  conns = null;
};

const MOD_QUEUES = ['mod-text', 'mod-image', 'mod-video', 'mod-frame', 'mod-video-decide', 'notify'];

/**
 * Xoá sạch dữ liệu của lần chạy trước trong stack load test: tin, phòng, upload, nhật ký provider, hash, user
 * load test, job trong các queue kiểm duyệt, cache text, cờ dừng video, mock:control.
 * Giữ queue maintenance (job lặp sweeper / recheck / postcheck) và rule tầng 1.
 * An toàn: chỉ chạy khi container mongo của project chatshield-lt đang chạy (cổng 27018 là của nó).
 */
const resetData = async () => {
  if (!containersOf('mongo').length) throw new Error('Không thấy container mongo của chatshield-lt: từ chối xoá dữ liệu');
  const { redis, queues, models: m } = await connect();
  await Promise.all([
    m.Message.deleteMany({}),
    m.Conversation.deleteMany({}),
    m.Upload.deleteMany({}),
    m.ProviderCall.deleteMany({}),
    m.MediaHash.deleteMany({}),
    m.RefreshToken.deleteMany({}),
    m.User.deleteMany({ username: /^lt/ }),
  ]);
  for (const name of MOD_QUEUES) await queues.get(name).obliterate({ force: true }); // eslint-disable-line no-await-in-loop
  for (const pattern of ['modcache:*', 'video:stop:*', 'media_sending:*', 'rl:*']) {
    let cursor = '0';
    do {
      const [next, keys] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 1000); // eslint-disable-line no-await-in-loop
      if (keys.length) await redis.del(...keys); // eslint-disable-line no-await-in-loop
      cursor = next;
    } while (cursor !== '0');
  }
  await redis.del('mock:control');
};

/** Ghi mock:control (worker đọc lại mỗi giây). null = xoá, quay về theo env. */
const setMockControl = async (value) => {
  const { redis } = await connect();
  if (value) await redis.set('mock:control', JSON.stringify(value));
  else await redis.del('mock:control');
};

// ===== User, token, REST =====

const signToken = (userId) => {
  const jwt = require('jsonwebtoken');
  return jwt.sign({ role: 'user', tv: 0 }, process.env.JWT_ACCESS_SECRET, { algorithm: 'HS256', expiresIn: '6h', subject: String(userId) });
};

/**
 * Tạo user thẳng trong DB rồi tự ký access token (6 giờ). Không đi qua /auth/register vì đăng ký bị giới hạn
 * 20 tài khoản / 10 phút / IP; token tự ký để phiên không hết hạn giữa một kịch bản dài.
 */
const createUsers = async (n, tag) => {
  const { models } = await connect();
  const bcrypt = require('bcryptjs');
  const passwordHash = await bcrypt.hash(crypto.randomUUID(), 4);
  const docs = Array.from({ length: n }, (_, i) => ({ username: `lt${tag}u${i}`.slice(0, 32), displayName: `LT ${tag} ${i}`, passwordHash }));
  const created = [];
  for (let i = 0; i < docs.length; i += 1000) created.push(...(await models.User.insertMany(docs.slice(i, i + 1000)))); // eslint-disable-line no-await-in-loop
  return created.map((u) => ({ id: String(u._id), username: u.username, token: signToken(u._id) }));
};

const http = async (method, p, { body, token } = {}) => {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(`${API}${p}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, body: json };
};

/** Chạy fn trên từng phần tử, tối đa `limit` việc cùng lúc */
const pool = async (items, limit, fn) => {
  const out = new Array(items.length);
  let i = 0;
  const runOne = async () => {
    while (i < items.length) {
      const k = i;
      i += 1;
      out[k] = await fn(items[k], k); // eslint-disable-line no-await-in-loop
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, runOne));
  return out;
};

/** Ghép user thành cặp (0-1, 2-3, …) và tạo phòng 1-1 qua REST (đúng đường API) */
const createPairs = async (users) => {
  const pairs = [];
  for (let i = 0; i + 1 < users.length; i += 2) pairs.push({ a: users[i], b: users[i + 1] });
  await pool(pairs, 20, async (p) => {
    const res = await http('POST', '/conversations/direct', { token: p.a.token, body: { userId: p.b.id } });
    if (res.status !== 200 && res.status !== 201) throw new Error(`Tạo phòng lỗi ${res.status}: ${JSON.stringify(res.body)}`);
    p.conversationId = String(res.body._id); // eslint-disable-line no-param-reassign
  });
  return pairs;
};

// ===== Socket =====

const connectSocket = (token, timeoutMs = 15000) =>
  new Promise((resolve, reject) => {
    const { io } = require('socket.io-client');
    const socket = io(BASE, { transports: ['websocket'], auth: { token }, reconnection: true, forceNew: true });
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error('socket connect timeout'));
    }, timeoutMs);
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once('connect_error', (err) => {
      clearTimeout(timer);
      socket.close();
      reject(err);
    });
  });

/** Mở socket cho mọi user (theo lô để không dồn handshake), vào sẵn phòng của cặp như người đang xem chat */
const connectAll = async (pairs, { batch = 100 } = {}) => {
  const members = pairs.flatMap((p) => [
    { user: p.a, conversationId: p.conversationId },
    { user: p.b, conversationId: p.conversationId },
  ]);
  await pool(members, batch, async (m) => {
    m.user.socket = await connectSocket(m.user.token); // eslint-disable-line no-param-reassign
    const ack = await m.user.socket.timeout(15000).emitWithAck('join_conversation', { conversationId: m.conversationId });
    if (!ack?.ok) throw new Error(`join_conversation lỗi: ${JSON.stringify(ack)}`);
  });
};

const closeAll = (users) => {
  for (const u of users) u.socket?.close();
};

// ===== Thống kê =====

const percentile = (values, p) => {
  if (!values.length) return null;
  const s = [...values].sort((x, y) => x - y);
  const idx = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return s[idx];
};

const round = (x, d = 1) => (x === null || x === undefined || Number.isNaN(x) ? null : Math.round(x * 10 ** d) / 10 ** d);

module.exports = {
  ROOT,
  PROJECT,
  PORTS,
  BASE,
  API,
  OUT_DIR,
  MOD_QUEUES,
  sleep,
  compose,
  docker,
  containersOf,
  waitHealthy,
  stackUp,
  connect,
  disconnect,
  resetData,
  setMockControl,
  signToken,
  createUsers,
  http,
  pool,
  createPairs,
  connectSocket,
  connectAll,
  closeAll,
  percentile,
  round,
};
