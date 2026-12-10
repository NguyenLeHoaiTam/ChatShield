// Upload ảnh / video (DESIGN 15): xin phiếu → POST file THẲNG lên storage (presigned POST), server không nhận
// byte nào của file. XHR thay cho fetch để có tiến độ upload.
import { api } from './api';
import { MEDIA_LIMITS, formatBytes } from './format';

export const kindOf = (file) => {
  if (file.type.startsWith('image/')) return 'image';
  if (file.type.startsWith('video/')) return 'video';
  return null;
};

/** Đọc thời lượng video trên máy (không tải lên) để báo lỗi sớm; lỗi đọc thì bỏ qua, server kiểm tra lại */
const videoDuration = (file) =>
  new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement('video');
    v.preload = 'metadata';
    const done = (d) => {
      URL.revokeObjectURL(url);
      resolve(d);
    };
    v.onloadedmetadata = () => done(Number.isFinite(v.duration) ? v.duration : null);
    v.onerror = () => done(null);
    setTimeout(() => done(null), 5000);
    v.src = url;
  });

/** Kiểm tra giới hạn trước khi upload (server vẫn kiểm tra lại). Trả chuỗi lỗi hoặc null. */
export const validateFile = async (file) => {
  const kind = kindOf(file);
  if (!kind) return 'Chỉ gửi được ảnh hoặc video';
  const lim = MEDIA_LIMITS[kind];
  if (!lim.mimeTypes.includes(file.type)) {
    return kind === 'image' ? 'Ảnh phải là JPEG, PNG hoặc WebP' : 'Video phải là MP4, WebM hoặc MOV';
  }
  if (file.size > lim.maxBytes) return `File quá lớn (${formatBytes(file.size)}, tối đa ${formatBytes(lim.maxBytes)})`;
  if (kind === 'video') {
    const d = await videoDuration(file);
    if (d != null && d > lim.maxDurationSec + 0.5) return `Video dài quá ${lim.maxDurationSec} giây`;
  }
  return null;
};

const postToStorage = (url, fields, file, onProgress, signal) =>
  new Promise((resolve, reject) => {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    form.append('file', file); // field file phải đứng SAU các field của policy
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(e.loaded / e.total);
    };
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`Tải file lên thất bại (HTTP ${xhr.status})`)));
    xhr.onerror = () => reject(new Error('Không tải được file lên máy chủ lưu trữ'));
    xhr.onabort = () => reject(Object.assign(new Error('Đã huỷ'), { aborted: true }));
    signal?.addEventListener('abort', () => xhr.abort());
    xhr.send(form);
  });

/**
 * @returns {Promise<string>} uploadId để gửi kèm send_message
 */
export const uploadMedia = async (file, { onProgress, signal } = {}) => {
  const kind = kindOf(file);
  const ticket = await api('/media/presign', {
    method: 'POST',
    // name: tên file gốc (MockProvider đọc marker trong tên file, vd "anh-review-sexual.png")
    body: { kind, mimeType: file.type, size: file.size, name: file.name },
  });
  await postToStorage(ticket.url, ticket.fields, file, onProgress, signal);
  return ticket.uploadId;
};
