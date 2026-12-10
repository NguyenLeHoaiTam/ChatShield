// Bật hạ tầng thật cho integration test rồi chạy API + worker NGAY TRONG process test:
//   - MongoDB: mongodb-memory-server (giống chat-service)
//   - Redis: container redis:7-alpine qua testcontainers (đã chốt Q6). Cần Docker Desktop đang chạy.
//     Đặt TEST_REDIS_URL để dùng Redis có sẵn (test sẽ FLUSHALL Redis đó, đừng trỏ vào Redis dev).
//   - S3 giả lập (chỉ khi cần, `storage: true`): container RustFS như docker-compose.
const { setTestEnv } = require('./env');

const S3_KEY = 'testaccess';
const S3_SECRET = 'testsecret12345';

const startContainer = async (image, { port, env = {}, waitLog }) => {
  const { GenericContainer, Wait } = require('testcontainers');
  try {
    const c = await new GenericContainer(image)
      .withExposedPorts(port)
      .withEnvironment(env)
      .withWaitStrategy(waitLog ? Wait.forLogMessage(waitLog) : Wait.forListeningPorts())
      .start();
    return { container: c, url: `http://${c.getHost()}:${c.getMappedPort(port)}`, host: c.getHost(), port: c.getMappedPort(port) };
  } catch (error) {
    throw new Error(`Không bật được ${image} bằng Docker (testcontainers). Hãy mở Docker Desktop. Chi tiết: ${error.message}`);
  }
};

const startInfra = async ({ storage = false } = {}) => {
  const { MongoMemoryServer } = require('mongodb-memory-server');
  const mongo = await MongoMemoryServer.create();
  const containers = [];
  const stop = async () => {
    await mongo.stop();
    await Promise.allSettled(containers.map((c) => c.stop()));
  };

  try {
    let redisUrl = process.env.TEST_REDIS_URL;
    if (!redisUrl) {
      const r = await startContainer('redis:7-alpine', { port: 6379, waitLog: 'Ready to accept connections' });
      containers.push(r.container);
      redisUrl = `redis://${r.host}:${r.port}`;
    }
    let s3Url = null;
    if (storage) {
      const s = await startContainer('rustfs/rustfs:1.0.7', { port: 9000, env: { RUSTFS_ACCESS_KEY: S3_KEY, RUSTFS_SECRET_KEY: S3_SECRET } });
      containers.push(s.container);
      s3Url = s.url;
    }
    return { mongoUri: mongo.getUri('chatshield_test'), redisUrl, s3Url, stop };
  } catch (error) {
    await stop();
    throw error;
  }
};

/**
 * @param {object} [opts]
 * @param {number} [opts.apis=1]            số instance API
 * @param {boolean} [opts.worker=true]      chạy worker trong process test
 * @param {string[]} [opts.workerQueues]    queue worker xử lý (mặc định chỉ mod-text)
 * @param {boolean} [opts.storage=false]    bật S3 giả lập (test ảnh / video)
 * @param {object} [opts.env]               ghi đè env cho file test này
 */
const startStack = async ({ apis = 1, worker = true, workerQueues = ['mod-text'], storage = false, env = {} } = {}) => {
  const infra = await startInfra({ storage });
  setTestEnv({
    ...env,
    MONGO_URI: infra.mongoUri,
    REDIS_URL: infra.redisUrl,
    ...(infra.s3Url
      ? { S3_ENDPOINT: infra.s3Url, S3_PUBLIC_ENDPOINT: infra.s3Url, S3_ACCESS_KEY_ID: S3_KEY, S3_SECRET_ACCESS_KEY: S3_SECRET }
      : {}),
  });

  // Chỉ require src SAU khi env đã đúng
  const { connectDB, disconnectDB } = require('../../src/config/db');
  const { startApi } = require('../../src/api/server');
  const { startWorker } = require('../../src/worker/index');
  const { createRedis, waitReady } = require('../../src/config/redis');

  await connectDB();
  const admin = createRedis(infra.redisUrl, { name: 'test-admin' });
  await waitReady(admin);
  if (process.env.TEST_REDIS_URL) await admin.flushall();
  if (storage) await require('../../src/services/storageService').ensureBucket({ retries: 20, delayMs: 500 });

  const apiInstances = [];
  for (let i = 0; i < apis; i += 1) apiInstances.push(await startApi({ port: 0 }));
  const workerInstance = worker ? await startWorker({ queues: workerQueues }) : null;

  return {
    apis: apiInstances,
    worker: workerInstance,
    redis: admin,
    infra,
    url: (i = 0) => `http://127.0.0.1:${apiInstances[i].port}`,
    stop: async () => {
      if (workerInstance) await workerInstance.close();
      for (const a of apiInstances) await a.close();
      await admin.quit();
      await disconnectDB();
      if (storage) require('../../src/config/storage').getS3().destroy();
      await infra.stop();
    },
  };
};

module.exports = { startInfra, startStack };
