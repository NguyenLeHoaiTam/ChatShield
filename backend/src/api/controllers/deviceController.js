// /devices: đăng ký PushSubscription cho web push (giữ từ chat-service, DESIGN 7.1).
const UserDevice = require('../../models/UserDevice');
const { getVapidPublicKey, isAllowedPushEndpoint } = require('../../config/webPush');
const { MAX_DEVICES_PER_USER } = require('../../services/notificationService');
const { HttpError } = require('../../utils/httpError');
const { toObjectId } = require('../../utils/objectId');

/** GET /devices/vapid-public-key → { publicKey } để client gọi pushManager.subscribe; 503 nếu chưa cấu hình */
const getPublicKey = (req, res) => {
  const publicKey = getVapidPublicKey();
  if (!publicKey) throw new HttpError(503, 'Server chưa cấu hình web push (VAPID)', 'PUSH_DISABLED');
  res.json({ publicKey });
};

/** POST /devices { subscription: { endpoint, expirationTime, keys: { p256dh, auth } } } */
const registerDevice = async (req, res) => {
  const sub = req.body?.subscription;
  if (typeof sub?.endpoint !== 'string' || typeof sub?.keys?.p256dh !== 'string' || typeof sub?.keys?.auth !== 'string' || !sub.keys.p256dh || !sub.keys.auth) {
    throw new HttpError(400, 'subscription { endpoint, keys: { p256dh, auth } } là bắt buộc', 'VALIDATION');
  }
  if (sub.keys.p256dh.length > 200 || sub.keys.auth.length > 100) throw new HttpError(400, 'keys không hợp lệ', 'VALIDATION');
  if (!isAllowedPushEndpoint(sub.endpoint)) {
    throw new HttpError(400, 'endpoint phải là URL https của push service trình duyệt', 'VALIDATION');
  }
  const userId = toObjectId(req.user.id);
  await UserDevice.findOneAndUpdate(
    { endpoint: sub.endpoint },
    {
      userId,
      keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth },
      expirationTime: Number.isFinite(sub.expirationTime) ? sub.expirationTime : null,
      userAgent: req.get('user-agent')?.slice(0, 300) ?? null,
    },
    { upsert: true, setDefaultsOnInsert: true }
  );
  // Giữ tối đa MAX_DEVICES_PER_USER thiết bị, bỏ cái cập nhật lâu nhất
  const extra = await UserDevice.find({ userId }).sort({ updatedAt: -1 }).skip(MAX_DEVICES_PER_USER).select('_id').lean();
  if (extra.length) await UserDevice.deleteMany({ _id: { $in: extra.map((d) => d._id) } });
  res.status(201).json({ ok: true });
};

/**
 * DELETE /devices { endpoint } hoặc ?endpoint=… (nhiều proxy bỏ body của DELETE).
 * Chỉ xoá được thiết bị của chính mình.
 */
const unregisterDevice = async (req, res) => {
  const endpoint = req.body?.endpoint || req.query.endpoint;
  if (typeof endpoint !== 'string' || !endpoint) throw new HttpError(400, 'endpoint là bắt buộc', 'VALIDATION');
  const r = await UserDevice.deleteOne({ endpoint, userId: toObjectId(req.user.id) });
  res.json({ removed: r.deletedCount > 0 });
};

module.exports = { getPublicKey, registerDevice, unregisterDevice };
