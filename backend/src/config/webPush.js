// Web push (VAPID), giữ từ chat-service. Thiếu key → không gửi push, mọi thứ khác vẫn chạy.
// Tạo key: npx web-push generate-vapid-keys
const webpush = require('web-push');
const env = require('./env');
const logger = require('../utils/logger');

let configured = false;

/** Gọi một lần lúc khởi động (API: để trả public key; worker có queue notify: để gửi). */
const initWebPush = () => {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) {
    configured = false;
    return false;
  }
  try {
    webpush.setVapidDetails(env.VAPID_SUBJECT, env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY);
    configured = true;
  } catch (error) {
    logger.error({ err: error.message }, 'VAPID key không hợp lệ, tắt web push');
    configured = false;
  }
  return configured;
};

const isWebPushConfigured = () => configured;

/** Có key trong env (chưa chắc hợp lệ): API dùng để quyết định có đẩy job notify không */
const hasVapidKeys = () => Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY);

// Host của các push service mà trình duyệt thật cấp endpoint (khớp cả subdomain).
const PUSH_SERVICE_HOSTS = [
  'fcm.googleapis.com', // Chrome, Edge (Chromium), Opera, Brave, Android
  'push.services.mozilla.com', // Firefox: updates.push.services.mozilla.com
  'notify.windows.com', // Edge cũ / Windows: *.notify.windows.com
  'push.apple.com', // Safari: web.push.apple.com
];

// Endpoint do CLIENT gửi lên, server sẽ tự POST tới đó mỗi lần có tin mới. Không kiểm tra thì ai cũng đăng
// ký được URL nội bộ → server thành công cụ gọi vào mạng nội bộ (SSRF).
const isAllowedPushEndpoint = (endpoint) => {
  if (typeof endpoint !== 'string' || endpoint.length > 1000) return false;
  let url;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  return PUSH_SERVICE_HOSTS.some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`));
};

/** Chỉ trả key khi initWebPush đã thành công (key sai định dạng = coi như chưa cấu hình) */
const getVapidPublicKey = () => (configured ? env.VAPID_PUBLIC_KEY : null);

module.exports = { initWebPush, isWebPushConfigured, hasVapidKeys, getVapidPublicKey, isAllowedPushEndpoint };
