#!/usr/bin/env node
// Runner load test (DESIGN 18.2). Chạy các kịch bản trên stack Docker riêng `chatshield-lt` với MockProvider.
//
//   npm run loadtest -- S1 S2            chạy các kịch bản đã chọn (mặc định: tất cả theo thứ tự bên dưới)
//   npm run loadtest -- all --build      build lại image backend trước (lần đầu, hoặc sau khi sửa code)
//   npm run loadtest -- S1 --quick       số lượng chia 10, để thử nhanh kịch bản
//   npm run loadtest -- S1 --full        thêm lượt S1 với 10.000 video (8 worker-frame)
//   npm run loadtest -- S1 --steps=4,8   chỉ chạy vài mức worker-frame của S1 / S2
//   npm run loadtest -- S1 --disk-storage  đối chứng: storage ghi xuống đĩa thay vì RAM (tmpfs)
//   npm run loadtest -- --down           tắt và xoá stack load test (kể cả volume)
//
// Kết quả: scripts/loadtest/out/<lần chạy>/<kịch bản>/{summary.json, samples.csv, messages.csv}.
// Sau đó `npm run loadtest:report -- <thư mục lần chạy>` sinh docs/LOADTEST.md và biểu đồ.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const lib = require('./lib');
const { Tracker, makeBaseVideo, uniqueVariant, runMedia, runTexts } = require('./producer');
const { startMonitor } = require('./monitor');

const { sleep, percentile, round } = lib;
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const QUICK = flag('quick');
// --disk-storage: đối chứng, storage ghi xuống đĩa thay vì RAM; tên kịch bản thêm hậu tố -disk
const DISK = flag('disk-storage');
if (DISK) process.env.LT_STORAGE = 'disk';
const n = (x) => (QUICK ? Math.max(10, Math.round(x / 10)) : x);

const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 13);
const RUN_DIR = path.join(lib.OUT_DIR, `${stamp}${QUICK ? '-quick' : ''}${DISK ? '-disk' : ''}`);
const log = (...a) => console.log(`[${new Date().toLocaleTimeString('vi-VN')}]`, ...a);

// ===== Tổng hợp phía server (MongoDB + queue) =====

