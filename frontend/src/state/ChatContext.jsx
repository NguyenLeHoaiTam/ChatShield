// Kết nối socket + state chat cho người đã đăng nhập. Các quy tắc quan trọng:
//   - mỗi lần kết nối (kể cả kết nối lại) thì vào lại phòng đang xem và bù tin bị lỡ (after = sortAt − 5 giây, 8.6)
//   - tab bị ẩn thì rời phòng (leave_conversation): tin tới lúc không nhìn màn hình vẫn được web push;
//     hiện lại thì vào lại phòng + bù tin + đánh dấu đã đọc
//   - "đã đọc" chỉ gửi khi phòng đang mở VÀ tab đang hiện
import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { api } from '../lib/api';
import { createSocket, emitAck } from '../lib/socket';
import { uploadMedia, validateFile, kindOf } from '../lib/upload';
import { chatReducer, initialState, localKey, selectUnreadTotal } from './chatReducer';
import { useAuth } from './AuthContext';

const ChatContext = createContext(null);

const PAGE = 30;
const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
const visible = () => document.visibilityState === 'visible';

export function ChatProvider({ children }) {
  const { user, expire } = useAuth();
  const me = String(user._id);
  const [state, dispatch] = useReducer(chatReducer, { ...initialState, me });
  const stateRef = useRef(state);
  stateRef.current = state;
  const [socket, setSocket] = useState(null);
  const [connected, setConnected] = useState(false);
  const activeRef = useRef(null); // phòng đang mở trên màn hình
  const joinedRef = useRef(null); // phòng socket đang join (null khi tab ẩn)
  const uploadsRef = useRef(new Map()); // clientMessageId → AbortController

  // ---------- tải dữ liệu ----------

  const loadInbox = useCallback(async () => {
    try {
      dispatch({ type: 'INBOX_LOADED', items: await api('/conversations') });
    } catch {
      /* lỗi mạng: lần kết nối sau tải lại */
    }
  }, []);

  const ensureConversation = useCallback(async (id) => {
    if (stateRef.current.conversations[id]) return stateRef.current.conversations[id];
    const conv = await api(`/conversations/${id}`);
    dispatch({ type: 'CONVERSATION_UPSERT', conversation: conv });
    return conv;
  }, []);

  /** Bù tin bị lỡ: trang mới nhất (cập nhật trạng thái tin của mình) + mọi tin sau mốc (sortAt cuối − 5 giây) */
  const catchUp = useCallback(async (id) => {
    const room = stateRef.current.rooms[id];
    if (!room?.loaded) return;
    const latest = await api(`/conversations/${id}/messages`, { query: { limit: 50 } });
    dispatch({ type: 'MESSAGES_PAGE', conversationId: id, mode: 'merge', messages: latest.messages });
    const last = room.keys.map((k) => room.byKey[k]).filter((m) => m._id).at(-1);
    if (!last) return;
    let after = new Date(new Date(last.sortAt).getTime() - 5000).toISOString();
    let afterId;
    for (let i = 0; i < 20; i += 1) {
      const page = await api(`/conversations/${id}/messages`, { query: { after, afterId, limit: 100 } }); // eslint-disable-line no-await-in-loop
      dispatch({ type: 'MESSAGES_PAGE', conversationId: id, mode: 'merge', messages: page.messages });
      if (!page.hasMore) break;
      after = page.nextAfter;
      afterId = page.nextAfterId;
    }
  }, []);

  const markRead = useCallback(
    (id) => {
      if (!socket?.connected || !visible() || activeRef.current !== id) return;
      socket.emit('mark_as_read', { conversationId: id });
      dispatch({ type: 'MARK_READ_LOCAL', conversationId: id });
    },
    [socket]
  );

  const join = useCallback(
    async (id) => {
      if (!socket?.connected) return;
      joinedRef.current = id;
      const ack = await emitAck(socket, 'join_conversation', { conversationId: id });
      if (ack?.error && joinedRef.current === id) joinedRef.current = null;
    },
    [socket]
  );

  const leave = useCallback(() => {
    const id = joinedRef.current;
    joinedRef.current = null;
    if (id && socket?.connected) socket.emit('leave_conversation', { conversationId: id });
  }, [socket]);

  // ---------- socket ----------

  useEffect(() => {
    const s = createSocket({ onAuthLost: expire });
    let first = true;
    s.on('connect', () => {
      setConnected(true);
      loadInbox();
      const id = activeRef.current;
      if (id && visible()) {
        joinedRef.current = id;
        emitAck(s, 'join_conversation', { conversationId: id }).then(() => {
          s.emit('mark_as_read', { conversationId: id });
          dispatch({ type: 'MARK_READ_LOCAL', conversationId: id });
        });
        if (!first) catchUp(id).catch(() => {});
      }
      first = false;
    });
    s.on('disconnect', () => {
      setConnected(false);
      joinedRef.current = null;
    });
    s.on('new_message', (m) => {
      dispatch({ type: 'MESSAGE_UPSERT', message: m });
      const id = String(m.conversationId);
      if (activeRef.current === id && visible()) {
        s.emit('mark_as_read', { conversationId: id });
        dispatch({ type: 'MARK_READ_LOCAL', conversationId: id });
      }
    });
    s.on('message_status', (p) => {
      if (p.message) dispatch({ type: 'MESSAGE_UPSERT', message: p.message });
    });
    s.on('conversation_updated', async (p) => {
      const id = String(p.conversationId);
      // Phòng mới (người khác vừa nhắn lần đầu) → tải thông tin phòng
      if (!stateRef.current.conversations[id]) {
        try {
          dispatch({ type: 'CONVERSATION_UPSERT', conversation: await api(`/conversations/${id}`) });
        } catch {
          return;
        }
      }
      const viewing = activeRef.current === id && visible();
      dispatch({ type: 'CONVERSATION_UPDATED', payload: p, read: viewing });
      if (viewing && p.unreadCount > 0) s.emit('mark_as_read', { conversationId: id });
    });
    s.on('messages_read', (p) => dispatch({ type: 'RECEIPT', conversationId: p.conversationId, userId: p.readerId, readAt: p.readAt }));
    s.on('messages_delivered', (p) => dispatch({ type: 'RECEIPT', conversationId: p.conversationId, userId: p.userId, deliveredAt: p.deliveredAt }));
    s.on('user_status_snapshot', (p) => dispatch({ type: 'PRESENCE_SNAPSHOT', onlineUserIds: p.onlineUserIds }));
    s.on('user_status_changed', (p) => dispatch({ type: 'PRESENCE', userId: p.userId, status: p.status }));
    s.on('user_typing', (p) => dispatch({ type: 'TYPING', conversationId: p.conversationId, userId: p.userId, isTyping: p.isTyping, now: Date.now() }));
    s.on('media_sending', (p) => dispatch({ type: 'MEDIA_SENDING', ...p, now: Date.now() }));
    setSocket(s);
    s.connect();
    const ticker = setInterval(() => dispatch({ type: 'EXPIRE', now: Date.now() }), 1000);
    return () => {
      clearInterval(ticker);
      s.removeAllListeners();
      s.disconnect();
      for (const c of uploadsRef.current.values()) c.abort();
    };
  }, [expire, loadInbox, catchUp]);

  // Tab ẩn → rời phòng (để được web push); hiện lại → vào lại, bù tin, đánh dấu đã đọc
  useEffect(() => {
    const onVisibility = () => {
      const id = activeRef.current;
      if (!id) return;
      if (visible()) {
        join(id).then(() => markRead(id));
        catchUp(id).catch(() => {});
      } else {
        leave();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [join, leave, markRead, catchUp]);

  // Số tin chưa đọc trên tiêu đề tab
  const unread = selectUnreadTotal(state);
  useEffect(() => {
    document.title = unread ? `(${unread}) ChatShield` : 'ChatShield';
  }, [unread]);

  // ---------- hành động ----------

  const openConversation = useCallback(
    async (id) => {
      if (activeRef.current === id) return;
      leave();
      activeRef.current = id;
      await ensureConversation(id);
      if (visible()) await join(id);
      const room = stateRef.current.rooms[id];
      if (!room?.loaded) {
        const page = await api(`/conversations/${id}/messages`, { query: { limit: PAGE } });
        dispatch({ type: 'MESSAGES_PAGE', conversationId: id, mode: 'latest', ...page });
      } else {
        catchUp(id).catch(() => {});
      }
      markRead(id);
    },
    [ensureConversation, join, leave, markRead, catchUp]
  );

  const closeConversation = useCallback(() => {
    leave();
    activeRef.current = null;
  }, [leave]);

  const loadOlder = useCallback(async (id) => {
    const room = stateRef.current.rooms[id];
    if (!room?.hasMore || room.loadingOlder) return false;
    const page = await api(`/conversations/${id}/messages`, { query: { limit: PAGE, before: room.nextBefore, beforeId: room.nextBeforeId } });
    dispatch({ type: 'MESSAGES_PAGE', conversationId: id, mode: 'older', ...page });
    return page.messages.length > 0;
  }, []);

  const patchLocal = (conversationId, clientMessageId, patch) =>
    dispatch({ type: 'LOCAL_MESSAGE_PATCH', conversationId, key: localKey(clientMessageId), patch });

  /** Gửi (hoặc gửi lại) send_message cho một tin tạm. Server bỏ qua bản trùng theo clientMessageId. */
  const emitSend = useCallback(
    async (conversationId, payload) => {
      patchLocal(conversationId, payload.clientMessageId, { localStatus: 'sending', localError: null });
      const ack = await emitAck(socket, 'send_message', { conversationId, ...payload });
      if (ack?.ok) {
        dispatch({ type: 'MESSAGE_UPSERT', message: ack.message });
        return true;
      }
      patchLocal(conversationId, payload.clientMessageId, { localStatus: 'send_failed', localError: ack?.error || 'Không gửi được tin nhắn' });
      return false;
    },
    [socket]
  );

  const sendText = useCallback(
    async (conversationId, text) => {
      const clientMessageId = newId();
      dispatch({
        type: 'MESSAGE_UPSERT',
        message: { conversationId, clientMessageId, senderId: me, type: 'text', text, sortAt: new Date().toISOString(), localStatus: 'sending' },
      });
      socket?.emit('typing', { conversationId, isTyping: false });
      return emitSend(conversationId, { type: 'text', text, clientMessageId });
    },
    [me, socket, emitSend]
  );

  const uploadAndSend = useCallback(
    async (conversationId, clientMessageId, file) => {
      const controller = new AbortController();
      uploadsRef.current.set(clientMessageId, controller);
      try {
        patchLocal(conversationId, clientMessageId, { localStatus: 'uploading', progress: 0, localError: null });
        let last = 0;
        const uploadId = await uploadMedia(file, {
          signal: controller.signal,
          onProgress: (p) => {
            if (p - last >= 0.05 || p === 1) {
              last = p;
              patchLocal(conversationId, clientMessageId, { progress: p });
            }
          },
        });
        patchLocal(conversationId, clientMessageId, { uploadId });
        return await emitSend(conversationId, { type: kindOf(file), uploadId, clientMessageId });
      } catch (error) {
        if (error.aborted) return false;
        patchLocal(conversationId, clientMessageId, { localStatus: 'upload_failed', localError: error.message || 'Không tải được file lên' });
        return false;
      } finally {
        uploadsRef.current.delete(clientMessageId);
      }
    },
    [emitSend]
  );

  /** @returns {Promise<string|null>} lỗi kiểm tra file (null = đã bắt đầu gửi) */
  const sendFile = useCallback(
    async (conversationId, file) => {
      const problem = await validateFile(file);
      if (problem) return problem;
      const clientMessageId = newId();
      dispatch({
        type: 'MESSAGE_UPSERT',
        message: {
          conversationId,
          clientMessageId,
          senderId: me,
          type: kindOf(file),
          text: null,
          media: { mimeType: file.type, size: file.size },
          previewUrl: URL.createObjectURL(file),
          file,
          sortAt: new Date().toISOString(),
          localStatus: 'uploading',
          progress: 0,
        },
      });
      uploadAndSend(conversationId, clientMessageId, file);
      return null;
    },
    [me, uploadAndSend]
  );

  /** "Thử lại": tin lỗi kiểm duyệt (retry_message) hoặc tin tạm gửi / upload thất bại */
  const retry = useCallback(
    async (message) => {
      const conversationId = String(message.conversationId);
      if (message._id) {
        const ack = await emitAck(socket, 'retry_message', { messageId: message._id });
        if (ack?.ok) dispatch({ type: 'MESSAGE_UPSERT', message: ack.message });
        return ack?.ok ? null : ack?.error || 'Không thử lại được';
      }
      if (message.type === 'text') await emitSend(conversationId, { type: 'text', text: message.text, clientMessageId: message.clientMessageId });
      else if (message.uploadId) await emitSend(conversationId, { type: message.type, uploadId: message.uploadId, clientMessageId: message.clientMessageId });
      else await uploadAndSend(conversationId, message.clientMessageId, message.file);
      return null;
    },
    [socket, emitSend, uploadAndSend]
  );

  /** Huỷ tin tạm (đang upload / gửi lỗi) */
  const discard = useCallback((message) => {
    uploadsRef.current.get(message.clientMessageId)?.abort();
    if (message.previewUrl) URL.revokeObjectURL(message.previewUrl);
    dispatch({ type: 'LOCAL_MESSAGE_REMOVE', conversationId: String(message.conversationId), key: localKey(message.clientMessageId) });
  }, []);

  /** Link media hết hạn (10 phút) → xin link mới */
  const refreshMedia = useCallback(async (message) => {
    try {
      const urls = await api(`/messages/${message._id}/media`);
      dispatch({ type: 'MESSAGE_UPSERT', message: { ...message, media: { ...message.media, ...urls } } });
    } catch {
      /* 403 / 410: không còn xem được */
    }
  }, []);

  const typing = useCallback((conversationId, isTyping) => socket?.emit('typing', { conversationId, isTyping }), [socket]);

  const startDirect = useCallback(async (userId) => {
    const conv = await api('/conversations/direct', { method: 'POST', body: { userId } });
    dispatch({ type: 'CONVERSATION_UPSERT', conversation: conv });
    return String(conv._id);
  }, []);

  const value = useMemo(
    () => ({
      state,
      me,
      socket,
      connected,
      openConversation,
      closeConversation,
      loadOlder,
      sendText,
      sendFile,
      retry,
      discard,
      refreshMedia,
      typing,
      startDirect,
    }),
    [state, me, socket, connected, openConversation, closeConversation, loadOlder, sendText, sendFile, retry, discard, refreshMedia, typing, startDirect]
  );
  return <ChatContext.Provider value={value}>{children}</ChatContext.Provider>;
}

export const useChat = () => {
  const ctx = useContext(ChatContext);
  if (!ctx) throw new Error('useChat phải nằm trong ChatProvider');
  return ctx;
};

/** Nghe một event socket trong component (trang admin: review_queue_changed, postcheck_flagged) */
export const useSocketEvent = (event, handler) => {
  const { socket } = useChat();
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    if (!socket) return undefined;
    const fn = (payload) => ref.current(payload);
    socket.on(event, fn);
    return () => socket.off(event, fn);
  }, [socket, event]);
};
