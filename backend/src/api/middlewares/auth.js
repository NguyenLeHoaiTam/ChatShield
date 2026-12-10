// requireAuth: header `Authorization: Bearer <access>` (không còn x-user-id của chat-service).
// requireRole: đọc lại role từ DB (cache 30 giây), không chỉ tin claim trong JWT (DESIGN 5.3).
const { authenticate, getAuthState } = require('../../services/authService');
const { HttpError } = require('../../utils/httpError');

const bearer = (req) => {
  const m = /^Bearer\s+(.+)$/i.exec(req.get('authorization') || '');
  return m ? m[1].trim() : null;
};

const requireAuth = async (req, res, next) => {
  const { userId, role } = await authenticate(bearer(req));
  req.user = { id: userId, role };
  next();
};

const requireRole = (role) => async (req, res, next) => {
  const state = await getAuthState(req.user.id);
  if (state?.role !== role) throw new HttpError(403, 'Không đủ quyền', 'FORBIDDEN');
  next();
};

module.exports = { requireAuth, requireRole };
