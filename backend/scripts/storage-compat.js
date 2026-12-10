/* eslint-disable no-console */
// Bài kiểm tra tương thích S3 giả lập (DESIGN 14.4, Q5). Chạy: npm run storage:check
//
// Kiểm tra đúng những gì ChatShield cần từ storage:
//   1. tạo bucket private, đặt CORS (một số bản giả lập chỉ cấu hình CORS bằng env → báo "skip")
//   2. presigned POST: file đúng cỡ lên được; file vượt content-length-range bị từ chối;
//      Content-Type khác policy bị từ chối
//   3. HeadObject trả đúng size (chốt chặn thật của giới hạn kích thước, DESIGN 8.1)
//   4. presigned GET tải được; GET không chữ ký / chữ ký bị sửa thì bị từ chối (bucket private)
//   5. preflight CORS từ origin hợp lệ có Access-Control-Allow-Origin
//
// Đọc cấu hình từ env: S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY.
// Thoát với mã 1 nếu có bước bắt buộc nào hỏng.
const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '../../.env'), quiet: true });

const {
  S3Client,
  CreateBucketCommand,
  HeadBucketCommand,
  PutBucketCorsCommand,
  HeadObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} = require('@aws-sdk/client-s3');
const { createPresignedPost } = require('@aws-sdk/s3-presigned-post');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');

const endpoint = process.env.S3_ENDPOINT || 'http://localhost:8333';
const bucket = process.env.S3_COMPAT_BUCKET || 'compat-check';
const origin = process.env.S3_COMPAT_ORIGIN || 'http://localhost:5173';

const s3 = new S3Client({
  endpoint,
  region: process.env.S3_REGION || 'us-east-1',
  forcePathStyle: true,
  credentials: {
    accessKeyId: process.env.S3_ACCESS_KEY_ID || 'chatshield',
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY || 'chatshield-secret',
  },
});

const results = [];
const record = (name, status, detail = '') => {
  results.push({ name, status, detail });
  const icon = { pass: 'PASS', fail: 'FAIL', skip: 'SKIP' }[status];
  console.log(`${icon}  ${name}${detail ? `  (${detail})` : ''}`);
};

const postFile = async ({ url, fields }, bytes, contentType) => {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  form.set('Content-Type', contentType);
  // file phải là field CUỐI cùng theo đặc tả POST Object của S3
  form.append('file', new Blob([bytes], { type: contentType }), 'f.bin');
  const res = await fetch(url, { method: 'POST', body: form });
  return { status: res.status, body: await res.text() };
};

const main = async () => {
  console.log(`S3 endpoint: ${endpoint}, bucket: ${bucket}\n`);

  // 1. bucket + CORS
  try {
    await s3.send(new HeadBucketCommand({ Bucket: bucket }));
  } catch {
    await s3.send(new CreateBucketCommand({ Bucket: bucket }));
  }
  record('tạo bucket', 'pass');

  try {
    await s3.send(
      new PutBucketCorsCommand({
        Bucket: bucket,
        CORSConfiguration: {
          CORSRules: [
            {
              AllowedOrigins: [origin],
              AllowedMethods: ['GET', 'POST', 'HEAD'],
              AllowedHeaders: ['*'],
              MaxAgeSeconds: 600,
            },
          ],
        },
      })
    );
    record('PutBucketCors', 'pass');
  } catch (e) {
    record('PutBucketCors', 'skip', `${e.name}: CORS phải cấu hình bằng env của storage`);
  }

  // 2. presigned POST
  const key = `uploads/compat/${Date.now()}.png`;
  const maxSize = 1024;
  const post = await createPresignedPost(s3, {
    Bucket: bucket,
    Key: key,
    Conditions: [
      ['content-length-range', 1, maxSize],
      ['eq', '$Content-Type', 'image/png'],
    ],
    Fields: { 'Content-Type': 'image/png' },
    Expires: 300,
  });

  const ok = await postFile(post, Buffer.alloc(512, 1), 'image/png');
  record('POST file đúng cỡ', ok.status >= 200 && ok.status < 300 ? 'pass' : 'fail', `HTTP ${ok.status}`);

  const big = await postFile(
    { ...post, fields: { ...post.fields } },
    Buffer.alloc(maxSize * 4, 2),
    'image/png'
  );
  record(
    'POST file VƯỢT content-length-range bị từ chối',
    big.status >= 400 ? 'pass' : 'fail',
    `HTTP ${big.status}`
  );

  const wrongType = await postFile(post, Buffer.alloc(100, 3), 'text/html');
  record(
    'POST sai Content-Type bị từ chối',
    wrongType.status >= 400 ? 'pass' : 'fail',
    `HTTP ${wrongType.status}`
  );

  // 3. HeadObject: size phải là 512 (file vượt cỡ không được ghi đè)
  try {
    const head = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    record('HeadObject đúng size', head.ContentLength === 512 ? 'pass' : 'fail', `size=${head.ContentLength}`);
  } catch (e) {
    record('HeadObject đúng size', 'fail', e.name);
  }

  // 4. presigned GET + bucket private
  const getUrl = await getSignedUrl(s3, new GetObjectCommand({ Bucket: bucket, Key: key }), {
    expiresIn: 600,
  });
  const got = await fetch(getUrl);
  const gotBytes = Buffer.from(await got.arrayBuffer());
  record('presigned GET tải được', got.status === 200 && gotBytes.length === 512 ? 'pass' : 'fail', `HTTP ${got.status}`);

  const plainUrl = `${endpoint.replace(/\/$/, '')}/${bucket}/${key}`;
  const anon = await fetch(plainUrl);
  record('GET không chữ ký bị từ chối (bucket private)', anon.status === 403 ? 'pass' : 'fail', `HTTP ${anon.status}`);

  const tampered = getUrl.replace(/X-Amz-Signature=([0-9a-f])/, (m, c) => `X-Amz-Signature=${c === 'a' ? 'b' : 'a'}`);
  const bad = await fetch(tampered);
  record('GET chữ ký bị sửa bị từ chối', bad.status === 403 ? 'pass' : 'fail', `HTTP ${bad.status}`);

  // 5. CORS preflight
  const pre = await fetch(`${endpoint.replace(/\/$/, '')}/${bucket}`, {
    method: 'OPTIONS',
    headers: { Origin: origin, 'Access-Control-Request-Method': 'POST' },
  });
  const allow = pre.headers.get('access-control-allow-origin');
  record(
    'CORS preflight cho origin của frontend',
    allow === origin || allow === '*' ? 'pass' : 'fail',
    `HTTP ${pre.status}, allow-origin=${allow}`
  );

  await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));

  const failed = results.filter((r) => r.status === 'fail');
  console.log(`\n${results.length - failed.length}/${results.length} bước không lỗi`);
  // exitCode thay vì process.exit(): exit ngay khi socket keep-alive của fetch còn đang đóng
  // làm libuv trên Windows dừng bằng assertion (UV_HANDLE_CLOSING).
  process.exitCode = failed.length ? 1 : 0;
  s3.destroy();
};

main().catch((e) => {
  console.error('Lỗi không mong đợi:', e);
  process.exitCode = 1;
});
