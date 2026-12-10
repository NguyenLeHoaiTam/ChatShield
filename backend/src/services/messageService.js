// Vòng đời một tin nhắn: tạo 'pending' → publishMessage() (được duyệt) hoặc finalizeHidden()
// (bị chặn / chờ duyệt / lỗi). DESIGN 8.
//
// Bất biến:
//   I1  mọi kênh có thể lộ nội dung (new_message, conversation_updated, unreadCount, delivered, push)
//       CHỈ mở trong publishMessage()
//   I3  người nhận không phân biệt được tin bị chặn / chờ duyệt / lỗi
//   I5  chuyển trạng thái bằng update có điều kiện: job chạy lại hay 2 admin bấm cùng lúc thì ai
//       đến sau dừng, không giao tin 2 lần
//
// `ctx` = { redis, emitter, queues }. emitter là `io` (API) hoặc redis-emitter (worker), cùng giao
// diện .to().except().emit(). Truyền ctx tường minh thay vì biến toàn cục để test chạy được nhiều
// instance API + worker trong cùng một process.
const mongoose = require('mongoose');
const Message = require('../models/Message');
const Conversation = require('../models/Conversation');
const presence = require('./presenceService');
const mediaService = require('./mediaService');
const hashCache = require('../moderation/tier1/hashCache');
const { hasVapidKeys } = require('../config/webPush');
const { QUEUE_NAMES } = require('./queueService');
const { getModerationConfig } = require('../moderation/config');
const { room, LAST_MESSAGE_PREVIEW_LENGTH } = require('../config/constants');
const { toPreview } = require('../utils/text');
const { sameId, toObjectId } = require('../utils/objectId');
const logger = require('../utils/logger');

// ===== DTO =====

/**
 * Bản gửi cho client. Người gửi xem tin của chính mình thì có thêm tóm tắt `moderation`
 * (trạng thái, danh mục khi bị chặn, lỗi). KHÔNG bao giờ trả `results` (bằng chứng nội bộ) cho user.
 * Link media (presigned) do toMessageDTOAsync gắn thêm khi người xem được phép.
 */
const toMessageDTO = (msg, viewerId = null) => {
  const m = msg.media;
  const dto = {
    _id: msg._id,
    conversationId: msg.conversationId,
    senderId: msg.senderId,
    type: msg.type,
    text: msg.text ?? null,
    media: m
      ? {
          mimeType: m.mimeType ?? null,
          size: m.size ?? null,
          width: m.width ?? null,
          height: m.height ?? null,
          durationSec: m.durationSec ?? null,
          hasThumbnail: Boolean(m.thumbnailKey),
        }
      : null,
    sortAt: msg.sortAt,
    publishedAt: msg.publishedAt ?? null,
    createdAt: msg.createdAt,
  };
  if (viewerId && sameId(msg.senderId, viewerId)) {
    const mod = msg.moderation ?? {};
    dto.clientMessageId = msg.clientMessageId ?? null;
    dto.moderation = {
      status: mod.status,
      attempt: mod.attempt ?? 1,
      category: mod.final?.category ?? null,
      error: mod.error ? { code: mod.error.code, retryable: mod.error.retryable, message: mod.error.message } : null,
    };
  }
  return dto;
};

/** DTO + link media (presigned GET 10 phút) nếu người xem được phép (DESIGN 15). */
const toMessageDTOAsync = (msg, viewerId = null) => mediaService.decorateDTO(toMessageDTO(msg, viewerId), msg, viewerId);

const previewOf = (msg) => {
  if (msg.type === 'image') return '[Ảnh]';
  if (msg.type === 'video') return '[Video]';
  return toPreview(msg.text ?? '', LAST_MESSAGE_PREVIEW_LENGTH);
};

