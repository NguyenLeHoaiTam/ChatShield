// S3 client. Hai client vì presigned URL chứa host đã ký:
//   - internal: API / worker gọi storage (trong Docker là http://storage:9000)
//   - public:   chỉ dùng để KÝ link cho trình duyệt (http://localhost:9000)
// S3_ENDPOINT để trống = AWS S3 thật, không phải sửa code (đã chốt Q5).
const { S3Client } = require('@aws-sdk/client-s3');
const env = require('./env');

const makeClient = (endpoint) =>
  new S3Client({
    region: env.S3_REGION,
    ...(endpoint ? { endpoint, forcePathStyle: env.S3_FORCE_PATH_STYLE } : {}),
    ...(env.S3_ACCESS_KEY_ID
      ? { credentials: { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY } }
      : {}),
  });

let internal;
let publicSigner;

const getS3 = () => {
  internal ??= makeClient(env.S3_ENDPOINT);
  return internal;
};

const getPublicSigner = () => {
  publicSigner ??= makeClient(env.S3_PUBLIC_ENDPOINT);
  return publicSigner;
};

module.exports = { getS3, getPublicSigner, bucket: env.S3_BUCKET };
