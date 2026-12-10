// Producer BullMQ (DESIGN 13). Job chỉ mang id: worker đọc nội dung từ MongoDB / S3.
const { Queue } = require('bullmq');
const env = require('../config/env');

const QUEUE_NAMES = Object.freeze({
  text: 'mod-text',
  image: 'mod-image',
  video: 'mod-video',
  frame: 'mod-frame',
  videoDecide: 'mod-video-decide',
  notify: 'notify',
  maintenance: 'maintenance',
});

// DESIGN 13.2. Giữ ngắn: 300k job khung hình xong mà giữ lại thì đầy Redis
const DEFAULT_JOB_OPTIONS = Object.freeze({
  removeOnComplete: { age: 3600, count: 1000 },
  removeOnFail: { age: 7 * 24 * 3600 },
  attempts: 3,
  backoff: { type: 'exponential', delay: env.JOB_BACKOFF_MS },
});

// DESIGN 13.1: video-prepare ngốn CPU (ffmpeg) nên ít lượt hơn, backoff dài hơn
const OPTIONS_BY_TYPE = {
  video: { attempts: 2, backoff: { type: 'exponential', delay: Math.max(env.JOB_BACKOFF_MS, 5000) } },
};

/**
 * jobId xác định trước nên đẩy trùng không sinh job thứ 2.
 * Dùng '-' thay cho ':' của bản thiết kế đầu: BullMQ không cho ':' trong custom jobId
 * (hiện chỉ lọt qua nhờ một nhánh tương thích ngược sắp bị gỡ).
 */
const moderationJobId = (type, messageId, attempt) => `${type}-${messageId}-${attempt}`;

/**
 * @param {import('ioredis').Redis} connection  phía API: kết nối failFast (Redis sập thì add() lỗi ngay)
 */
const createQueues = (connection) => {
  const queues = new Map();
  const get = (name) => {
    if (!queues.has(name)) {
      queues.set(name, new Queue(name, { connection, defaultJobOptions: DEFAULT_JOB_OPTIONS }));
    }
    return queues.get(name);
  };

  const enqueueModeration = (type, messageId, attempt, extra = {}) => {
    const name = QUEUE_NAMES[type];
    if (!name) throw new Error(`Không có queue kiểm duyệt cho type "${type}"`);
    const id = String(messageId);
    return get(name).add(type, { messageId: id, attempt, ...extra }, { ...OPTIONS_BY_TYPE[type], jobId: moderationJobId(type, id, attempt) });
  };

  const close = () => Promise.allSettled([...queues.values()].map((q) => q.close()));

  return { get, enqueueModeration, close };
};

module.exports = { createQueues, moderationJobId, QUEUE_NAMES, DEFAULT_JOB_OPTIONS };