/** Payload của message_status gửi tới mọi tab của người gửi. */
const statusPayload = async (msg) => ({
  messageId: msg._id,
  clientMessageId: msg.clientMessageId ?? null,
  conversationId: msg.conversationId,
  status: msg.moderation.status,
  // Client xếp thứ tự cập nhật theo attempt: attempt lớn hơn thắng; cùng attempt thì trạng thái
  // cuối (approved / blocked / review / error) thắng 'pending'. Ack và message_status có thể tới
  // lệch thứ tự vì đi 2 đường khác nhau.
  attempt: msg.moderation.attempt ?? 1,
  category: msg.moderation.final?.category ?? null,
  error: msg.moderation.error ?? null,
  message: await toMessageDTOAsync(msg, msg.senderId),
});

const mediaSendingPayload = (msg, active) => ({
  conversationId: String(msg.conversationId),
  userId: String(msg.senderId),
  kind: msg.type,
  active,
  ...(active ? { ttlMs: getModerationConfig().limits.mediaSending.ttlMs } : {}),
});

/** media_sending tới người nhận (không tới các tab của người gửi) */
const emitMediaSending = (ctx, msg, active) => {
  if (msg.type === 'text') return;
  ctx.emitter
    .to(room.conv(String(msg.conversationId)))
    .except(room.user(String(msg.senderId)))
    .emit('media_sending', mediaSendingPayload(msg, active));
};

// Giá trị do người dùng / provider đưa vào phải bọc $literal trong pipeline update:
// chuỗi bắt đầu bằng '$' (vd ghi chú "$100") sẽ bị hiểu là đường dẫn field.
const lit = (v) => ({ $literal: v });

const appendHistory = (entry) => ({
  $concatArrays: [{ $ifNull: ['$moderation.history', []] }, [{ ...entry, at: '$$NOW' }]],
});
const appendResultsExpr = (results) => ({
  $concatArrays: [{ $ifNull: ['$moderation.results', []] }, lit(results)],
});

/** Điều kiện chuyển trạng thái: đúng trạng thái nguồn, và (nếu có) đúng lượt chạy pipeline */
const transitionFilter = (messageId, fromStatuses, attempt) => ({
  _id: messageId,
  'moderation.status': { $in: fromStatuses },
  ...(attempt !== undefined && attempt !== null ? { 'moderation.attempt': attempt } : {}),
});

/** Trạng thái ngay trước lần chuyển vừa ghi (phần tử áp chót của history) */
const previousStatus = (msg) => msg.moderation?.history?.at(-2)?.status ?? null;

/** Tin vừa rời hàng chờ (admin quyết định, hoặc recheck tự kết luận) → trang admin bỏ khỏi danh sách */
const emitLeftReview = (ctx, msg) => {
  if (previousStatus(msg) === 'review') ctx.emitter.to(room.admins).emit('review_queue_changed', { removed: [String(msg._id)] });
};

/** Ghi kết luận vào MediaHash (tầng 1 cho lần gửi lại / forward sau). Lỗi ở đây không chặn luồng chính. */
const recordMediaHash = (msg, verdict, { source, category = null, decidedBy = null }) => {
  if (!msg.media?.sha256 || msg.type === 'text') return;
  hashCache
    .record({
      sha256: msg.media.sha256,
      kind: msg.type,
      verdict,
      category,
      source,
      thresholdsVersion: getModerationConfig().versions.thresholds,
      messageId: msg._id,
      decidedBy,
    })
    .catch((error) => logger.warn({ err: error.message }, 'Không ghi được MediaHash'));
};

// ===== publishMessage: tin được duyệt (DESIGN 8.2) =====

/**
 * @param {object} ctx
 * @param {string} messageId
 * @param {object} opts
 * @param {'system'|'admin'} [opts.decidedBy]
 * @param {1|2|3} opts.tier
 * @param {object[]} [opts.results]     ModerationResult của lần chạy này
 * @param {string} [opts.reviewerId]
 * @param {string} [opts.note]
 * @param {string[]} [opts.fromStatuses]
 * @param {number} [opts.attempt]       chỉ duyệt nếu tin vẫn ở đúng lượt chạy này
 * @param {boolean} [opts.postcheck]    text do dự phòng cho qua → hậu kiểm khi provider chính sống lại (9.4.4)
 * @param {boolean} [opts.recordHash]   media: ghi SHA-256 vào danh sách đã duyệt (mặc định có; admin tắt được)
 * @returns {Promise<object|null>} tin sau khi duyệt, null nếu đã có ai quyết định trước [I5]
 */