const serverSummary = async (rows) => {
  const { models: m, queues } = await lib.connect();
  const byTypeStatus = await m.Message.aggregate([{ $group: { _id: { type: '$type', status: '$moderation.status' }, n: { $sum: 1 } } }]);
  const messages = {};
  for (const x of byTypeStatus) {
    messages[x._id.type] ??= {};
    messages[x._id.type][x._id.status] = x.n;
  }

  // Thống kê video: mỗi tin một kết quả tổng (kind 'video') cho mỗi lượt chạy
  const [video] = await m.Message.aggregate([
    { $match: { type: 'video' } },
    { $unwind: '$moderation.results' },
    { $match: { 'moderation.results.kind': 'video', 'moderation.results.stats': { $ne: null } } },
    {
      $group: {
        _id: null,
        videos: { $sum: 1 },
        framesExtracted: { $sum: '$moderation.results.stats.framesExtracted' },
        framesDeduped: { $sum: '$moderation.results.stats.framesDeduped' },
        framesChecked: { $sum: '$moderation.results.stats.framesChecked' },
        framesSkippedEarlyStop: { $sum: '$moderation.results.stats.framesSkippedEarlyStop' },
        framesFailed: { $sum: '$moderation.results.stats.framesFailed' },
      },
    },
  ]);
  const hashHits = await m.Message.countDocuments({ 'moderation.results': { $elemMatch: { provider: 'hash', tier: 1 } } });

  // Chỉ đếm lần gọi của tin thuộc lượt này: job hậu kiểm của lượt trước còn đang chạy lúc xoá dữ liệu vẫn ghi
  // provider_calls sau đó (vd S6 từng thấy 39 lần gọi "thành công" của S5 dù cả hai provider đang sập)
  const calls = await m.ProviderCall.aggregate([
    { $lookup: { from: m.Message.collection.collectionName, localField: 'messageId', foreignField: '_id', as: 'msg', pipeline: [{ $project: { _id: 1 } }] } },
    { $match: { 'msg.0': { $exists: true } } },
    { $group: { _id: { kind: '$kind', fb: '$isFallback', ok: '$ok' }, n: { $sum: 1 } } },
  ]);
  const providerCalls = {};
  for (const c of calls) {
    const k = c._id.kind;
    providerCalls[k] ??= { ok: 0, fallbackOk: 0, failed: 0 };
    if (!c._id.ok) providerCalls[k].failed += c.n;
    else if (c._id.fb) providerCalls[k].fallbackOk += c.n;
    else providerCalls[k].ok += c.n;
  }

  // Độ trễ từ lúc tạo tin tới lần chuyển trạng thái cuối (phần tử cuối của history), theo loại tin
  const lat = await m.Message.aggregate([
    { $match: { 'moderation.status': { $ne: 'pending' } } },
    { $project: { type: 1, created: '$createdAt', last: { $last: '$moderation.history.at' } } },
  ]);
  const latency = {};
  let first = Infinity;
  let lastAt = 0;
  for (const x of lat) {
    (latency[x.type] ??= []).push(x.last - x.created);
    first = Math.min(first, +x.created);
    lastAt = Math.max(lastAt, +x.last);
  }
  const decisionLatencyMs = Object.fromEntries(
    Object.entries(latency).map(([k, xs]) => [k, { n: xs.length, p50: percentile(xs, 50), p95: percentile(xs, 95), max: Math.max(...xs) }])
  );

  // Thời gian bước video-prepare: job mod-video đã xong (BullMQ giữ tối đa 1000 job xong gần nhất, 1 giờ)
  const done = await queues.get('mod-video').getJobs(['completed'], 0, 999);
  const prepJobs = done.filter((j) => j.finishedOn && j.processedOn && j.returnvalue?.status === 'scanning');
  const prep = prepJobs.map((j) => j.finishedOn - j.processedOn);
  const prepareMs = prep.length ? { n: prep.length, p50: percentile(prep, 50), p95: percentile(prep, 95), max: Math.max(...prep) } : null;
  // Từng bước của prepare (videoPrepare trả `timings`): chỉ ra bước nào là nút thắt
  const prepareSteps = {};
  for (const step of ['download', 'extract', 'dedupe', 'upload', 'flow']) {
    const v = prepJobs.map((j) => j.returnvalue.timings?.[step]).filter((x) => typeof x === 'number');
    if (v.length) prepareSteps[step] = { p50: percentile(v, 50), p95: percentile(v, 95) };
  }

  // Throughput khung hình từ mẫu của monitor: trung bình ở 80% giữa của khoảng có gọi provider
  const active = rows.filter((r) => r.calls_frame > 0);
  let frameThroughput = null;
  if (active.length >= 5) {
    const t0 = active[0].t;
    const t1 = active.at(-1).t;
    const mid = rows.filter((r) => r.t >= t0 + (t1 - t0) * 0.1 && r.t <= t0 + (t1 - t0) * 0.9);
    const span = mid.length > 1 ? mid.at(-1).t - mid[0].t : 0;
    const total = active.reduce((s, r) => s + r.calls_frame, 0);
    frameThroughput = {
      steadyPerSec: span > 0 ? round(mid.slice(1).reduce((s, r) => s + r.calls_frame, 0) / span) : null,
      overallPerSec: round(total / Math.max(1, t1 - t0)),
      activeSec: round(t1 - t0),
      calls: total,
    };
  }
  const peak = (col) => rows.reduce((mx, r) => Math.max(mx, r[col] ?? 0), 0);

  return {
    messages,
    video: video ? { ...video, _id: undefined, hashHits } : { hashHits },
    providerCalls,
    decisionLatencyMs,
    makespanSec: Number.isFinite(first) ? round((lastAt - first) / 1000) : null,
    prepareMs,
    prepareSteps,
    frameThroughput,
    peaks: { frameQueue: peak('q_frame_wait'), videoQueue: peak('q_video_wait'), textQueue: peak('q_text_wait'), review: peak('st_review'), postcheckPending: peak('pc_pending') },
  };
};

