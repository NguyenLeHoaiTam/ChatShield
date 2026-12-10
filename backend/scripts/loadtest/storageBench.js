// S0: đo trần PUT / GET của object storage trong stack load test (RustFS một node, cổng 19000).
// Mỗi video tổng hợp ở S1 tốn 12 PUT (file gốc, thumbnail, 10 khung) và 11 GET (prepare tải file gốc, 10 job khung
// tải khung) nên trần của storage là trần của cả đường video, độc lập với số worker-frame.
// Đối tượng 12 KB = cỡ một khung tổng hợp 320×240. Khoá nằm dưới `bench/` và được xoá sau khi đo.
const { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
const lib = require('./lib');

const client = () =>
  new S3Client({
    endpoint: `http://127.0.0.1:${lib.PORTS.storage}`, // luôn là storage của stack load test, không bao giờ của dev
    region: process.env.S3_REGION || 'us-east-1',
    forcePathStyle: true,
    credentials: { accessKeyId: process.env.S3_ACCESS_KEY_ID, secretAccessKey: process.env.S3_SECRET_ACCESS_KEY },
  });

const measure = async (concurrency, total, fn) => {
  let next = 0;
  const lat = [];
  const t0 = Date.now();
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (next < total) {
        const i = next;
        next += 1;
        const s = Date.now();
        await fn(i); // eslint-disable-line no-await-in-loop
        lat.push(Date.now() - s);
      }
    })
  );
  const sec = (Date.now() - t0) / 1000;
  return { concurrency, opsPerSec: lib.round(total / sec, 0), p50: lib.percentile(lat, 50), p95: lib.percentile(lat, 95) };
};

const benchStorage = async ({ levels = [1, 8, 32, 128], total = 600, bytes = 12000 } = {}) => {
  const s3 = client();
  const Bucket = process.env.S3_BUCKET;
  const body = Buffer.alloc(bytes, 7);
  const rows = [];
  for (const c of levels) {
    const key = (i) => `bench/c${c}/${i}.jpg`;
    // eslint-disable-next-line no-await-in-loop
    const put = await measure(c, total, (i) => s3.send(new PutObjectCommand({ Bucket, Key: key(i), Body: body, ContentType: 'image/jpeg' })));
    // eslint-disable-next-line no-await-in-loop
    const get = await measure(c, total, async (i) => {
      const r = await s3.send(new GetObjectCommand({ Bucket, Key: key(i) }));
      await r.Body.transformToByteArray();
    });
    rows.push({ concurrency: c, put, get });
    // eslint-disable-next-line no-await-in-loop
    await lib.pool(Array.from({ length: total }, (_, i) => i), 32, (i) => s3.send(new DeleteObjectCommand({ Bucket, Key: key(i) })));
  }
  s3.destroy();
  return { objectBytes: bytes, opsPerLevel: total, rows };
};

module.exports = { benchStorage };