const publishMessage = async (ctx, messageId, opts) => {
  const { decidedBy = 'system', tier, results = [], reviewerId = null, note = null, attempt, postcheck = false, recordHash = true } = opts;
  const fromStatuses = opts.fromStatuses ?? ['pending', 'review'];

  // 1. Update có điều kiện. $$NOW = giờ của MongoDB: mọi worker dùng chung một đồng hồ.
  //    fanoutPending: bước 2–3 chưa xong; process chết giữa chừng thì sweeper chạy lại phần đó.
  const msg = await Message.findOneAndUpdate(
    transitionFilter(messageId, fromStatuses, attempt),
    [
      {
        $set: {
          'moderation.status': 'approved',
          publishedAt: '$$NOW',
          sortAt: '$$NOW',
          fanoutPending: true,
          'moderation.final': {
            decision: 'allow',
            decidedBy: lit(decidedBy),
            decidedAt: '$$NOW',
            tier: lit(tier),
            category: lit(null),
            reviewerId: lit(reviewerId ? toObjectId(reviewerId) : null),
          },
          'moderation.error': lit(null),
          'moderation.results': appendResultsExpr(results),
          'moderation.history': appendHistory({
            status: 'approved',
            by: lit(decidedBy),
            actorId: lit(reviewerId ? toObjectId(reviewerId) : null),
            note: lit(note),
          }),
          'moderation.claim': lit(null),
          ...(postcheck ? { 'moderation.postcheck': lit({ status: 'pending', checkedAt: null, result: null }) } : {}),
        },
      },
    ],
    { returnDocument: 'after', updatePipeline: true, lean: true }
  );
  if (!msg) return null;

  if (recordHash) recordMediaHash(msg, 'approved', { source: decidedBy === 'admin' ? 'admin' : 'system', decidedBy: reviewerId });
  emitLeftReview(ctx, msg);
  await fanoutPublished(ctx, msg);
  logger.debug({ messageId: String(msg._id), decidedBy, tier }, 'publish');
  return msg;
};

/**
 * Bước 2–3 của publishMessage: cập nhật phòng rồi phát event. CHẠY LẠI ĐƯỢC: phòng nhớ 50 tin vừa
 * publish (recentPublished), nên chạy lần 2 không cộng unreadCount 2 lần; event phát lại thì client
 * gộp theo _id.
 */
