// State chat thuần (không React) để test được. Quy tắc gộp tin (DESIGN 7.2, 8.6):
//   - khoá tin = _id; tin vừa gửi chưa có _id dùng khoá tạm "local:<clientMessageId>", có ack / message_status thì thay
//   - ack và message_status đi 2 đường nên có thể tới lệch thứ tự: bản có attempt lớn hơn thắng; cùng attempt thì
//     trạng thái "sau" thắng (pending < review / error < approved / blocked)
//   - xếp theo (sortAt, _id): tin được duyệt có sortAt = lúc duyệt nên "nhảy" xuống cuối, khớp với người nhận

export const initialState = {
  me: null,
  conversations: {},
  inboxLoaded: false,
  rooms: {},
  online: {},
  typing: {},
  sending: {},
};

const emptyRoom = () => ({ byKey: {}, keys: [], loaded: false, hasMore: false, nextBefore: null, nextBeforeId: null });

const STATUS_RANK = { pending: 0, review: 1, error: 1, approved: 2, blocked: 2 };

export const localKey = (clientMessageId) => `local:${clientMessageId}`;
export const keyOf = (m) => (m._id ? String(m._id) : localKey(m.clientMessageId));

/** Bản mới có được thay bản cũ không */
export const shouldReplace = (old, incoming) => {
  if (!old) return true;
  if (!old._id) return true; // bản tạm (đang upload / chờ ack)
  const om = old.moderation;
  const im = incoming.moderation;
  if (!om || !im) return Boolean(im) || !om; // tin của người khác: không có moderation, luôn là approved
  const oa = om.attempt ?? 1;
  const ia = im.attempt ?? 1;
  if (ia !== oa) return ia > oa;
  return (STATUS_RANK[im.status] ?? 0) >= (STATUS_RANK[om.status] ?? 0);
};

const time = (v) => (v ? new Date(v).getTime() : 0);

export const compareMessages = (a, b) => {
  const d = time(a.sortAt) - time(b.sortAt);
  if (d) return d;
  // ObjectId hex tăng theo thời gian tạo; tin tạm (chưa có _id) xếp sau
  const ai = a._id ? String(a._id) : '~';
  const bi = b._id ? String(b._id) : '~';
  return ai < bi ? -1 : ai > bi ? 1 : 0;
};

const sortKeys = (byKey) =>
  Object.keys(byKey).sort((x, y) => compareMessages(byKey[x], byKey[y]));

/** Gộp một tin vào phòng (trả phòng mới, không sửa phòng cũ) */
const mergeInto = (room, incoming) => {
  const byKey = { ...room.byKey };
  const key = keyOf(incoming);
  let old = byKey[key];
  if (incoming._id && incoming.clientMessageId) {
    const lk = localKey(incoming.clientMessageId);
    if (byKey[lk]) {
      old = old ?? byKey[lk];
      delete byKey[lk];
    }
  }
  if (shouldReplace(old, incoming)) {
    // Giữ ảnh xem trước lấy từ file trên máy: hiện ngay, không phải chờ tải link mới
    byKey[key] = { ...incoming, conversationId: String(incoming.conversationId), previewUrl: old?.previewUrl ?? incoming.previewUrl ?? null };
  } else if (old && !byKey[key]) {
    byKey[key] = { ...old, _id: incoming._id };
  }
  return byKey;
};

const withMessages = (state, conversationId, messages, extra = {}) => {
  const id = String(conversationId);
  const room = state.rooms[id] ?? emptyRoom();
  let byKey = room.byKey;
  for (const m of messages) byKey = mergeInto({ byKey }, m);
  return { ...state, rooms: { ...state.rooms, [id]: { ...room, ...extra, byKey, keys: sortKeys(byKey) } } };
};

const patchConversation = (state, id, fn) => {
  const conv = state.conversations[id];
  if (!conv) return state;
  return { ...state, conversations: { ...state.conversations, [id]: fn(conv) } };
};

const maxDate = (a, b) => (!a ? b : !b ? a : time(a) >= time(b) ? a : b);

