// Entrypoint worker: mở các queue theo WORKER_QUEUES (DESIGN 3, 13).
// Một image cho mọi vai trò; compose đặt WORKER_QUEUES khác nhau cho worker-text / image / video / frame.
const os = require('node:os');
const { Worker, FlowProducer } = require('bullmq');
const { Redis } = require('ioredis');
const mongoose = require('mongoose');
const env = require('../config/env');
const { connectDB, disconnectDB } = require('../config/db');
const { createRedis, waitReady } = require('../config/redis');
const { createQueues } = require('../services/queueService');
const { getModerationConfig } = require('../moderation/config');
const { createProviders, startBreakerReporter } = require('../moderation/providers');
const { startMockControl } = require('../moderation/providers/mock');
const { assertSyntheticFramesSafe } = require('../moderation/media/synthetic');
const { createRuleStore } = require('../moderation/tier1/ruleStore');
const { createEmitter } = require('./emitter');
const logger = require('../utils/logger');

// queue → processor, concurrency, rate limit (toàn cục cho queue, 13.1), tài nguyên cần dựng
const PROCESSORS = {
  // OPENAI_RPS chỉ áp khi provider chính là OpenAI (giới hạn theo usage tier của tài khoản, 13.1)
  'mod-text': { load: () => require('./processors/text'), concurrency: () => env.CONCURRENCY_TEXT, tps: () => (env.MOD_TEXT_PRIMARY === 'openai' ? env.OPENAI_RPS : 0), needs: ['rules', 'text'] },
  'mod-image': { load: () => require('./processors/image'), concurrency: () => env.CONCURRENCY_IMAGE, tps: () => env.IMAGE_TPS, needs: ['image'] },
  'mod-video': { load: () => require('./processors/videoPrepare'), concurrency: () => env.CONCURRENCY_VIDEO, lockMs: 120000, needs: ['flow'] },
  'mod-frame': { load: () => require('./processors/frame'), concurrency: () => env.CONCURRENCY_FRAME, tps: () => env.FRAME_TPS, needs: ['image'] },
  'mod-video-decide': { load: () => require('./processors/videoDecide'), concurrency: () => env.CONCURRENCY_DECIDE, needs: [] },
  maintenance: { load: () => require('./processors/maintenance'), concurrency: () => 1, needs: [] },
  // Web push cho tin vừa được duyệt (8.2 bước 4). Compose đặt chung với worker-text
  notify: { load: () => require('./processors/notify'), concurrency: () => env.CONCURRENCY_NOTIFY, needs: ['push'] },
};

const needsOf = (queues) => new Set(queues.flatMap((q) => PROCESSORS[q].needs));

const assertNoMockInProd = (needs) => {
  // Không bao giờ vô tình chạy thật bằng Mock (DESIGN 9.6)
  const used = [
    ...(needs.has('text') ? [env.MOD_TEXT_PRIMARY, env.MOD_TEXT_FALLBACK] : []),
    ...(needs.has('image') ? [env.MOD_IMAGE_PRIMARY, env.MOD_IMAGE_FALLBACK] : []),
  ];
  if (env.isProd && used.includes('mock') && !env.ALLOW_MOCK_IN_PROD) {
    throw new Error('NODE_ENV=production nhưng đang dùng provider mock. Đặt ALLOW_MOCK_IN_PROD=1 nếu chỉ để load test');
  }
};

/**
 * @param {{ queues?: string[] }} [opts]
 * @returns {Promise<{ close: () => Promise<void>, workers: Worker[], ctx: object }>}
 */