const fanoutPublished = async (ctx, msg) => {
  const convId = String(msg.conversationId);
  const senderId = String(msg.senderId);

  // 2. Conversation: logic chống race của chat-service, so theo publishedAt
  const conv = await Conversation.findById(convId).select('participants.userId').lean();
  const memberIds = (conv?.participants ?? []).map((p) => String(p.userId));
  const online = await presence.onlineAmong(ctx.redis, memberIds);
  const onlineOthers = memberIds.filter((id) => id !== senderId && online.has(id));

  const lastMessage = {
    messageId: msg._id,
    type: msg.type,
    preview: previewOf(msg),
    senderId: msg.senderId,
    publishedAt: msg.publishedAt,
  };
  const notYetCounted = { recentPublished: { $ne: msg._id } };
  const participantsUpdate = {
    $inc: { 'participants.$[other].unreadCount': 1 },
    $max: { 'participants.$[online].lastDeliveredAt': msg.publishedAt },
    $push: { recentPublished: { $each: [msg._id], $slice: -50 } },
  };
  const updateOpts = {
    returnDocument: 'after',
    timestamps: false,
    lean: true,
    arrayFilters: [
      { 'other.userId': { $ne: msg.senderId } },
      { 'online.userId': { $in: onlineOthers.map(toObjectId) } },
    ],
  };
  let updated = await Conversation.findOneAndUpdate(
    { _id: convId, ...notYetCounted, 'lastMessage.publishedAt': { $not: { $gt: msg.publishedAt } } },
    { ...participantsUpdate, $set: { lastMessage, updatedAt: msg.publishedAt } },
    updateOpts
  );
  if (!updated) {
    // Đã có tin mới hơn được publish: giữ lastMessage, nhưng tin này vẫn là 1 tin chưa đọc
    updated = await Conversation.findOneAndUpdate({ _id: convId, ...notYetCounted }, participantsUpdate, updateOpts);
  }
  if (!updated) {
    // Đã tính tin này rồi (đang chạy lại fan-out dở dang): chỉ phát lại event
    updated = await Conversation.findById(convId).lean();
  }

  // 3. Phát event. new_message không gửi cho các tab của người gửi: họ đã nhận qua message_status
  const { emitter } = ctx;
  emitter.to(room.conv(convId)).except(room.user(senderId)).emit('new_message', await toMessageDTOAsync(msg));
  emitter.to(room.user(senderId)).emit('message_status', await statusPayload(msg));
  for (const p of updated?.participants ?? []) {
    emitter.to(room.user(String(p.userId))).emit('conversation_updated', {
      conversationId: convId,
      lastMessage: updated.lastMessage,
      updatedAt: updated.updatedAt,
      unreadCount: p.unreadCount,
      membersOnline: [...online],
    });
  }
  for (const otherId of onlineOthers) {
    emitter.to(room.user(senderId)).emit('messages_delivered', {
      conversationId: convId,
      userId: otherId,
      deliveredAt: msg.publishedAt,
    });
  }
  emitMediaSending(ctx, msg, false);

  // 4. Thành viên không đang xem phòng → queue 'notify' (web push). Lỗi ở đây không chặn việc giao tin.
  await enqueueNotify(ctx, msg, memberIds.filter((id) => id !== senderId)).catch((error) =>
    logger.warn({ err: error.message, messageId: String(msg._id) }, 'Không đẩy được job notify')
  );
  await Message.updateOne({ _id: msg._id }, { $unset: { fanoutPending: 1 } });
};

/**
 * Web push cho người không đang xem phòng (DESIGN 8.2 bước 4). jobId theo tin: fan-out chạy lại (sweeper)
 * không push 2 lần trong lúc job còn trong queue. Server chưa có VAPID key thì bỏ qua luôn.
 */
const enqueueNotify = async (ctx, msg, others) => {
  if (!others.length || !hasVapidKeys() || !ctx.queues) return;
  const viewing = await presence.viewersAmong(ctx.redis, others, String(msg.conversationId));
  const recipients = others.filter((id) => !viewing.has(id));
  if (!recipients.length) return;
  await ctx.queues.get(QUEUE_NAMES.notify).add(
    'notify',
    { messageId: String(msg._id), recipients },
    { jobId: `notify-${msg._id}`, attempts: 3, removeOnComplete: { age: 3600 }, removeOnFail: { age: 24 * 3600 } }
  );
};

// ===== finalizeHidden: bị chặn / chờ duyệt / lỗi (DESIGN 8.3) =====

/**
 * @param {object} ctx
 * @param {string} messageId
 * @param {'blocked'|'review'|'error'} status
 * @param {object} [opts]
 * @param {string[]} [opts.fromStatuses]  mặc định ['pending']; admin chặn tin đang review thì ['review']
 * @param {number} [opts.attempt]         chỉ áp dụng nếu tin vẫn ở đúng lượt chạy này
 * @param {object} [opts.final]           khi blocked: { tier, category, decidedBy, reviewerId }
 * @param {object} [opts.error]           khi error: { code, retryable, message }
 * @param {object[]} [opts.results]
 * @param {'system'|'admin'|'sender'} [opts.by]
 * @param {string} [opts.note]
 * @param {boolean} [opts.recordHash]   blocked + media: ghi SHA-256 vào danh sách chặn (mặc định có)
 */
