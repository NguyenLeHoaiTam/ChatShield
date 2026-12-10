// Một tin nhắn, hiển thị theo trạng thái kiểm duyệt (DESIGN 7.3). Người nhận chỉ bao giờ thấy tin đã duyệt;
// các trạng thái khác chỉ người gửi thấy.
import { useState } from 'react';
import { categoryLabel, formatBytes, formatTime } from '../lib/format';

const DELIVERY_LABEL = { sent: 'Đã gửi', delivered: 'Đã nhận', read: 'Đã xem' };

/** Trạng thái thống nhất cho cả tin tạm (chưa có _id) và tin của server */
export const statusOf = (m) => {
  if (m.localStatus && !m._id) return m.localStatus; // uploading | sending | upload_failed | send_failed
  return m.moderation?.status ?? 'approved';
};

function MediaContent({ message, hidden, onOpen, onMediaError }) {
  const [broken, setBroken] = useState(false);
  const [retried, setRetried] = useState(false);
  if (hidden) {
    return <div className="media-placeholder">{message.type === 'video' ? 'Video' : 'Ảnh'} không hiển thị</div>;
  }
  const src = message.previewUrl || message.media?.url;
  if (!src || broken) {
    return <div className="media-placeholder">{message.type === 'video' ? 'Video' : 'Ảnh'} · {formatBytes(message.media?.size)}</div>;
  }
  const onError = () => {
    // Link hết hạn (10 phút): xin link mới một lần; vẫn lỗi thì hiện ô thay thế
    if (!message.previewUrl && message._id && onMediaError && !retried) {
      setRetried(true);
      onMediaError(message);
      return;
    }
    setBroken(true);
  };
  if (message.type === 'video') {
    return <video className="msg-media" src={src} poster={message.media?.thumbnailUrl ?? undefined} controls preload="metadata" onError={onError} />;
  }
  return (
    <button type="button" className="msg-media-btn" onClick={() => onOpen?.(src)} aria-label="Xem ảnh lớn">
      <img className="msg-media" src={src} alt="Ảnh" loading="lazy" onError={onError} />
    </button>
  );
}

/**
 * @param {object} props
 * @param {object} props.message
 * @param {boolean} props.mine
 * @param {'sent'|'delivered'|'read'|null} props.delivery   chỉ hiện ở tin cuối của mình đã duyệt
 */
export default function MessageBubble({ message, mine, delivery, onRetry, onDiscard, onOpenMedia, onMediaError }) {
  const status = statusOf(message);
  const [busy, setBusy] = useState(false);
  const [retryError, setRetryError] = useState(null);
  const isMedia = message.type !== 'text';
  const hiddenMedia = status === 'blocked'; // tin bị chặn: không còn link media (DESIGN 15)

  const doRetry = async () => {
    setBusy(true);
    setRetryError(null);
    const err = await onRetry?.(message);
    if (err) setRetryError(err);
    setBusy(false);
  };

  let note = null;
  switch (status) {
    case 'uploading':
      note = (
        <span className="msg-note">
          Đang tải lên… {Math.round((message.progress ?? 0) * 100)}%
          <button type="button" className="link" onClick={() => onDiscard?.(message)}>Huỷ</button>
        </span>
      );
      break;
    case 'sending':
      note = <span className="msg-note">Đang gửi…</span>;
      break;
    case 'upload_failed':
    case 'send_failed':
      note = (
        <span className="msg-note error">
          {message.localError || 'Không gửi được'} ·{' '}
          <button type="button" className="link" onClick={doRetry} disabled={busy}>Thử lại</button>
          <button type="button" className="link" onClick={() => onDiscard?.(message)}>Huỷ</button>
        </span>
      );
      break;
    case 'pending':
      note = (
        <span className="msg-note">
          <span className="spinner" aria-hidden="true" /> Đang kiểm tra an toàn…
        </span>
      );
      break;
    case 'review':
      note = <span className="msg-note warn">Tin nhắn đang chờ kiểm duyệt</span>;
      break;
    case 'blocked': {
      const cat = categoryLabel(message.moderation?.category);
      note = <span className="msg-note error">Tin nhắn chưa được gửi vì vi phạm chính sách an toàn{cat ? ` · ${cat}` : ''}</span>;
      break;
    }
    case 'error': {
      const err = message.moderation?.error;
      note = err?.retryable === false ? (
        <span className="msg-note error">Không gửi được: {err.message || 'tin nhắn không hợp lệ'}</span>
      ) : (
        <span className="msg-note error">
          Chưa kiểm tra được tin nhắn ·{' '}
          <button type="button" className="link" onClick={doRetry} disabled={busy}>Thử lại</button>
        </span>
      );
      break;
    }
    default:
      break;
  }

  const dim = mine && status !== 'approved';
  return (
    <div className={`msg-row ${mine ? 'mine' : 'theirs'}`}>
      <div className={`msg-bubble ${isMedia ? 'has-media' : ''} ${dim ? `dim status-${status}` : ''}`}>
        {isMedia ? (
          <MediaContent message={message} hidden={hiddenMedia} onOpen={onOpenMedia} onMediaError={onMediaError} />
        ) : (
          <span className="msg-text">{message.text}</span>
        )}
        <span className="msg-meta">
          {formatTime(message.publishedAt || message.sortAt || message.createdAt)}
          {mine && status === 'approved' && delivery ? ` · ${DELIVERY_LABEL[delivery]}` : ''}
        </span>
      </div>
      {mine && note && <div className="msg-status">{note}</div>}
      {retryError && <div className="msg-status"><span className="msg-note error">{retryError}</span></div>}
    </div>
  );
}