const writeCsv = (file, rows) => {
  if (!rows.length) return fs.writeFileSync(file, '');
  const cols = Object.keys(rows[0]);
  return fs.writeFileSync(file, [cols.join(','), ...rows.map((r) => cols.map((c) => r[c] ?? '').join(','))].join('\n'));
};

/**
 * Một lượt đo: xoá dữ liệu cũ → tạo user + phòng → mở socket (vào sẵn phòng) → monitor + tải → chờ mọi tin có
 * trạng thái cuối → tổng hợp. `body` nhận { pairs, textPairs, tracker, t0 } và tự gửi tin.
 */
const session = async (baseName, { pairs: nPairs = 0, textPairs: nText = 0, config: cfg = {}, drainMs = 600000 }, body) => {
  const name = DISK ? `${baseName}-disk` : baseName;
  const config = { ...cfg, storage: DISK ? 'disk' : 'tmpfs' };
  log(`▶ ${name}: chuẩn bị ${nPairs} cặp media + ${nText} cặp text`);
  const dir = path.join(RUN_DIR, name);
  fs.mkdirSync(dir, { recursive: true });
  await lib.resetData();
  const tag = crypto.randomBytes(3).toString('hex');
  const users = await lib.createUsers((nPairs + nText) * 2, tag);
  const all = await lib.createPairs(users);
  const pairs = all.slice(0, nPairs);
  const textPairs = all.slice(nPairs);
  await lib.connectAll(all);
  const t0 = Date.now();
  const tracker = new Tracker(t0);
  for (const u of users) tracker.attach(u.socket);
  const monitor = await startMonitor({ file: path.join(dir, 'samples.csv'), t0 });
  log(`  ${users.length} socket đã kết nối, bắt đầu gửi`);
  let extra = {};
  let rows;
  try {
    extra = (await body({ pairs, textPairs, tracker, t0, users })) ?? {};
    await tracker.drain(drainMs);
    await sleep(3000); // new_message tới muộn
  } finally {
    rows = await monitor.stop();
    lib.closeAll(users);
  }
  const summary = {
    name,
    at: new Date(t0).toISOString(),
    durationSec: round((Date.now() - t0) / 1000),
    sockets: users.length,
    config,
    producer: tracker.summary(),
    server: await serverSummary(rows),
    ...extra,
  };
  fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify(summary, null, 2));
  writeCsv(path.join(dir, 'messages.csv'), tracker.rows());
  const p = summary.producer;
  log(
    `  ✔ ${name}: ${p.sent} tin ${JSON.stringify(p.byStatus)} trong ${summary.durationSec} s; ` +
      `khung/giây ${summary.server.frameThroughput?.steadyPerSec ?? '-'}; giao 2 lần ${p.delivery.duplicates}, ` +
      `lọt tin chưa duyệt ${p.delivery.deliveredNotApproved}, thiếu ${p.delivery.missing}`
  );
  return summary;
};

let baseVideo = null;
const getBase = async () => {
  baseVideo ??= await makeBaseVideo();
  return baseVideo;
};

/** Tên file video: ~blockRatio số video có một khung vi phạm ở giây ngẫu nhiên (MockProvider đọc marker) */
const videoName = (blockRatio, frames) => (i) => {
  const r = (i * 2654435761) % 1000; // tất định, rải đều
  return r < blockRatio * 1000 ? `lt-${i}-block-violence@${r % frames}.mp4` : `lt-${i}.mp4`;
};

const progress = (label) => {
  let last = 0;
  return (done, total) => {
    if (Date.now() - last > 10000 || done === total) {
      last = Date.now();
      log(`  ${label}: ${done}/${total}`);
    }
  };
};