const finalizeHidden = async (ctx, messageId, status, opts = {}) => {
  if (!['blocked', 'review', 'error'].includes(status)) throw new Error(`finalizeHidden: status "${status}"`);
  const { fromStatuses = ['pending'], attempt, final = null, error = null, results = [], by = 'system', note = null, recordHash = true } = opts;
  const actorId = final?.reviewerId ? toObjectId(final.reviewerId) : null;

  const set = {
    'moderation.status': status,
    'moderation.results': appendResultsExpr(results),
    'moderation.history': appendHistory({ status, by: lit(by), actorId: lit(actorId), note: lit(note) }),
    'moderation.claim': lit(null),
  };
  if (status === 'blocked') {
    set['moderation.final'] = {
      decision: 'block',
      decidedBy: lit(final?.decidedBy ?? 'system'),
      decidedAt: '$$NOW',
      tier: lit(final?.tier ?? 2),
      category: lit(final?.category ?? null),
      reviewerId: lit(actorId),
    };
  }
  if (status === 'error') {
    set['moderation.error'] = lit({
      code: error?.code ?? 'UNKNOWN',
      retryable: Boolean(error?.retryable),
      message: error?.message ?? 'Không gửi được tin nhắn',
    });
  }

  const msg = await Message.findOneAndUpdate(transitionFilter(messageId, fromStatuses, attempt), [{ $set: set }], {
    returnDocument: 'after',
    updatePipeline: true,
    lean: true,
  });
  if (!msg) return null; // [I5]

  const { emitter } = ctx;
  // KHÔNG đụng Conversation, KHÔNG new_message, KHÔNG push, KHÔNG unreadCount [I1]
  emitter.to(room.user(String(msg.senderId))).emit('message_status', await statusPayload(msg));
  // GIỐNG HỆT lúc tin được duyệt hoặc người gửi huỷ: người nhận không phân biệt được [I3]
  emitMediaSending(ctx, msg, false);
  if (status === 'review') {
    emitter.to(room.admins).emit('review_queue_changed', { added: [String(msg._id)] });
  } else {
    emitLeftReview(ctx, msg);
  }
  if (status === 'blocked' && recordHash) {
    recordMediaHash(msg, 'blocked', {
      source: final?.decidedBy === 'admin' ? 'admin' : 'system',
      category: final?.category ?? null,
      decidedBy: final?.reviewerId ?? null,
    });
  }
  return msg;
};

/** Ghi thêm kết quả vào tin (vd kết quả tổng của video sau khi một khung đã chặn tin). */
const appendResults = (messageId, results) =>
  Message.updateOne({ _id: messageId }, { $push: { 'moderation.results': { $each: results } } });

// ===== Gửi tin và thử lại (gọi từ socket handler) =====

/**
 * Bước 4–9 của DESIGN 8.1 (validate, kiểm tra thành viên, giữ phiếu upload do handler làm trước).
 * @param {object} p
 * @param {object|null} [p.media]          ảnh / video: { key, mimeType, size, originalName }
 * @param {(msg) => Promise|void} [p.onCreated]  báo 'pending' cho các tab khác TRƯỚC khi đẩy job
 * @returns {Promise<{ message: object, duplicate: boolean }>}
 */
