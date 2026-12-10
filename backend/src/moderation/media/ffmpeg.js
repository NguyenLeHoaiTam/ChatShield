// ffprobe / ffmpeg qua gói ffmpeg-static + ffprobe-static: chạy được cả trên Windows (máy dev chưa cài
// ffmpeg) lẫn trong container (DESIGN 14.4).
const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const ffmpegPath = require('ffmpeg-static');
const ffprobePath = require('ffprobe-static').path;

class MediaToolError extends Error {}

const run = (bin, args, { timeoutMs = 120000 } = {}) =>
  new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      if (error) reject(new MediaToolError(`${path.basename(bin)}: ${String(stderr || error.message).trim().slice(0, 500)}`));
      else resolve({ stdout, stderr });
    });
  });

/** @returns {Promise<{ durationSec: number, hasVideo: boolean, width: number|null, height: number|null, codec: string|null }>} */
const probe = async (file) => {
  const { stdout } = await run(ffprobePath, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file], { timeoutMs: 30000 });
  const info = JSON.parse(stdout);
  const video = (info.streams ?? []).find((s) => s.codec_type === 'video');
  const durationSec = Number(info.format?.duration ?? video?.duration);
  return {
    durationSec: Number.isFinite(durationSec) ? durationSec : NaN,
    hasVideo: Boolean(video),
    width: video?.width ?? null,
    height: video?.height ?? null,
    codec: video?.codec_name ?? null,
  };
};

const listJpegs = async (dir, prefix) =>
  (await fs.readdir(dir)).filter((f) => f.startsWith(prefix) && f.endsWith('.jpg')).sort();

/**
 * Cắt khung: fps=1, rộng tối đa maxWidth (DESIGN 9.4.3 bước 3) + khung cuối.
 * Khung thứ i (0-based) ứng với giây i / fps.
 * @returns {Promise<{ index: number, tMs: number, file: string }[]>}
 */
const extractFrames = async (file, outDir, { fps = 1, maxWidth = 1280, quality = 3, durationSec = null, sceneThreshold = null } = {}) => {
  const scale = `scale='min(${maxWidth},iw)':-2`;
  await run(ffmpegPath, ['-v', 'error', '-i', file, '-vf', `fps=${fps},${scale}`, '-q:v', String(quality), path.join(outDir, 'f_%05d.jpg')]);
  const frames = (await listJpegs(outDir, 'f_')).map((name, i) => ({ index: i, tMs: Math.round((i * 1000) / fps), file: path.join(outDir, name) }));

  // Khung cuối: 1 khung/giây có thể bỏ sót phần đuôi lẻ của video
  try {
    const last = path.join(outDir, 'last.jpg');
    await run(ffmpegPath, ['-v', 'error', '-sseof', '-0.5', '-i', file, '-vf', scale, '-frames:v', '1', '-q:v', String(quality), '-y', last]);
    const tMs = Number.isFinite(durationSec) ? Math.max(0, Math.round(durationSec * 1000) - 500) : (frames.length * 1000) / fps;
    frames.push({ index: frames.length, tMs, file: last });
  } catch {
    // video quá ngắn / không seek được tới cuối: đã có các khung theo fps
  }

  // Tuỳ chọn: thêm khung tại điểm chuyển cảnh (VIDEO_SCENE_DETECT, 9.4.3 "Giới hạn đã biết")
  if (sceneThreshold) {
    const { stderr } = await run(ffmpegPath, ['-v', 'info', '-i', file, '-vf', `select='gt(scene,${sceneThreshold})',showinfo,${scale}`, '-vsync', 'vfr', '-q:v', String(quality), path.join(outDir, 's_%05d.jpg')]);
    const times = [...stderr.matchAll(/pts_time:([0-9.]+)/g)].map((m) => Math.round(Number(m[1]) * 1000));
    (await listJpegs(outDir, 's_')).forEach((name, i) => {
      frames.push({ index: frames.length, tMs: times[i] ?? 0, file: path.join(outDir, name) });
    });
    frames.sort((a, b) => a.tMs - b.tMs).forEach((f, i) => {
      f.index = i; // eslint-disable-line no-param-reassign
    });
  }
  return frames;
};

module.exports = { probe, extractFrames, MediaToolError, ffmpegPath, ffprobePath };