// ===== Kịch bản =====

const FRAMES = 10;
// --steps=4,8 để chạy lại vài mức worker-frame của S1 / S2
const stepsArg = args.find((a) => a.startsWith('--steps='));
const WORKER_STEPS = stepsArg ? stepsArg.slice(8).split(',').map(Number) : [1, 2, 4, 8];
// Bước prepare (tải file, dHash 10 khung, upload 11 object, tạo flow) mất ~0,4 s/video với storage trong RAM.
// 4 worker-video × 8 job = ~80 video/giây, đủ nuôi 8 worker-frame (8 × 20 job / 0,3 s ≈ 530 khung/giây)
// để S1 đo tầng khung chứ không phải tầng prepare.
const PREP = { videoWorkers: 4, concurrency: '8' };
const synth = (extra = {}) => ({ LT_FRAME_TPS: '0', LT_SYNTHETIC_FRAMES: String(FRAMES), LT_CONCURRENCY_VIDEO: PREP.concurrency, ...extra });

/** S0: trần PUT / GET của object storage (RustFS) — giải thích trần của đường video ở S1 */
const S0 = async () => {
  const { benchStorage } = require('./storageBench');
  await lib.stackUp({ apis: 1, frameWorkers: 1, videoWorkers: 1, env: { LT_FRAME_TPS: '0' } });
  log('▶ S0-storage');
  const result = await benchStorage();
  const dir = path.join(RUN_DIR, DISK ? 'S0-storage-disk' : 'S0-storage');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'storage.json'), JSON.stringify({ scenario: DISK ? 'S0-storage-disk' : 'S0-storage', storage: DISK ? 'disk' : 'tmpfs', at: new Date().toISOString(), ...result }, null, 2));
  for (const r of result.rows) log(`  song song ${r.concurrency}: PUT ${r.put.opsPerSec}/s (p95 ${r.put.p95} ms), GET ${r.get.opsPerSec}/s (p95 ${r.get.p95} ms)`);
  return [result];
};

/** S1 (+ S3 khi có tải): throughput khung hình theo số worker-frame, không giới hạn TPS */
const S1 = async () => {
  const out = [];
  const steps = WORKER_STEPS.map((w) => ({ w, videos: n(2000) }));
  if (flag('full')) steps.push({ w: 8, videos: 10000, full: true });
  for (const { w, videos, full } of steps) {
    await lib.stackUp({ apis: 2, frameWorkers: w, videoWorkers: PREP.videoWorkers, env: synth() }); // eslint-disable-line no-await-in-loop
    const base = await getBase(); // eslint-disable-line no-await-in-loop
    out.push(
      // eslint-disable-next-line no-await-in-loop
      await session(full ? 'S1-full-w8' : `S1-w${w}`, { pairs: 150, textPairs: 5, config: { frameWorkers: w, videoWorkers: PREP.videoWorkers, concurrencyVideo: Number(PREP.concurrency), videos, frames: FRAMES, blockRatio: 0.1, textRate: 5, frameTps: 0 } }, async ({ pairs, textPairs, tracker }) => {
        let videosDone = false;
        const texts = runTexts({ pairs: textPairs, tracker, ratePerSec: 5, until: () => videosDone });
        await runMedia({ pairs, tracker, total: videos, nameFor: videoName(0.1, FRAMES), bytesFor: () => uniqueVariant(base), onProgress: progress('video') });
        videosDone = true;
        await texts;
      })
    );
  }
  return out;
};