const createPending = async (ctx, { conversationId, senderId, type, text = null, media = null, clientMessageId, onCreated }) => {
  const now = new Date();
  let msg;
  try {
    msg = await Message.create({
      conversationId,
      senderId,
      type,
      text,
      media,
      ...(clientMessageId != null ? { clientMessageId } : {}),
      sortAt: now,
      moderation: {
        status: 'pending',
        attempt: 1,
        pendingAt: now,
        history: [{ status: 'pending', at: now, by: 'sender', actorId: senderId }],
      },
    });
  } catch (error) {
    // E11000 trên { conversationId, senderId, clientMessageId } = lần GỬI LẠI của tin đã lưu
    // (ack lần trước bị mất). Trả tin cũ kèm trạng thái HIỆN TẠI, không làm lại gì.
    if (error.code === 11000 && clientMessageId != null) {
      const existing = await Message.findOne({ conversationId, senderId, clientMessageId }).lean();
      if (existing) return { message: existing, duplicate: true };
    }
    throw error;
  }

  // Chỉ cập nhật PHẦN CỦA NGƯỜI GỬI: đã gửi tin = đã đọc mọi tin trước đó (như chat-service).
  // KHÔNG đụng lastMessage, KHÔNG đụng phần của người khác [I1]
  await Conversation.updateOne(
    { _id: conversationId },
    {
      $set: { 'participants.$[me].unreadCount': 0 },
      $max: { 'participants.$[me].lastReadAt': now, 'participants.$[me].lastDeliveredAt': now },
    },
    { arrayFilters: [{ 'me.userId': toObjectId(senderId) }], timestamps: false }
  );

  // Báo các tab khác TRƯỚC khi đẩy job: worker có thể duyệt xong rất nhanh, 'approved' phải tới sau
  const lean = msg.toObject();
  await onCreated?.(lean);

  const after = await enqueueOrFail(ctx, lean);
  // Ảnh / video: người nhận thấy "A đang gửi ảnh…" trong lúc kiểm duyệt (8.1 bước 8). Bất kể kết quả là
  // gì, dòng này sẽ tắt bằng media_sending { active: false } giống hệt nhau [I3]
  if (after.moderation.status === 'pending') emitMediaSending(ctx, after, true);
  return { message: after, duplicate: false };
};

/** Đẩy job kiểm duyệt; Redis sập → tin chuyển 'error' (retryable), sweeper đẩy lại sau (DESIGN 8.1 bước 7). */
const enqueueOrFail = async (ctx, msg) => {
  try {
    await ctx.queues.enqueueModeration(msg.type, msg._id, msg.moderation.attempt);
    return msg;
  } catch (error) {
    logger.error({ messageId: String(msg._id), err: error.message }, 'Không đẩy được job kiểm duyệt');
    const failed = await finalizeHidden(ctx, msg._id, 'error', {
      error: { code: 'QUEUE_UNAVAILABLE', retryable: true, message: 'Chưa kiểm tra được tin nhắn' },
    });
    return failed ?? (await Message.findById(msg._id).lean());
  }
};

/** Người gửi bấm "Thử lại" (DESIGN 8.4). Chỉ tin của mình, status 'error' và retryable. */
const retryMessage = async (ctx, { messageId, senderId }) => {
  const now = new Date();
  const msg = await Message.findOneAndUpdate(
    {
      _id: messageId,
      senderId: toObjectId(senderId),
      'moderation.status': 'error',
      'moderation.error.retryable': true,
    },
    {
      $set: { 'moderation.status': 'pending', 'moderation.error': null, 'moderation.pendingAt': now, 'moderation.requeues': 0 },
      $inc: { 'moderation.attempt': 1 },
      $push: { 'moderation.history': { status: 'pending', at: now, by: 'sender', actorId: toObjectId(senderId) } },
    },
    { returnDocument: 'after', lean: true }
  );
  if (!msg) return null;
  ctx.emitter.to(room.user(String(senderId))).emit('message_status', await statusPayload(msg));
  // jobId mới (attempt + 1): job cũ có thể còn trong tập failed của BullMQ, add trùng jobId bị bỏ qua
  const after = await enqueueOrFail(ctx, msg);
  if (after.moderation.status === 'pending') emitMediaSending(ctx, after, true);
  return after;
};

const isValidId = (id) => mongoose.isObjectIdOrHexString(id);

module.exports = {
  publishMessage,
  fanoutPublished,
  finalizeHidden,
  appendResults,
  createPending,
  retryMessage,
  toMessageDTO,
  toMessageDTOAsync,
  statusPayload,
  emitMediaSending,
  previewOf,
  isValidId,
};
