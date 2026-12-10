// Đăng ký, đăng nhập, access token (JWT 15 phút) + refresh token xoay vòng (DESIGN 5.1, đã chốt Q7).
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const env = require('../config/env');
const User = require('../models/User');
const RefreshToken = require('../models/RefreshToken');
const { HttpError } = require('../utils/httpError');
const logger = require('../utils/logger');

const BCRYPT_COST = 10;
const PASSWORD_MIN = 8;
// bcrypt chỉ dùng 72 byte đầu; mật khẩu dài hơn bị cắt âm thầm nên chặn từ đầu
const PASSWORD_MAX_BYTES = 72;
// So sánh với hash giả khi username không tồn tại, để thời gian trả lời không lộ "user có tồn tại không"
const DUMMY_HASH = bcrypt.hashSync('dummy-password-for-timing', BCRYPT_COST);

const hashToken = (raw) => crypto.createHash('sha256').update(raw).digest('hex');

// ===== Access token =====

const signAccessToken = (user) =>
  jwt.sign({ role: user.role, tv: user.tokenVersion }, env.JWT_ACCESS_SECRET, {
    algorithm: 'HS256',
    expiresIn: env.JWT_ACCESS_TTL,
    subject: String(user._id),
  });

/** Ném lỗi của jsonwebtoken nếu token sai / hết hạn. Chỉ nhận HS256 (chặn alg=none, đổi thuật toán). */
const verifyAccessToken = (token) => jwt.verify(token, env.JWT_ACCESS_SECRET, { algorithms: ['HS256'] });

// ===== Cache trạng thái user cho requireAuth / socket (DESIGN 5.3: cache 30 giây) =====
// Chỉ là bản sao để khỏi đọc DB mỗi request. Bị cấm / logout mọi nơi thì instance khác
// thấy chậm nhất 30 giây; instance đang xử lý thì xoá cache ngay.
const AUTH_CACHE_TTL_MS = 30 * 1000;
const authCache = new Map();

const getAuthState = async (userId, { fresh = false } = {}) => {
  const hit = authCache.get(userId);
  if (!fresh && hit && hit.expiresAt > Date.now()) return hit.state;
  if (!mongoose.isObjectIdOrHexString(userId)) return null;
  const user = await User.findById(userId).select('role status tokenVersion').lean();
  const state = user ? { role: user.role, status: user.status, tokenVersion: user.tokenVersion } : null;
  authCache.set(userId, { state, expiresAt: Date.now() + AUTH_CACHE_TTL_MS });
  if (authCache.size > 10000) authCache.delete(authCache.keys().next().value);
  return state;
};

const invalidateAuthState = (userId) => authCache.delete(String(userId));

/**
 * Kiểm tra access token + trạng thái user hiện tại. Dùng chung cho REST và socket.
 * @returns {{ userId: string, role: string }}
 */
const authenticate = async (token, { fresh = false } = {}) => {
  if (!token) throw new HttpError(401, 'Thiếu access token', 'TOKEN_MISSING');
  let payload;
  try {
    payload = verifyAccessToken(token);
  } catch (error) {
    const expired = error.name === 'TokenExpiredError';
    throw new HttpError(401, expired ? 'Access token đã hết hạn' : 'Access token không hợp lệ', expired ? 'TOKEN_EXPIRED' : 'TOKEN_INVALID');
  }
  const state = await getAuthState(payload.sub, { fresh });
  if (!state) throw new HttpError(401, 'Tài khoản không tồn tại', 'TOKEN_INVALID');
  if (state.status !== 'active') throw new HttpError(403, 'Tài khoản đã bị khoá', 'USER_BANNED');
  if (state.tokenVersion !== payload.tv) throw new HttpError(401, 'Phiên đăng nhập đã bị thu hồi', 'TOKEN_REVOKED');
  return { userId: payload.sub, role: state.role };
};

// ===== Refresh token =====

const issueRefreshToken = async (userId, { family, userAgent, _id } = {}) => {
  const raw = crypto.randomBytes(32).toString('base64url'); // 256 bit
  await RefreshToken.create({
    ...(_id ? { _id } : {}),
    userId,
    tokenHash: hashToken(raw),
    family: family ?? crypto.randomUUID(),
    expiresAt: new Date(Date.now() + env.REFRESH_TTL_DAYS * 24 * 3600 * 1000),
    userAgent: userAgent ? String(userAgent).slice(0, 300) : null,
  });
  return raw;
};

const revokeFamily = (family) =>
  RefreshToken.updateMany({ family, revokedAt: null }, { $set: { revokedAt: new Date() } });

const createSession = async (user, userAgent) => ({
  accessToken: signAccessToken(user),
  refreshToken: await issueRefreshToken(user._id, { userAgent }),
  user: user.toPublic(),
});

// ===== Use cases =====

const validatePassword = (password) => {
  if (typeof password !== 'string' || password.length < PASSWORD_MIN) {
    throw new HttpError(400, `Mật khẩu phải có ít nhất ${PASSWORD_MIN} ký tự`, 'VALIDATION');
  }
  if (Buffer.byteLength(password, 'utf8') > PASSWORD_MAX_BYTES) {
    throw new HttpError(400, `Mật khẩu tối đa ${PASSWORD_MAX_BYTES} byte`, 'VALIDATION');
  }
};