/** S2: như S1 nhưng FRAME_TPS=50 (giả lập quota Rekognition) */
const S2 = async () => {
  const out = [];
  for (const w of WORKER_STEPS) {
    await lib.stackUp({ apis: 2, frameWorkers: w, videoWorkers: PREP.videoWorkers, env: synth({ LT_FRAME_TPS: '50' }) }); // eslint-disable-line no-await-in-loop
    const base = await getBase(); // eslint-disable-line no-await-in-loop
    const videos = n(600);
    // eslint-disable-next-line no-await-in-loop
    out.push(await session(`S2-w${w}`, { pairs: 150, config: { frameWorkers: w, videos, frames: FRAMES, blockRatio: 0.1, frameTps: 50 } }, ({ pairs, tracker }) =>
      runMedia({ pairs, tracker, total: videos, nameFor: videoName(0.1, FRAMES), bytesFor: () => uniqueVariant(base), onProgress: progress('video') })
    ));
  }
  return out;
};

/** S3 (mốc so sánh): độ trễ text khi hệ thống rảnh. Phần "khi có tải" nằm trong các lượt S1 */
const S3 = async () => {
  await lib.stackUp({ apis: 2, frameWorkers: 1, videoWorkers: 2, env: { LT_FRAME_TPS: '0' } });
  return [
    await session('S3-idle', { textPairs: 5, config: { textRate: 5, texts: n(300) } }, ({ textPairs, tracker }) => runTexts({ pairs: textPairs, tracker, ratePerSec: 5, count: n(300) })),
  ];
};

/** S4: nhiều lần gửi nhưng ít file khác nhau → tầng 1 (SHA-256) cắt việc */
const S4 = async () => {
  await lib.stackUp({ apis: 2, frameWorkers: 4, videoWorkers: PREP.videoWorkers, env: synth() });
  const base = await getBase();
  const files = Array.from({ length: 50 }, () => uniqueVariant(base));
  const sends = n(3000);
  return [
    await session('S4', { pairs: 150, config: { frameWorkers: 4, sends, distinctFiles: files.length, frames: FRAMES } }, ({ pairs, tracker }) =>
      runMedia({ pairs, tracker, total: sends, nameFor: (i) => `lt-share-${i % files.length}.mp4`, bytesFor: (i) => files[i % files.length], onProgress: progress('video') })
    ),
  ];
};

/** S5: provider chính sập giữa chừng (t = 20 s → 80 s) khi đang có video + text */
const S5 = async () => {
  await lib.stackUp({ apis: 2, frameWorkers: 4, videoWorkers: PREP.videoWorkers, env: synth() });
  const base = await getBase();
  const videos = n(2500);
  const outage = { fromSec: 20, toSec: 80 };
  return [
    await session('S5', { pairs: 150, textPairs: 5, config: { frameWorkers: 4, videos, textRate: 5, outage } }, async ({ pairs, textPairs, tracker }) => {
      let videosDone = false;
      const timeline = (async () => {
        await sleep(outage.fromSec * 1000);
        await lib.setMockControl({ primaryDown: true });
        log('  ⚡ provider chính sập (mock:control primaryDown)');
        await sleep((outage.toSec - outage.fromSec) * 1000);
        await lib.setMockControl(null);
        log('  ✔ provider chính hoạt động lại');
      })();
      const texts = runTexts({ pairs: textPairs, tracker, ratePerSec: 5, until: () => videosDone });
      await runMedia({ pairs, tracker, total: videos, nameFor: videoName(0.1, FRAMES), bytesFor: () => uniqueVariant(base), onProgress: progress('video') });
      videosDone = true;
      await Promise.all([texts, timeline]);
    }),
  ];
};