const startWorker = async ({ queues = env.WORKER_QUEUES } = {}) => {
  const unknown = queues.filter((q) => !PROCESSORS[q]);
  if (unknown.length) throw new Error(`WORKER_QUEUES có queue chưa có processor: ${unknown.join(', ')}`);
  const needs = needsOf(queues);
  assertNoMockInProd(needs);
  if (queues.includes('mod-video')) assertSyntheticFramesSafe(env);
  // Cấu hình ngưỡng / luật sai → dừng ngay, không chạy với cấu hình nửa vời (9.7)
  const cfg = getModerationConfig();
  const providers = createProviders({ kinds: ['text', 'image'].filter((k) => needs.has(k)), cfg });

  if (mongoose.connection.readyState !== 1) await connectDB();

  const redis = createRedis(env.REDIS_URL, { name: 'worker' });
  const queueConn = createRedis(env.REDIS_QUEUE_URL, { name: 'worker-producer' });
  await Promise.all([waitReady(redis), waitReady(queueConn)]);

  const workerId = `${os.hostname()}:${process.pid}`;
  const connections = [];
  const blocking = (name) => {
    // BullMQ worker / flow cần kết nối với maxRetriesPerRequest: null
    const c = new Redis(env.REDIS_QUEUE_URL, { maxRetriesPerRequest: null, connectionName: `chatshield:${name}` });
    connections.push(c);
    return c;
  };

  const ctx = {
    redis,
    emitter: createEmitter(redis),
    queues: createQueues(queueConn),
    cfg,
    providers,
    ruleStore: null,
    flow: needs.has('flow') ? new FlowProducer({ connection: blocking('worker-flow') }) : null,
    workerId,
  };
  if (needs.has('push') && !require('../config/webPush').initWebPush()) {
    logger.warn('Chưa cấu hình VAPID key: queue notify chạy nhưng không gửi push');
  }
  if (needs.has('rules')) {
    ctx.ruleStore = createRuleStore();
    await ctx.ruleStore.start();
  }
  const stopReporter = Object.keys(providers).length ? startBreakerReporter(redis, providers, workerId) : () => {};
  // Mock đọc `mock:control` để load test bật / tắt sự cố lúc đang chạy (S5, S6, S9). Provider thật không đọc
  const usesMock = Object.values(providers).some((pair) => [pair.primary, pair.fallback].some((p) => p?.name === 'mock'));
  const stopMockControl = usesMock ? startMockControl(redis) : () => {};

  const workers = queues.map((name) => {
    const def = PROCESSORS[name];
    const processor = def.load();
    const tps = def.tps?.() ?? 0;
    const queueCtx = {
      ...ctx,
      // 429: làm chậm CẢ queue theo Retry-After (chỉ có tác dụng khi queue có limiter), 9.4.2
      onRateLimited: tps > 0 ? (ms) => ctx.queues.get(name).rateLimit(ms).catch(() => {}) : undefined,
    };
    const worker = new Worker(name, (job, token) => processor(queueCtx, job, token), {
      connection: blocking(`worker:${name}`),
      concurrency: def.concurrency(),
      lockDuration: def.lockMs ?? env.BULL_LOCK_MS,
      stalledInterval: env.BULL_STALLED_MS,
      ...(tps > 0 ? { limiter: { max: tps, duration: 1000 } } : {}),
    });
    worker.on('failed', (job, err) =>
      logger.warn({ queue: name, jobId: job?.id, attempts: job?.attemptsMade, err: err.message }, 'Job lỗi')
    );
    worker.on('error', (err) => logger.error({ queue: name, err: err.message }, 'Worker lỗi'));
    return worker;
  });
  await Promise.all(workers.map((w) => w.waitUntilReady()));

  if (queues.includes('maintenance')) {
    const { SCHEDULES } = require('./processors/maintenance');
    const q = ctx.queues.get('maintenance');
    for (const s of SCHEDULES) await q.upsertJobScheduler(s.id, { every: s.every() }, { name: s.id, opts: { attempts: 1 } });
  }
  logger.info({ queues, workerId }, 'Worker đang chạy');

  const close = async () => {
    await Promise.allSettled(workers.map((w) => w.close()));
    stopReporter();
    stopMockControl();
    ctx.ruleStore?.stop();
    await Promise.allSettled([ctx.flow?.close(), ctx.queues.close()]);
    await Promise.allSettled([...connections, redis, queueConn].map((c) => c.quit()));
  };
  return { close, workers, ctx };
};

if (require.main === module) {
  startWorker()
    .then((w) => {
      const shutdown = async (signal) => {
        logger.info({ signal }, 'Đang tắt worker (chờ job đang chạy xong)');
        await w.close();
        await disconnectDB();
        process.exit(0);
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    })
    .catch((error) => {
      logger.fatal({ err: error.message, stack: error.stack }, 'Không khởi động được worker');
      process.exit(1);
    });
}

module.exports = { startWorker, PROCESSORS };
