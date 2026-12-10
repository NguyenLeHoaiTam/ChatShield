import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { displayName } from '../lib/format';
import { deliveryState, selectMessages } from '../state/chatReducer';
import { useChat } from '../state/ChatContext';
import Avatar from './Avatar';
import Composer from './Composer';
import MessageBubble, { statusOf } from './MessageBubble';
import { conversationTitle } from './Sidebar';

const NEAR_BOTTOM_PX = 120;

/** Dòng "A đang nhập…" / "A đang gửi video…" (không lộ nội dung, tự tắt, DESIGN 7.2 media_sending) */
function ActivityLine({ conversation, typing, sending }) {
  const nameOf = (uid) => displayName(conversation?.members?.find((m) => String(m.userId) === uid)?.user);
  const parts = [];
  for (const [uid, s] of Object.entries(sending ?? {})) parts.push(`${nameOf(uid)} đang gửi ${s.kind === 'video' ? 'video' : 'ảnh'}…`);
  for (const uid of Object.keys(typing ?? {})) if (!sending?.[uid]) parts.push(`${nameOf(uid)} đang nhập…`);
  return <div className="activity-line" aria-live="polite">{parts.join(' · ')}</div>;
}

function Lightbox({ src, onClose }) {
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="lightbox" role="dialog" aria-modal="true" onClick={onClose}>
      <img src={src} alt="Ảnh" />
    </div>
  );
}

export default function ConversationView({ conversationId }) {
  const { state, me, connected, loadOlder, sendText, sendFile, retry, discard, refreshMedia, typing } = useChat();
  const conversation = state.conversations[conversationId];
  const room = state.rooms[conversationId];
  const messages = selectMessages(state, conversationId);
  const listRef = useRef(null);
  const stickRef = useRef(true); // đang ở cuối danh sách thì tin mới tự cuộn xuống
  const anchorRef = useRef(null); // giữ vị trí khi chèn tin cũ lên đầu
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [lightbox, setLightbox] = useState(null);

  const other = conversation?.members?.[0];
  const online = other && state.online[String(other.userId)];

  // Tin cuối cùng của mình đã duyệt: hiện Đã gửi / Đã nhận / Đã xem
  let lastMineApproved = null;
  for (const m of messages) if (String(m.senderId) === me && statusOf(m) === 'approved') lastMineApproved = m;

  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    if (anchorRef.current) {
      el.scrollTop = el.scrollHeight - anchorRef.current;
      anchorRef.current = null;
    } else if (stickRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages.length, messages.at(-1)?._id, messages.at(-1)?.localStatus]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    stickRef.current = true;
  }, [conversationId]);

  const onScroll = async () => {
    const el = listRef.current;
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;
    if (el.scrollTop < 80 && room?.hasMore && !loadingOlder) {
      setLoadingOlder(true);
      anchorRef.current = el.scrollHeight - el.scrollTop;
      try {
        if (!(await loadOlder(conversationId))) anchorRef.current = null;
      } catch {
        anchorRef.current = null;
      } finally {
        setLoadingOlder(false);
      }
    }
  };

  const send = (text) => {
    stickRef.current = true;
    sendText(conversationId, text);
  };
  const sendMedia = (file) => {
    stickRef.current = true;
    return sendFile(conversationId, file);
  };

  return (
    <section className="conversation">
      <header className="conv-header">
        <Link to="/" className="icon-btn back-btn" aria-label="Quay lại hộp thư">‹</Link>
        <Avatar user={other?.user} online={online} size={36} />
        <div>
          <strong>{conversationTitle(conversation)}</strong>
          <small className={online ? 'online' : ''}>{online ? 'Đang hoạt động' : other?.user ? `@${other.user.username}` : ''}</small>
        </div>
      </header>
      <div className="message-list" ref={listRef} onScroll={onScroll}>
        {room?.hasMore && <div className="list-hint">{loadingOlder ? 'Đang tải tin cũ…' : 'Kéo lên để xem tin cũ hơn'}</div>}
        {room?.loaded && messages.length === 0 && <div className="list-hint">Chưa có tin nhắn. Mọi tin đều được kiểm tra an toàn trước khi tới người nhận.</div>}
        {!room?.loaded && <div className="list-hint">Đang tải…</div>}
        {messages.map((m) => {
          const mine = String(m.senderId) === me;
          return (
            <MessageBubble
              key={m._id ?? `local-${m.clientMessageId}`}
              message={m}
              mine={mine}
              delivery={m === lastMineApproved ? deliveryState(m, conversation) : null}
              onRetry={retry}
              onDiscard={discard}
              onOpenMedia={setLightbox}
              onMediaError={refreshMedia}
            />
          );
        })}
      </div>
      <ActivityLine conversation={conversation} typing={state.typing[conversationId]} sending={state.sending[conversationId]} />
      <Composer onSendText={send} onSendFile={sendMedia} onTyping={(v) => typing(conversationId, v)} disabled={!connected} />
      {lightbox && <Lightbox src={lightbox} onClose={() => setLightbox(null)} />}
    </section>
  );
}