/** S6: cả hai provider sập suốt lượt đo → mọi tin vào review, không tin nào tự được duyệt (fail-closed, I2) */
const S6 = async () => {
  await lib.stackUp({ apis: 2, frameWorkers: 2, videoWorkers: PREP.videoWorkers, env: synth() });
  const base = await getBase();
  const texts = n(300);
  const videos = n(60);
  try {
    return [
      await session('S6', { pairs: 20, textPairs: 5, config: { texts, videos, control: { primaryDown: true, fallbackDown: true } } }, async ({ pairs, textPairs, tracker }) => {
        await lib.setMockControl({ primaryDown: true, fallbackDown: true });
        await sleep(2000); // worker đọc mock:control mỗi giây
        await Promise.all([
          runTexts({ pairs: textPairs, tracker, ratePerSec: 20, count: texts }),
          runMedia({ pairs, tracker, total: videos, nameFor: (i) => `lt-${i}.mp4`, bytesFor: () => uniqueVariant(base) }),
        ]);
      }),
    ];
  } finally {
    await lib.setMockControl(null);
    // Breaker nằm trong RAM từng worker và còn mở ~30 giây sau sự cố: khởi động lại worker để kịch bản sau
    // (S7) không bắt đầu với breaker đang mở (khung bị fail-closed sang review dù provider đã sống lại)
    lib.compose(['restart', 'worker-text', 'worker-image', 'worker-frame', 'worker-video'], { quiet: true });
  }
};

/** S7: docker kill một worker-frame giữa chừng → 0 tin giao 2 lần, 0 tin mất */
const S7 = async () => {
  await lib.stackUp({ apis: 2, frameWorkers: 4, videoWorkers: PREP.videoWorkers, env: synth() });
  const base = await getBase();
  const videos = n(2000);
  const killAtSec = 25;
  let killed = null;
  const result = await session('S7', { pairs: 150, config: { frameWorkers: 4, videos, killAtSec } }, async ({ pairs, tracker }) => {
    const killer = (async () => {
      await sleep(killAtSec * 1000);
      [, killed] = lib.containersOf('worker-frame');
      lib.docker(['kill', killed]);
      log(`  ☠ docker kill ${killed}`);
    })();
    await runMedia({ pairs, tracker, total: videos, nameFor: videoName(0.1, FRAMES), bytesFor: () => uniqueVariant(base), onProgress: progress('video') });
    await killer;
    return { killed };
  });
  return [result];
};

/** S8: 3 instance API, 2.000 socket; tin và "đang nhập…" tới đúng người nhận dù khác instance */
const S8 = async () => {
  await lib.stackUp({ apis: 3, frameWorkers: 1, videoWorkers: 1, env: { LT_FRAME_TPS: '0' } });
  const pairsN = n(1000);
  const texts = pairsN * 3;
  return [
    await session('S8', { textPairs: pairsN, config: { apis: 3, sockets: pairsN * 2, texts, textRate: 100 } }, async ({ textPairs, tracker }) => {
      for (const p of textPairs) p.a.socket.emit('typing', { conversationId: p.conversationId, isTyping: true });
      await runTexts({ pairs: textPairs, tracker, ratePerSec: 100, count: texts });
    }),
  ];
};

/** S9: provider text chính sập 3 phút rồi hoạt động lại; recheck / postcheck tự rút hàng chờ */
const S9 = async () => {
  await lib.stackUp({ apis: 2, frameWorkers: 1, videoWorkers: 1, env: { LT_FRAME_TPS: '0', LT_RECHECK_EVERY_MS: '20000' } });
  // Sập 3 phút (--quick: 30 giây), rồi đo tiếp 2 phút (--quick: 40 giây) cho hàng chờ rút
  const outage = QUICK ? { fromSec: 10, toSec: 40 } : { fromSec: 60, toSec: 240 };
  const totalSec = outage.toSec + (QUICK ? 40 : 120);
  // 30% tin có từ trong watchlist ("bắn", "đánh"…): dự phòng nói "an toàn" vẫn phải chờ provider chính (9.4.4)
  const WATCH = ['tối qua tao bắn rank cả đêm', 'mai đánh cầu lông không mày', 'trận này đập nó tơi bời luôn'];
  const textFor = (i) => (i % 10 < 3 ? `${WATCH[i % WATCH.length]} ${i}` : `lt text ${i} ${crypto.randomBytes(4).toString('hex')}`);
  return [
    await session('S9', { textPairs: 10, config: { textRate: 5, durationSec: totalSec, outage, watchRatio: 0.3, recheckEveryMs: 20000 } }, async ({ textPairs, tracker, t0 }) => {
      const timeline = (async () => {
        await sleep(outage.fromSec * 1000);
        await lib.setMockControl({ primaryDown: true });
        log('  ⚡ provider text chính sập');
        await sleep((outage.toSec - outage.fromSec) * 1000);
        await lib.setMockControl(null);
        log('  ✔ provider text chính hoạt động lại');
      })();
      await runTexts({ pairs: textPairs, tracker, ratePerSec: 5, until: () => Date.now() - t0 > totalSec * 1000, textFor });
      await timeline;
      // Chờ recheck / postcheck rút hết hàng chờ (tối đa 4 phút)
      const { models } = await lib.connect();
      const end = Date.now() + 240000;
      let left;
      do {
        await sleep(5000); // eslint-disable-line no-await-in-loop
        // eslint-disable-next-line no-await-in-loop
        left = (await models.Message.countDocuments({ 'moderation.status': 'review' })) + (await models.Message.countDocuments({ 'moderation.postcheck.status': 'pending' }));
      } while (left > 0 && Date.now() < end);
      return { recoveredAtSec: round((Date.now() - t0) / 1000), leftInQueue: left };
    }),
  ];
};