export function chatReducer(state, action) {
  switch (action.type) {
    case 'RESET':
      return { ...initialState, me: action.me ?? null };

    case 'INBOX_LOADED': {
      const conversations = { ...state.conversations };
      for (const c of action.items) conversations[String(c._id)] = { ...conversations[String(c._id)], ...c, _id: String(c._id) };
      return { ...state, conversations, inboxLoaded: true };
    }

    case 'CONVERSATION_UPSERT': {
      const c = action.conversation;
      const id = String(c._id);
      return { ...state, conversations: { ...state.conversations, [id]: { ...state.conversations[id], ...c, _id: id } } };
    }

    case 'CONVERSATION_UPDATED': {
      const p = action.payload;
      const id = String(p.conversationId);
      const online = { ...state.online };
      for (const uid of p.membersOnline ?? []) online[String(uid)] = true;
      const next = patchConversation({ ...state, online }, id, (c) => ({
        ...c,
        lastMessage: p.lastMessage ?? c.lastMessage,
        updatedAt: p.updatedAt ?? c.updatedAt,
        unreadCount: action.read ? 0 : p.unreadCount ?? c.unreadCount,
      }));
      return next;
    }

    case 'MARK_READ_LOCAL':
      return patchConversation(state, String(action.conversationId), (c) => (c.unreadCount ? { ...c, unreadCount: 0 } : c));

    case 'MESSAGES_PAGE': {
      const id = String(action.conversationId);
      const room = state.rooms[id] ?? emptyRoom();
      const extra = { loaded: true };
      // Trang mới nhất lần đầu / trang cũ hơn: cập nhật con trỏ "xem tin cũ". Lượt bù tin khi reconnect thì không.
      if (action.mode === 'older' || (action.mode === 'latest' && !room.loaded)) {
        Object.assign(extra, { hasMore: action.hasMore, nextBefore: action.nextBefore ?? null, nextBeforeId: action.nextBeforeId ?? null });
      }
      return withMessages(state, id, action.messages, extra);
    }

    case 'MESSAGE_UPSERT':
      return withMessages(state, action.message.conversationId, [action.message]);

    case 'LOCAL_MESSAGE_PATCH': {
      const id = String(action.conversationId);
      const room = state.rooms[id];
      const old = room?.byKey[action.key];
      if (!old) return state;
      const byKey = { ...room.byKey, [action.key]: { ...old, ...action.patch } };
      return { ...state, rooms: { ...state.rooms, [id]: { ...room, byKey, keys: sortKeys(byKey) } } };
    }

    case 'LOCAL_MESSAGE_REMOVE': {
      const id = String(action.conversationId);
      const room = state.rooms[id];
      if (!room?.byKey[action.key]) return state;
      const byKey = { ...room.byKey };
      delete byKey[action.key];
      return { ...state, rooms: { ...state.rooms, [id]: { ...room, byKey, keys: room.keys.filter((k) => k !== action.key) } } };
    }

    case 'RECEIPT': {
      const { conversationId, userId, readAt, deliveredAt } = action;
      const id = String(conversationId);
      if (String(userId) === String(state.me)) {
        // Mình đọc ở tab khác
        return readAt ? patchConversation(state, id, (c) => ({ ...c, unreadCount: 0 })) : state;
      }
      return patchConversation(state, id, (c) => ({
        ...c,
        members: (c.members ?? []).map((m) =>
          String(m.userId) === String(userId)
            ? {
                ...m,
                lastReadAt: readAt ? maxDate(m.lastReadAt, readAt) : m.lastReadAt,
                // Đã xem thì chắc chắn đã nhận
                lastDeliveredAt: maxDate(m.lastDeliveredAt, deliveredAt ?? readAt ?? null),
              }
            : m
        ),
      }));
    }

    case 'PRESENCE_SNAPSHOT': {
      const online = {};
      for (const uid of action.onlineUserIds ?? []) online[String(uid)] = true;
      return { ...state, online };
    }

    case 'PRESENCE': {
      const online = { ...state.online };
      if (action.status === 'online') online[String(action.userId)] = true;
      else delete online[String(action.userId)];
      return { ...state, online };
    }

    case 'TYPING': {
      const id = String(action.conversationId);
      const room = { ...(state.typing[id] ?? {}) };
      if (action.isTyping) room[String(action.userId)] = action.now + 4000;
      else delete room[String(action.userId)];
      return { ...state, typing: { ...state.typing, [id]: room } };
    }

    case 'MEDIA_SENDING': {
      const id = String(action.conversationId);
      const room = { ...(state.sending[id] ?? {}) };
      if (action.active) room[String(action.userId)] = { kind: action.kind, until: action.now + (action.ttlMs ?? 20000) };
      else delete room[String(action.userId)];
      return { ...state, sending: { ...state.sending, [id]: room } };
    }

    case 'EXPIRE': {
      // Dọn "đang nhập…" / "đang gửi ảnh…" quá hạn (người gửi mất mạng giữa chừng)
      const prune = (map, until) => {
        let changed = false;
        const out = {};
        for (const [cid, users] of Object.entries(map)) {
          const kept = Object.fromEntries(Object.entries(users).filter(([, v]) => until(v) > action.now));
          if (Object.keys(kept).length !== Object.keys(users).length) changed = true;
          out[cid] = kept;
        }
        return changed ? out : map;
      };
      const typing = prune(state.typing, (v) => v);
      const sending = prune(state.sending, (v) => v.until);
      return typing === state.typing && sending === state.sending ? state : { ...state, typing, sending };
    }

    default:
      return state;
  }
}

// ===== selectors =====

export const selectInbox = (state) =>
  Object.values(state.conversations).sort((a, b) => time(b.lastMessage?.publishedAt ?? b.updatedAt) - time(a.lastMessage?.publishedAt ?? a.updatedAt));

export const selectMessages = (state, conversationId) => {
  const room = state.rooms[String(conversationId)];
  return room ? room.keys.map((k) => room.byKey[k]) : [];
};

export const selectUnreadTotal = (state) => Object.values(state.conversations).reduce((s, c) => s + (c.unreadCount || 0), 0);

/**
 * Trạng thái giao của tin MÌNH đã được duyệt: 'read' | 'delivered' | 'sent' (DESIGN 7.3).
 * Phòng nhiều người: đủ mọi người mới tính.
 */
export const deliveryState = (message, conversation) => {
  const at = time(message.publishedAt);
  const members = conversation?.members ?? [];
  if (!at || !members.length) return 'sent';
  if (members.every((m) => time(m.lastReadAt) >= at)) return 'read';
  if (members.every((m) => time(m.lastDeliveredAt) >= at)) return 'delivered';
  return 'sent';
};
