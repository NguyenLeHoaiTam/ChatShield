const Message = require('../../models/Message');
const conversationService = require('../../services/conversationService');
const { toMessageDTOAsync } = require('../../services/messageService');
const { HttpError } = require('../../utils/httpError');
const { normalizeObjectId, toObjectId } = require('../../utils/objectId');
const { parseCursorDate, cursorFilter } = require('../../utils/cursor');

// POST /conversations/direct { userId } → 201 tạo mới / 200 đã có (giữ hành vi chat-service)
const createDirect = async (req, res) => {
  const { conversation, created } = await conversationService.getOrCreateDirect(req.user.id, req.body?.userId);
  res.status(created ? 201 : 200).json(conversation);
};

const list = async (req, res) => {
  res.json(await conversationService.listInbox(req.user.id));
};

const getOne = async (req, res) => {
  res.json(await conversationService.getOne(req.user.id, req.params.id));
};

/**
 * GET /conversations/:id/messages
 *   ?limit=20                              trang MỚI NHẤT
 *   ?before=<ISO|ms>&beforeId=<ObjectId>   tin CŨ hơn mốc (kéo lên xem lại)
 *   ?after=<ISO|ms>&afterId=<ObjectId>     tin MỚI hơn mốc (bù tin bị lỡ khi reconnect)
 * Cursor theo (sortAt, _id) (DESIGN 8.6). Người khác chỉ thấy tin 'approved'; người gửi thấy
 * thêm tin của chính mình ở mọi trạng thái (I1). Kết quả luôn xếp tăng dần để render.
 */
const getMessages = async (req, res) => {
  const userId = req.user.id;
  const conversationId = normalizeObjectId(req.params.id);
  const { before, beforeId, after, afterId, limit = '20' } = req.query;

  if (!conversationId) throw new HttpError(400, 'conversationId không hợp lệ', 'VALIDATION');
  if (before && after) throw new HttpError(400, 'Chỉ dùng một trong hai: before hoặc after', 'VALIDATION');
  if ((beforeId && !before) || (afterId && !after)) {
    throw new HttpError(400, 'beforeId/afterId phải đi kèm before/after', 'VALIDATION');
  }

  const isAfter = Boolean(after);
  const name = isAfter ? 'after' : 'before';
  const rawDate = isAfter ? after : before;
  const rawId = isAfter ? afterId : beforeId;

  let cursorDate = null;
  if (rawDate) {
    cursorDate = parseCursorDate(rawDate);
    if (!cursorDate) throw new HttpError(400, `Tham số ${name} không hợp lệ`, 'VALIDATION');
  }
  // Id sai phải báo lỗi, không âm thầm bỏ qua: lọc chỉ theo thời gian sẽ sót tin cùng millisecond
  let cursorId = null;
  if (rawId) {
    cursorId = normalizeObjectId(rawId);
    if (!cursorId) throw new HttpError(400, `Tham số ${name}Id không hợp lệ`, 'VALIDATION');
  }

  if (!(await conversationService.isMember(conversationId, userId))) {
    throw new HttpError(404, 'Không tìm thấy phòng chat', 'NOT_FOUND');
  }

  const pageSize = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);
  const filter = {
    conversationId: toObjectId(conversationId),
    $and: [
      { $or: [{ 'moderation.status': 'approved' }, { senderId: toObjectId(userId) }] },
      ...(cursorDate ? [cursorFilter(isAfter ? '$gt' : '$lt', cursorDate, cursorId)] : []),
    ],
  };
  const direction = isAfter ? 1 : -1;
  const docs = await Message.find(filter)
    .sort({ sortAt: direction, _id: direction })
    .limit(pageSize + 1)
    .select('-moderation.results -moderation.history -moderation.postcheck')
    .lean();

  const hasMore = docs.length > pageSize;
  const page = docs.slice(0, pageSize);
  const edge = page[page.length - 1];
  // Tin ảnh / video kèm sẵn link presigned (10 phút) nếu người xem được phép (DESIGN 15)
  const messages = await Promise.all((isAfter ? page : page.reverse()).map((m) => toMessageDTOAsync(m, userId)));

  if (isAfter) {
    return res.json({
      messages,
      hasMore,
      nextAfter: hasMore && edge ? edge.sortAt : null,
      nextAfterId: hasMore && edge ? edge._id : null,
    });
  }
  return res.json({
    messages,
    hasMore,
    nextBefore: hasMore && edge ? edge.sortAt : null,
    nextBeforeId: hasMore && edge ? edge._id : null,
  });
};

module.exports = { createDirect, list, getOne, getMessages };
