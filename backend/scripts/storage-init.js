/* eslint-disable no-console */
// Tạo bucket PRIVATE + CORS cho upload từ trình duyệt (DESIGN 15). Chạy lại bao nhiêu lần cũng được.
// Docker: service storage-init. Trên máy: npm run storage:init
const { PutPublicAccessBlockCommand } = require('@aws-sdk/client-s3');
const env = require('../src/config/env');
const { getS3, bucket } = require('../src/config/storage');
const { getCorsOrigin } = require('../src/config/cors');
const { ensureBucket } = require('../src/services/storageService');

const main = async () => {
  const origins = getCorsOrigin();
  // storage có thể chưa sẵn sàng ngay khi container vừa lên: ensureBucket tự chờ
  await ensureBucket({ corsOrigins: origins === '*' ? ['*'] : origins, log: console.log });
  console.log(`Đã đặt CORS cho: ${origins === '*' ? '*' : origins.join(', ')}`);

  // AWS S3 thật: chặn mọi đường public. Bản giả lập có thể không hỗ trợ lệnh này.
  if (!env.S3_ENDPOINT) {
    await getS3().send(
      new PutPublicAccessBlockCommand({
        Bucket: bucket,
        PublicAccessBlockConfiguration: {
          BlockPublicAcls: true,
          IgnorePublicAcls: true,
          BlockPublicPolicy: true,
          RestrictPublicBuckets: true,
        },
      })
    );
    console.log('Đã chặn truy cập public (AWS)');
  }
  getS3().destroy();
};

main().catch((error) => {
  console.error('storage-init lỗi:', error.name, error.message);
  process.exitCode = 1;
});
