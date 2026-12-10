// Monitor của load test (DESIGN 18.3): mỗi giây lấy một mẫu từ stack load test rồi ghi một dòng CSV.
//   - độ dài từng queue BullMQ (đang chờ = waiting + prioritized + delayed; đang chạy = active)
//   - số lần gọi provider trong giây vừa qua, theo loại (text / image / frame), dự phòng, lỗi (provider_calls)
//   - số tin theo trạng thái kiểm duyệt, số tin hậu kiểm theo trạng thái
//   - số worker đang báo breaker MỞ của provider chính (key breaker:<kind>:primary:*)
//   - giá trị mock:control (sự cố đang được giả lập)
// provider_calls có index theo `at` (TTL) nên đếm theo khoảng thời gian rẻ. Dữ liệu của lần chạy trước đã
// bị resetData() xoá nên đếm trên cả collection là đếm của lần chạy này.
const fs = require('node:fs');
const { connect, MOD_QUEUES, sleep } = require('./lib');

const QUEUES = [...MOD_QUEUES, 'maintenance'];
const short = (q) => q.replace('mod-', '').replace('video-decide', 'decide');

const COLUMNS = [
  't',
  ...QUEUES.flatMap((q) => [`q_${short(q)}_wait`, `q_${short(q)}_active`]),
  'calls_text',
  'calls_image',
  'calls_frame',
  'calls_fallback',
  'calls_failed',
  'st_pending',
  'st_approved',
  'st_blocked',
  'st_review',
  'st_error',
  'pc_pending',
  'pc_clean',
  'pc_flagged',
  'brk_text_open',
  'brk_image_open',
  'ctl',
];

const breakerOpen = async (redis) => {
  const out = { text: 0, image: 0 };
  let cursor = '0';
  const keys = [];
  do {
    const [next, batch] = await redis.scan(cursor, 'MATCH', 'breaker:*:primary:*', 'COUNT', 500); // eslint-disable-line no-await-in-loop
    keys.push(...batch);
    cursor = next;
  } while (cursor !== '0');
  if (!keys.length) return out;
  const values = await redis.mget(...keys);
  keys.forEach((k, i) => {
    const kind = k.split(':')[1];
    try {
      if (JSON.parse(values[i]).state !== 'closed' && kind in out) out[kind] += 1;
    } catch {
      // key vừa hết hạn
    }
  });
  return out;
};

/**
 * @returns {{ stop: () => Promise<object[]>, rows: object[] }} stop() trả mọi mẫu đã lấy
 */
const startMonitor = async ({ file, t0 = Date.now(), everyMs = 1000 }) => {
  const { redis, queues, models } = await connect();
  const rows = [];
  const out = fs.createWriteStream(file);
  out.write(`${COLUMNS.join(',')}\n`);
  let last = new Date(t0);
  let stopped = false;

  const sample = async () => {
    const now = new Date();
    const row = { t: Math.round((now - t0) / 100) / 10 };
    const counts = await Promise.all(QUEUES.map((q) => queues.get(q).getJobCounts('waiting', 'prioritized', 'delayed', 'active')));
    QUEUES.forEach((q, i) => {
      const c = counts[i];
      row[`q_${short(q)}_wait`] = (c.waiting ?? 0) + (c.prioritized ?? 0) + (c.delayed ?? 0);
      row[`q_${short(q)}_active`] = c.active ?? 0;
    });

    const [calls, statuses, postchecks, brk, ctl] = await Promise.all([
      models.ProviderCall.aggregate([
        { $match: { at: { $gt: last, $lte: now } } },
        { $group: { _id: { kind: '$kind', fb: '$isFallback', ok: '$ok' }, n: { $sum: 1 } } },
      ]),
      models.Message.aggregate([{ $group: { _id: '$moderation.status', n: { $sum: 1 } } }]),
      models.Message.aggregate([{ $match: { 'moderation.postcheck.status': { $ne: null } } }, { $group: { _id: '$moderation.postcheck.status', n: { $sum: 1 } } }]),
      breakerOpen(redis),
      redis.get('mock:control'),
    ]);
    last = now;
    for (const k of ['text', 'image', 'frame']) row[`calls_${k}`] = 0;
    row.calls_fallback = 0;
    row.calls_failed = 0;
    for (const c of calls) {
      if (c._id.ok) row[`calls_${c._id.kind}`] += c.n;
      if (c._id.ok && c._id.fb) row.calls_fallback += c.n;
      if (!c._id.ok) row.calls_failed += c.n;
    }
    for (const s of ['pending', 'approved', 'blocked', 'review', 'error']) row[`st_${s}`] = statuses.find((x) => x._id === s)?.n ?? 0;
    for (const s of ['pending', 'clean', 'flagged']) row[`pc_${s}`] = postchecks.find((x) => x._id === s)?.n ?? 0;
    row.brk_text_open = brk.text;
    row.brk_image_open = brk.image;
    row.ctl = ctl ? `"${ctl.replace(/"/g, "'")}"` : '';
    rows.push(row);
    out.write(`${COLUMNS.map((c) => row[c]).join(',')}\n`);
  };

  const loop = (async () => {
    while (!stopped) {
      const started = Date.now();
      try {
        await sample(); // eslint-disable-line no-await-in-loop
      } catch (error) {
        console.warn(`[monitor] lỗi lấy mẫu: ${error.message}`);
      }
      await sleep(Math.max(0, everyMs - (Date.now() - started))); // eslint-disable-line no-await-in-loop
    }
  })();

  return {
    rows,
    stop: async () => {
      stopped = true;
      await loop;
      await new Promise((r) => out.end(r));
      return rows;
    },
  };
};

module.exports = { startMonitor, COLUMNS };
