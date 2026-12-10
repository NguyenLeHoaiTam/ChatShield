// Thao tác S3 dùng chung cho API, worker và script (DESIGN 15). Bucket private hoàn toàn: trình duyệt chỉ
// đọc / ghi qua link presigned ngắn hạn.
const crypto = require('node:crypto');
const fs = require('node:fs');
const { pipeline } = require('node:stream/promises');
const { Transform } = require('node:stream');
const {
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  DeleteObjectCommand,
  ListObjectsV2Command,
  CreateBucketCommand,
  HeadBucketCommand,
  PutBucketCorsCommand,
} = require('@aws-sdk/client-s3');
const { createPresignedPost } = require('@aws-sdk/s3-presigned-post');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const { getS3, getPublicSigner, bucket } = require('../config/storage');

class StorageError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code; // FILE_MISSING | TOO_LARGE
  }
}

const isNotFound = (error) =>
  error?.name === 'NoSuchKey' || error?.name === 'NotFound' || error?.$metadata?.httpStatusCode === 404;

/** @returns {Promise<{ size: number, contentType: string|null } | null>} null = không có file */
const headObject = async (key) => {
  try {
    const res = await getS3().send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    return { size: Number(res.ContentLength ?? 0), contentType: res.ContentType ?? null };
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
};

const getBody = async (key) => {
  try {
    return (await getS3().send(new GetObjectCommand({ Bucket: bucket, Key: key }))).Body;
  } catch (error) {
    if (isNotFound(error)) throw new StorageError('FILE_MISSING', `Không có file ${key}`);
    throw error;
  }
};

/** Cắt khi vượt maxBytes: không tin size đã kiểm tra lúc gửi (file có thể bị ghi đè sau đó). */
const limiter = (maxBytes, onChunk) => {
  let total = 0;
  return new Transform({
    transform(chunk, _enc, cb) {
      total += chunk.length;
      if (total > maxBytes) return cb(new StorageError('TOO_LARGE', `File vượt ${maxBytes} byte`));
      onChunk?.(chunk);
      return cb(null, chunk);
    },
  });
};

/** Đọc cả file vào RAM (ảnh ≤ 10 MB, khung hình). */
const getObjectBuffer = async (key, maxBytes = 20 * 1024 * 1024) => {
  const body = await getBody(key);
  const chunks = [];
  await pipeline(body, limiter(maxBytes), async function* collect(source) {
    for await (const chunk of source) chunks.push(chunk);
  });
  return Buffer.concat(chunks);
};

/** Tải về file tạm (video), tính SHA-256 trong lúc stream, không giữ cả file trong RAM (9.3). */
const downloadToFile = async (key, filePath, maxBytes) => {
  const body = await getBody(key);
  const hash = crypto.createHash('sha256');
  let size = 0;
  await pipeline(
    body,
    limiter(maxBytes, (chunk) => {
      hash.update(chunk);
      size += chunk.length;
    }),
    fs.createWriteStream(filePath)
  );
  return { size, sha256: `sha256:${hash.digest('hex')}` };
};

const putObject = (key, body, contentType) =>
  getS3().send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: contentType }));

const deleteObject = async (key) => {
  if (!key) return;
  try {
    await getS3().send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }
};

const deleteObjects = async (keys) => {
  // Từng file một (song song có giới hạn): DeleteObjects hàng loạt không phải bản giả lập nào cũng có
  const list = [...new Set(keys.filter(Boolean))];
  for (let i = 0; i < list.length; i += 20) await Promise.all(list.slice(i, i + 20).map(deleteObject));
};

const listKeys = async (prefix) => {
  const keys = [];
  let token;
  do {
    const res = await getS3().send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }));
    keys.push(...(res.Contents ?? []).map((o) => o.Key));
    token = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (token);
  return keys;
};

const deletePrefix = async (prefix) => deleteObjects(await listKeys(prefix));

/**
 * Presigned POST (không phải PUT): POST policy để S3 tự từ chối file vượt content-length-range (DESIGN 15).
 * Ký bằng endpoint PUBLIC vì link chạy trên trình duyệt.
 */
const presignPost = ({ key, mimeType, maxSize, expiresSec }) =>
  createPresignedPost(getPublicSigner(), {
    Bucket: bucket,
    Key: key,
    Conditions: [
      ['content-length-range', 1, maxSize],
      ['eq', '$Content-Type', mimeType],
    ],
    Fields: { 'Content-Type': mimeType },
    Expires: expiresSec,
  });

const presignGet = (key, expiresSec) =>
  getSignedUrl(getPublicSigner(), new GetObjectCommand({ Bucket: bucket, Key: key }), { expiresIn: expiresSec });

/** Tạo bucket (nếu chưa có) + CORS. Dùng cho storage-init và test. */
const ensureBucket = async ({ corsOrigins = ['*'], retries = 30, delayMs = 2000, log = () => {} } = {}) => {
  const s3 = getS3();
  for (let i = 1; ; i += 1) {
    try {
      await s3.send(new HeadBucketCommand({ Bucket: bucket }));
      log(`Bucket ${bucket} đã có`);
      break;
    } catch (error) {
      if (isNotFound(error) || error.name === 'NoSuchBucket') {
        await s3.send(new CreateBucketCommand({ Bucket: bucket }));
        log(`Đã tạo bucket ${bucket}`);
        break;
      }
      if (i >= retries) throw error;
      log(`Chờ storage (${error.name})...`);
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  await s3.send(
    new PutBucketCorsCommand({
      Bucket: bucket,
      CORSConfiguration: {
        CORSRules: [{ AllowedOrigins: corsOrigins, AllowedMethods: ['GET', 'POST', 'HEAD'], AllowedHeaders: ['*'], MaxAgeSeconds: 600 }],
      },
    })
  );
};

module.exports = {
  StorageError,
  headObject,
  getObjectBuffer,
  downloadToFile,
  putObject,
  deleteObject,
  deleteObjects,
  deletePrefix,
  listKeys,
  presignPost,
  presignGet,
  ensureBucket,
};
