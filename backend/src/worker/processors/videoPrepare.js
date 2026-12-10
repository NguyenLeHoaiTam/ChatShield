// mod-video / video-prepare (DESIGN 9.4.3):
//   1. tải file → tmp (stream + SHA-256), sniff → tầng 1 (MediaHash)
//   2. ffprobe: thời lượng ≤ giới hạn, có luồng hình, giải mã được. Sai → error KHÔNG retry (Q12)
//   3. ffmpeg 1 khung/giây (+ khung cuối) → khung đầu làm thumbnail
//   4. bỏ khung gần trùng khung trước (dHash, Hamming ≤ 4)
//   5. upload khung lên S3 (worker-frame ở máy khác phải đọc được)
//   6. FlowProducer: cha video-decide, con là các job frame chạy song song
// Backpressure: mod-frame đang chờ > FRAME_BACKLOG_MAX → hoãn job này 10 giây.
// Load test: LOADTEST_SYNTHETIC_FRAMES=N thay bước 2–3 bằng N khung dựng sẵn (media/synthetic.js, chỉ với Mock).
const os = require('node:os');
const fs = require('node:fs/promises');
const path = require('node:path');
const { DelayedError } = require('bullmq');
const env = require('../../config/env');
const Message = require('../../models/Message');
const storage = require('../../services/storageService');
const hashCache = require('../../moderation/tier1/hashCache');
const { sniffFile } = require('../../moderation/media/sniff');
const { probe, extractFrames } = require('../../moderation/media/ffmpeg');
const { syntheticInfo, writeSyntheticFrames } = require('../../moderation/media/synthetic');
const { dhash, hamming } = require('../../moderation/media/dhash');
const { hashOutcome } = require('../../moderation/pipeline/image');
const { invalidMedia } = require('../../moderation/pipeline/outcome');
const { loadPending, applyOutcome } = require('./common');
const { DEFAULT_JOB_OPTIONS } = require('../../services/queueService');

const frameKeyPrefix = (messageId, attempt) => `frames/${messageId}/${attempt}/`;