const register = async ({ username, displayName, password }, userAgent) => {
  const uname = typeof username === 'string' ? username.trim().toLowerCase() : '';
  if (!User.USERNAME_RE.test(uname)) {
    throw new HttpError(400, 'username gồm 3–32 ký tự a-z, 0-9, dấu gạch dưới hoặc dấu chấm', 'VALIDATION');
  }
  validatePassword(password);
  const name = typeof displayName === 'string' && displayName.trim() ? displayName.trim() : uname;
  if (name.length > 64) throw new HttpError(400, 'displayName tối đa 64 ký tự', 'VALIDATION');

  let user;
  try {
    user = await User.create({
      username: uname,
      displayName: name,
      passwordHash: await bcrypt.hash(password, BCRYPT_COST),
    });
  } catch (error) {
    if (error.code === 11000) throw new HttpError(409, 'username đã được dùng', 'USERNAME_TAKEN');
    throw error;
  }
  return createSession(user, userAgent);
};

const login = async ({ username, password }, userAgent) => {
  const uname = typeof username === 'string' ? username.trim().toLowerCase() : '';
  const user = uname ? await User.findOne({ username: uname }).select('+passwordHash') : null;
  const ok = await bcrypt.compare(typeof password === 'string' ? password : '', user?.passwordHash ?? DUMMY_HASH);
  if (!user || !ok) throw new HttpError(401, 'Sai tên đăng nhập hoặc mật khẩu', 'BAD_CREDENTIALS');
  if (user.status !== 'active') throw new HttpError(403, 'Tài khoản đã bị khoá', 'USER_BANNED');
  return createSession(user, userAgent);
};

/**
 * Đổi refresh token cũ lấy cặp token mới. Token đã dùng rồi mà bị dùng lại → coi như bị đánh cắp,
 * thu hồi cả family (mọi thiết bị đăng nhập từ lần đó phải đăng nhập lại).
 */
const rotateRefreshToken = async (raw, userAgent) => {
  if (typeof raw !== 'string' || !raw) throw new HttpError(401, 'Thiếu refresh token', 'REFRESH_MISSING');
  const doc = await RefreshToken.findOne({ tokenHash: hashToken(raw) });
  if (!doc) throw new HttpError(401, 'Refresh token không hợp lệ', 'REFRESH_INVALID');

  if (doc.revokedAt) {
    await revokeFamily(doc.family);
    logger.warn({ userId: String(doc.userId), family: doc.family }, 'Refresh token bị dùng lại, đã thu hồi cả chuỗi');
    throw new HttpError(401, 'Phiên đăng nhập không còn hiệu lực', 'REFRESH_REUSED');
  }
  if (doc.expiresAt <= new Date()) throw new HttpError(401, 'Refresh token đã hết hạn', 'REFRESH_EXPIRED');

  const user = await User.findById(doc.userId);
  if (!user || user.status !== 'active') {
    await revokeFamily(doc.family);
    throw new HttpError(401, 'Tài khoản không còn hoạt động', 'USER_BANNED');
  }

  // Đánh dấu token cũ đã dùng bằng update có điều kiện: 2 request dùng cùng token chạy song song
  // thì chỉ 1 request thắng, request kia rơi vào nhánh "dùng lại" ở trên ở lần sau / ở đây.
  const nextId = new mongoose.Types.ObjectId();
  const claimed = await RefreshToken.findOneAndUpdate(
    { _id: doc._id, revokedAt: null },
    { $set: { revokedAt: new Date(), replacedBy: nextId } }
  );
  if (!claimed) {
    await revokeFamily(doc.family);
    throw new HttpError(401, 'Phiên đăng nhập không còn hiệu lực', 'REFRESH_REUSED');
  }

  return {
    accessToken: signAccessToken(user),
    refreshToken: await issueRefreshToken(user._id, { family: doc.family, userAgent, _id: nextId }),
    user: user.toPublic(),
  };
};

/** Logout thiết bị này (thu hồi family của refresh token). all = logout mọi nơi. Trả userId nếu biết. */
const logout = async (raw, { all = false } = {}) => {
  if (typeof raw !== 'string' || !raw) return null;
  const doc = await RefreshToken.findOne({ tokenHash: hashToken(raw) }).lean();
  if (!doc) return null;
  await revokeFamily(doc.family);
  if (all) await logoutEverywhere(doc.userId);
  return String(doc.userId);
};

/** Tăng tokenVersion (mọi access token cũ mất hiệu lực) + thu hồi mọi refresh token của user. */
const logoutEverywhere = async (userId) => {
  await User.updateOne({ _id: userId }, { $inc: { tokenVersion: 1 } });
  await RefreshToken.updateMany({ userId, revokedAt: null }, { $set: { revokedAt: new Date() } });
  invalidateAuthState(String(userId));
};

module.exports = {
  register,
  login,
  rotateRefreshToken,
  logout,
  logoutEverywhere,
  authenticate,
  signAccessToken,
  verifyAccessToken,
  getAuthState,
  invalidateAuthState,
  hashToken,
};
