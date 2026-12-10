require('../helpers/env');
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs/promises');
const path = require('node:path');
const sharp = require('sharp');
const { sniffBuffer, sniffFile } = require('../../src/moderation/media/sniff');
const { prepareForProvider, CorruptImageError } = require('../../src/moderation/media/image');
const { dhash, hamming } = require('../../src/moderation/media/dhash');
const { probe, extractFrames } = require('../../src/moderation/media/ffmpeg');
const { makeVideo, makeImage } = require('../helpers/media');

describe('media: sniff, sharp, dHash, ffmpeg', () => {
  let dir;
  before(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sm-test-'));
  });
  after(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  test('sniff theo magic bytes, không theo đuôi file', async () => {
    assert.deepEqual(await sniffBuffer(await makeImage({ format: 'png' })), { ext: 'png', mime: 'image/png' });
    assert.equal((await sniffBuffer(await makeImage({ format: 'webp' }))).mime, 'image/webp');
    assert.equal(await sniffBuffer(Buffer.from('đây không phải ảnh')), null);
  });

  test('ảnh hỏng (bị cắt cụt) bị phát hiện khi giải mã', async () => {
    const jpg = await makeImage({ format: 'jpeg', width: 400, height: 400, noise: true });
    await assert.rejects(prepareForProvider(jpg.subarray(0, Math.floor(jpg.length / 2))), CorruptImageError);
  });

  test('ảnh lớn được thu về ≤ 2048 px và đổi sang JPEG', async () => {
    const big = await makeImage({ format: 'webp', width: 3000, height: 1000 });
    const out = await prepareForProvider(big);
    const meta = await sharp(out.buffer).metadata();
    assert.equal(meta.format, 'jpeg');
    assert.equal(meta.width, 2048);
    assert.deepEqual([out.width, out.height], [3000, 1000], 'trả kích thước GỐC để lưu vào media');
  });

  test('ảnh rất nhỏ (cạnh < 80 px, Rekognition từ chối) được phóng to, giữ tỉ lệ', async () => {
    const tiny = await makeImage({ format: 'png', width: 64, height: 32 });
    const out = await prepareForProvider(tiny);
    const meta = await sharp(out.buffer).metadata();
    assert.equal(meta.format, 'jpeg');
    assert.deepEqual([meta.width, meta.height], [160, 80], 'cạnh nhỏ nhất thành 80 px');
    assert.deepEqual([out.width, out.height], [64, 32]);
    // EXIF xoay 90° (orientation 6): cạnh nhỏ tính SAU khi xoay
    const rotated = await sharp(await makeImage({ format: 'png', width: 64, height: 32 })).jpeg().withMetadata({ orientation: 6 }).toBuffer();
    const r = await sharp((await prepareForProvider(rotated)).buffer).metadata();
    assert.deepEqual([r.width, r.height], [80, 160]);
  });

  test('dHash: ảnh giống nhau khoảng cách nhỏ, ảnh khác hẳn khoảng cách lớn', async () => {
    const a = await makeImage({ format: 'png', width: 200, height: 200, seed: 1, noise: true });
    const aSmaller = await sharp(a).resize(150, 150).png().toBuffer();
    const b = await makeImage({ format: 'png', width: 200, height: 200, seed: 2, noise: true });
    assert.ok(hamming(await dhash(a), await dhash(aSmaller)) <= 4);
    assert.ok(hamming(await dhash(a), await dhash(b)) > 10);
  });

  test('ffprobe + cắt khung 1 khung/giây; video tĩnh có khung gần trùng', async () => {
    const file = path.join(dir, 'v.mp4');
    await fs.writeFile(file, await makeVideo({ seconds: 3 }));
    assert.equal((await sniffFile(file)).mime, 'video/mp4');
    const info = await probe(file);
    assert.ok(info.hasVideo);
    assert.ok(Math.abs(info.durationSec - 3) < 0.2, `durationSec=${info.durationSec}`);
    const out = path.join(dir, 'frames');
    await fs.mkdir(out);
    const frames = await extractFrames(file, out, { durationSec: info.durationSec });
    assert.ok(frames.length >= 3 && frames.length <= 5, `số khung = ${frames.length}`);
    assert.deepEqual(frames.slice(0, 3).map((f) => f.tMs), [0, 1000, 2000]);

    const still = path.join(dir, 'still.mp4');
    await fs.writeFile(still, await makeVideo({ seconds: 3, still: true }));
    const out2 = path.join(dir, 'frames2');
    await fs.mkdir(out2);
    const sf = await extractFrames(still, out2, {});
    const hashes = await Promise.all(sf.map((f) => dhash(f.file)));
    assert.ok(hashes.every((h) => hamming(h, hashes[0]) <= 4), 'video tĩnh: mọi khung gần trùng nhau');
  });
});