// timings: thời gian từng bước (ms), trả trong returnvalue của job để đo (load test, dashboard của BullMQ)
const prepare = async (ctx, msg, { attempt, dir, started, timings }) => {
  const { cfg } = ctx;
  let mark = Date.now();
  const lap = (name) => {
    const now = Date.now();
    timings[name] = now - mark; // eslint-disable-line no-param-reassign
    mark = now;
  };
  const lim = cfg.limits;
  const thresholdsVersion = cfg.versions.thresholds;
  const input = path.join(dir, 'input');

  let dl;
  try {
    dl = await storage.downloadToFile(msg.media.key, input, lim.video.maxBytes);
  } catch (error) {
    if (error.code === 'FILE_MISSING') return invalidMedia('FILE_MISSING', 'File không còn trên hệ thống, hãy gửi lại', { kind: 'video', attempt, thresholdsVersion });
    if (error.code === 'TOO_LARGE') return invalidMedia('FILE_TOO_LARGE', 'Video vượt quá dung lượng cho phép', { kind: 'video', attempt, thresholdsVersion });
    throw error;
  }
  const base = { kind: 'video', attempt, contentHash: dl.sha256, thresholdsVersion };

  const sniffed = await sniffFile(input);
  if (!sniffed || !lim.video.mimeTypes.includes(sniffed.mime)) {
    return invalidMedia('UNSUPPORTED_FORMAT', 'Định dạng video không được hỗ trợ (chỉ MP4, WebM, MOV)', base);
  }
  const media = { mimeType: sniffed.mime, sha256: dl.sha256, size: dl.size };

  const hit = await hashCache.lookup(dl.sha256, thresholdsVersion);
  if (hit) return { ...hashOutcome(hit, base), media };
  lap('download');

  const synthetic = env.LOADTEST_SYNTHETIC_FRAMES;
  let info;
  try {
    info = synthetic > 0 ? syntheticInfo(synthetic) : await probe(input);
  } catch {
    return { ...invalidMedia('CORRUPT', 'Video bị hỏng, không đọc được', base), media };
  }
  if (!info.hasVideo) return { ...invalidMedia('NO_VIDEO_STREAM', 'File không có hình (chỉ có tiếng)', base), media };
  if (!Number.isFinite(info.durationSec)) return { ...invalidMedia('CORRUPT', 'Video bị hỏng, không đọc được thời lượng', base), media };
  media.durationSec = Math.round(info.durationSec * 100) / 100;
  if (info.durationSec > lim.video.maxDurationSec) {
    return { ...invalidMedia('VIDEO_TOO_LONG', `Video dài quá ${lim.video.maxDurationSec} giây`, base), media };
  }
  media.width = info.width;
  media.height = info.height;

  let frames;
  try {
    frames =
      synthetic > 0
        ? await writeSyntheticFrames(dir, synthetic)
        : await extractFrames(input, dir, {
            fps: lim.frames.fps,
            maxWidth: lim.frames.maxWidth,
            quality: lim.frames.jpegQuality,
            durationSec: info.durationSec,
            sceneThreshold: env.VIDEO_SCENE_DETECT ? lim.frames.sceneThreshold : null,
          });
  } catch {
    return { ...invalidMedia('CORRUPT', 'Video bị hỏng, không giải mã được', base), media };
  }
  if (!frames.length) return { ...invalidMedia('CORRUPT', 'Video không có khung hình nào', base), media };
  lap('extract');

  // Bỏ khung gần trùng khung ĐƯỢC GIỮ gần nhất: video tĩnh 60 giây có thể chỉ còn vài khung
  const kept = [];
  let prev = null;
  for (const f of frames) {
    const h = await dhash(f.file); // eslint-disable-line no-await-in-loop
    if (prev !== null && hamming(h, prev) <= lim.frames.dhashMaxDistance) continue;
    kept.push(f);
    prev = h;
  }
  lap('dedupe');

  // Thumbnail = khung đầu. Chỉ cấp link theo quy tắc xem media (sau khi duyệt, hoặc cho người gửi)
  media.thumbnailKey = `thumbs/${msg._id}.jpg`;
  await storage.putObject(media.thumbnailKey, await fs.readFile(frames[0].file), 'image/jpeg');
  const prefix = frameKeyPrefix(msg._id, attempt);
  for (let i = 0; i < kept.length; i += 8) {
    await Promise.all( // eslint-disable-line no-await-in-loop
      kept.slice(i, i + 8).map(async (f) => {
        f.key = `${prefix}${String(f.index).padStart(4, '0')}.jpg`; // eslint-disable-line no-param-reassign
        await storage.putObject(f.key, await fs.readFile(f.file), 'image/jpeg');
      })
    );
  }
  lap('upload');

  // Ghi thông tin media NGAY: khung chặn sớm cần sha256 để nạp MediaHash
  const set = Object.fromEntries(Object.entries(media).map(([k, v]) => [`media.${k}`, v]));
  const updated = await Message.updateOne({ _id: msg._id, 'moderation.status': 'pending', 'moderation.attempt': attempt }, { $set: set });
  if (!updated.matchedCount) return { skipped: true };

  const id = String(msg._id);
  const childOpts = {
    ...DEFAULT_JOB_OPTIONS,
    attempts: 3,
    backoff: { type: 'exponential', delay: env.JOB_BACKOFF_MS },
    // Một khung lỗi hẳn không chặn cả video: cha vẫn chạy và coi khung đó là "chưa kiểm" → review [I2]
    ignoreDependencyOnFailure: true,
  };
  await ctx.flow.add({
    name: 'video-decide',
    queueName: 'mod-video-decide',
    data: {
      messageId: id,
      attempt,
      startedAt: started,
      contentHash: dl.sha256,
      stats: { durationSec: media.durationSec, framesExtracted: frames.length, framesDeduped: frames.length - kept.length },
    },
    opts: { ...DEFAULT_JOB_OPTIONS, jobId: `video-decide-${id}-${attempt}`, backoff: { type: 'exponential', delay: env.JOB_BACKOFF_MS } },
    children: kept.map((f) => ({
      name: 'frame',
      queueName: 'mod-frame',
      data: { messageId: id, attempt, index: f.index, tMs: f.tMs, frameKey: f.key },
      opts: { ...childOpts, jobId: `frame-${id}-${attempt}-${f.index}` },
    })),
  });
  lap('flow');
  return null; // chưa có kết cục: video-decide sẽ quyết định
};

module.exports = async (ctx, job, token) => {
  const { messageId, attempt } = job.data;
  const msg = await loadPending(messageId, attempt);
  if (!msg) return { skipped: true };

  if (env.FRAME_BACKLOG_MAX > 0) {
    const counts = await ctx.queues.get('mod-frame').getJobCounts('waiting', 'prioritized', 'delayed');
    if (Object.values(counts).reduce((a, b) => a + b, 0) > env.FRAME_BACKLOG_MAX) {
      await job.moveToDelayed(Date.now() + 10000, token);
      throw new DelayedError();
    }
  }

  const started = Date.now();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sm-video-'));
  const timings = {};
  try {
    const outcome = await prepare(ctx, msg, { attempt, dir, started, timings });
    if (!outcome) return { status: 'scanning', timings };
    if (outcome.skipped) return { skipped: true };
    await applyOutcome(ctx, messageId, attempt, outcome);
    return { status: outcome.status };
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
};

module.exports.frameKeyPrefix = frameKeyPrefix;