/** S1b: chi phí thật của bước prepare (ffmpeg) với 200 video 10 giây 640×360, so với khung tổng hợp */
const S1b = async () => {
  const { makeVideo } = require('../../test/helpers/media');
  const count = n(200);
  const cacheDir = path.join(lib.OUT_DIR, 'videos-640x360-10s');
  fs.mkdirSync(cacheDir, { recursive: true });
  const files = [];
  await lib.pool(Array.from({ length: count }, (_, i) => i), 4, async (i) => {
    const f = path.join(cacheDir, `v${i}.mp4`);
    if (!fs.existsSync(f)) fs.writeFileSync(f, await makeVideo({ seconds: 10, width: 640, height: 360, seed: 1000 + i }));
    files[i] = fs.readFileSync(f);
  });
  await lib.stackUp({ apis: 2, frameWorkers: 4, videoWorkers: 1, env: { LT_FRAME_TPS: '0', LT_SYNTHETIC_FRAMES: '0', LT_CONCURRENCY_VIDEO: '2' } });
  return [
    await session('S1b-ffmpeg', { pairs: 50, config: { frameWorkers: 4, videoWorkers: 1, concurrencyVideo: 2, videos: count, video: '10 s, 640x360, MP4 H.264' } }, ({ pairs, tracker }) =>
      runMedia({ pairs, tracker, total: count, nameFor: (i) => `lt-real-${i}.mp4`, bytesFor: (i) => files[i], onProgress: progress('video') })
    ),
  ];
};

const SCENARIOS = { S0, S3, S1, S2, S4, S5, S6, S7, S8, S9, S1b };

const main = async () => {
  if (flag('down')) {
    lib.compose(['down', '-v', '--remove-orphans']);
    return;
  }
  const picked = args.filter((a) => !a.startsWith('--'));
  const names = !picked.length || picked.includes('all') ? Object.keys(SCENARIOS) : picked;
  const unknown = names.filter((x) => !SCENARIOS[x]);
  if (unknown.length) throw new Error(`Không có kịch bản: ${unknown.join(', ')}. Có: ${Object.keys(SCENARIOS).join(', ')}`);

  fs.mkdirSync(RUN_DIR, { recursive: true });
  log(`Kết quả ghi vào ${RUN_DIR}`);
  if (flag('build')) lib.compose(['build', 'api', 'nginx']);
  for (const name of names) {
    try {
      await SCENARIOS[name](); // eslint-disable-line no-await-in-loop
    } catch (error) {
      log(`✖ ${name} lỗi: ${error.stack}`);
      fs.writeFileSync(path.join(RUN_DIR, `${name}.error.txt`), String(error.stack));
    }
  }
  log(`Xong. Sinh báo cáo: npm run loadtest:report -- "${RUN_DIR}"`);
};

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => lib.disconnect().catch(() => {}));
