// Web push (giữ từ chat-service). CHỈ gọi từ job notify, job này chỉ được đẩy trong publishMessage() [I1].
const webpush = require('web-push');
const UserDevice = require('../models/UserDevice');
const { isWebPushConfigured } = require('../config/webPush');
const { toPreview } = require('../utils/text');
const logger = require('../utils/logger');

// Push service giới hạn payload ~4 KB SAU mã hoá; tiếng Việt có dấu 2–3 byte / ký tự. Notification chỉ cần
// đoạn xem trước, nội dung đầy đủ client lấy qua REST khi mở phòng.
const PUSH_BODY_MAX_LENGTH = 150;

// web-push mặc định TTL 4 tuần: máy tắt 2 tuần bật lên vẫn nhận "tin mới" cũ rích. Quá 1 ngày thì bỏ,
// người dùng mở app sẽ thấy trong hộp thư.
const DEFAULT_PUSH_OPTIONS = { TTL: 24 * 60 * 60, urgency: 'high' };

// web-push 4 là ESM: không thay được hàm trong module từ bên ngoài, nên test thay qua setPushSender
const defaultSender = (subscription, payload, options) => webpush.sendNotification(subscription, payload, options);
let sender = defaultSender;
/** Chỉ dùng trong test: thay hàm gửi (null = trả lại hàm thật) */
const setPushSender = (fn) => {
  sender = fn ?? defaultSender;
};

/** Số thiết bị tối đa mỗi user: cũ nhất bị xoá khi vượt */
const MAX_DEVICES_PER_USER = 10;

/**
 * Gửi tới mọi thiết bị của user. Tự dọn subscription hỏng / hết hạn (404 / 410).
 * @returns {Promise<{ sent: number, removed: number, failed: number }>}
 */
const sendPushToUser = async (userId, { title, body, data = {} }, options = {}) => {
  const out = { sent: 0, removed: 0, failed: 0 };
  if (!isWebPushConfigured()) return out;
  const devices = await UserDevice.find({ userId }).lean();
  if (!devices.length) return out;

  const payload = JSON.stringify({ title, body: toPreview(body ?? '', PUSH_BODY_MAX_LENGTH), data });
  const pushOptions = { ...DEFAULT_PUSH_OPTIONS, ...options };
  await Promise.all(
    devices.map(async (device) => {
      try {
        await sender({ endpoint: device.endpoint, keys: device.keys }, payload, pushOptions);
        out.sent += 1;
      } catch (error) {
        if (error.statusCode === 404 || error.statusCode === 410) {
          await UserDevice.deleteOne({ _id: device._id });
          out.removed += 1;
        } else {
          out.failed += 1;
          // Không log endpoint đầy đủ (định danh thiết bị)
          logger.warn({ status: error.statusCode, host: new URL(device.endpoint).hostname, err: error.message }, 'Web push lỗi');
        }
      }
    })
  );
  return out;
};

module.exports = { sendPushToUser, setPushSender, PUSH_BODY_MAX_LENGTH, MAX_DEVICES_PER_USER };
