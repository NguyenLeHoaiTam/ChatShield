const env = require('../../config/env');
const User = require('../../models/User');
const authService = require('../../services/authService');
const { room } = require('../../config/constants');
const { consumeOrThrow, assertNotBlocked } = require('../middlewares/rateLimit');
const { HttpError } = require('../../utils/httpError');

const REFRESH_COOKIE = 'sm_refresh';

// httpOnly: JS (và XSS) không đọc được. SameSite=Strict: trình duyệt không gửi kèm request từ
// trang khác, nên /auth/refresh và /auth/logout không bị CSRF. Path chỉ gồm /auth.
const cookieOptions = () => ({
  httpOnly: true,
  sameSite: 'strict',
  secure: env.isProd,
  path: env.REFRESH_COOKIE_PATH,
  maxAge: env.REFRESH_TTL_DAYS * 24 * 3600 * 1000,
});

const sendSession = (res, status, session) => {
  res.cookie(REFRESH_COOKIE, session.refreshToken, cookieOptions());
  res.status(status).json({ accessToken: session.accessToken, user: session.user });
};

module.exports = (ctx) => ({
  register: async (req, res) => {
    await consumeOrThrow(ctx.limiters.registerIp, req.ip);
    sendSession(res, 201, await authService.register(req.body ?? {}, req.get('user-agent')));
  },

  login: async (req, res) => {
    const username = typeof req.body?.username === 'string' ? req.body.username.trim().toLowerCase() : '';
    await consumeOrThrow(ctx.limiters.loginIp, req.ip);
    if (username) await assertNotBlocked(ctx.limiters.loginUser, username);
    try {
      const session = await authService.login(req.body ?? {}, req.get('user-agent'));
      if (username) await ctx.limiters.loginUser.delete(username);
      sendSession(res, 200, session);
    } catch (error) {
      if (error instanceof HttpError && error.code === 'BAD_CREDENTIALS' && username) {
        await ctx.limiters.loginUser.penalty(username, 1);
      }
      throw error;
    }
  },

  refresh: async (req, res) => {
    try {
      sendSession(res, 200, await authService.rotateRefreshToken(req.cookies?.[REFRESH_COOKIE], req.get('user-agent')));
    } catch (error) {
      if (error instanceof HttpError && error.status === 401) {
        res.clearCookie(REFRESH_COOKIE, { ...cookieOptions(), maxAge: undefined });
      }
      throw error;
    }
  },

  // body { all: true } = đăng xuất mọi thiết bị: tăng tokenVersion + ngắt mọi socket của user
  // trên mọi instance (disconnectSockets đi qua redis-adapter).
  logout: async (req, res) => {
    const all = req.body?.all === true;
    const userId = await authService.logout(req.cookies?.[REFRESH_COOKIE], { all });
    if (all && userId) ctx.emitter.in(room.user(userId)).disconnectSockets(true);
    res.clearCookie(REFRESH_COOKIE, { ...cookieOptions(), maxAge: undefined });
    res.status(204).end();
  },

  me: async (req, res) => {
    const user = await User.findById(req.user.id);
    if (!user) throw new HttpError(404, 'Không tìm thấy người dùng', 'NOT_FOUND');
    res.json({ user: user.toPublic() });
  },
});

module.exports.REFRESH_COOKIE = REFRESH_COOKIE;
