// Chi tiết một tin cho admin (DESIGN 16): nội dung (text tô sáng / ảnh, video làm mờ / lưới khung bị gắn cờ),
// mọi ModerationResult, lịch sử quyết định, recheck / hậu kiểm.
import { useRef } from 'react';
import { categoryLabel, displayName, formatBytes, formatDateTime, formatDuration, formatSeconds, reasonLabel, STATUS_LABELS } from '../../lib/format';
import BlurredMedia from './BlurredMedia';
import HighlightedText from './HighlightedText';
import ResultsTable from './ResultsTable';

const BY_LABELS = { sender: 'Người gửi', system: 'Hệ thống', admin: 'Admin' };

export function StatusChip({ status }) {
  return <span className={`chip status-${status}`}>{STATUS_LABELS[status] ?? status}</span>;
}

function FrameGrid({ frames, onSeek }) {
  if (!frames?.length) return null;
  return (
    <div className="frames">
      <h4>Khung hình bị gắn cờ ({frames.length})</h4>
      <div className="frame-grid">
        {frames.map((f) => (
          <figure key={f.index} className="frame">
            <BlurredMedia type="image" src={f.url} small alt={`Khung ${f.index}`} />
            <figcaption>
              <button type="button" className="link" onClick={() => onSeek(f.timestampMs / 1000)} title="Tua video tới giây này">
                ▶ {formatSeconds(f.timestampMs / 1000)}
              </button>
              <span className={`chip decision-${f.decision}`}>{f.decision === 'block' ? 'chặn' : 'chờ duyệt'}</span>
              {f.labels.map((l, i) => (
                <span key={i} className="chip">{categoryLabel(l.category) || l.rawLabel}</span>
              ))}
            </figcaption>
          </figure>
        ))}
      </div>
    </div>
  );
}

export default function MessageDetail({ detail, textRef }) {
  const videoRef = useRef(null);
  if (!detail) return null;
  const m = detail.moderation;
  const media = detail.media;

  return (
    <div className="detail">
      <div className="detail-head">
        <StatusChip status={m.status} />
        <span className="chip">{detail.type === 'text' ? 'Text' : detail.type === 'image' ? 'Ảnh' : 'Video'}</span>
        <span>
          <strong>{displayName(detail.sender)}</strong> <small className="muted">@{detail.sender?.username}</small>
          {detail.sender?.status && detail.sender.status !== 'active' && <span className="chip error">{detail.sender.status}</span>}
        </span>
        <small className="muted">
          Gửi lúc {formatDateTime(detail.createdAt)}
          {m.status === 'review' && ` · đã chờ ${formatDuration(Date.now() - new Date(detail.createdAt).getTime())}`}
        </small>
      </div>

      {(detail.categories?.length > 0 || detail.reasons?.length > 0) && (
        <div className="chips">
          {detail.categories.map((c) => (
            <span key={c} className="chip strong">{categoryLabel(c)}</span>
          ))}
          {detail.reasons.map((r) => (
            <span key={r} className="chip">{reasonLabel(r)}</span>
          ))}
        </div>
      )}

      <div className="detail-content" ref={textRef}>
        {detail.type === 'text' && <HighlightedText text={detail.text} highlights={detail.highlights} />}
        {detail.type !== 'text' && media && (
          <>
            <BlurredMedia ref={videoRef} type={detail.type} src={media.url} poster={media.thumbnailUrl} />
            <small className="muted block">
              {media.mimeType} · {formatBytes(media.size)}
              {media.width ? ` · ${media.width}×${media.height}` : ''}
              {media.durationSec ? ` · ${formatSeconds(media.durationSec)}` : ''}
              {media.originalName ? ` · ${media.originalName}` : ''}
              {media.purgedAt ? ` · file đã xoá ${formatDateTime(media.purgedAt)}` : ''}
            </small>
            {media.sha256 && <small className="muted block mono">{media.sha256}</small>}
          </>
        )}
        {detail.type === 'video' && <FrameGrid frames={detail.frames} onSeek={(sec) => videoRef.current?.seek(sec)} />}
      </div>

      {m.final && (
        <p className="final">
          Kết luận: <strong>{m.final.decision === 'allow' ? 'Cho qua' : 'Chặn'}</strong>
          {m.final.category ? ` · ${categoryLabel(m.final.category)}` : ''} · tầng {m.final.tier} · {BY_LABELS[m.final.decidedBy] ?? m.final.decidedBy} · {formatDateTime(m.final.decidedAt)}
        </p>
      )}
      {m.error && (
        <p className="final error">
          Lỗi: {m.error.code} · {m.error.message} {m.error.retryable ? '(thử lại được)' : '(không thử lại được)'}
        </p>
      )}
      {m.postcheck?.status && m.postcheck.status !== 'pending' && (
        <p className="final">
          Hậu kiểm: <strong>{m.postcheck.status === 'flagged' ? 'gắn cờ vi phạm' : 'sạch'}</strong> lúc {formatDateTime(m.postcheck.checkedAt)}
          {m.postcheck.resolvedAt && ` · đã xử lý ${formatDateTime(m.postcheck.resolvedAt)}${m.postcheck.note ? `: ${m.postcheck.note}` : ''}`}
        </p>
      )}
      {m.recheck?.count > 0 && (
        <p className="final muted">
          Đã chạy lại {m.recheck.count} lần (gần nhất {formatDateTime(m.recheck.at)}){m.recheck.lastError ? ` · lỗi: ${m.recheck.lastError}` : ''}
        </p>
      )}

      <h3>Kết quả kiểm duyệt</h3>
      <ResultsTable results={m.results} currentAttempt={m.attempt} />

      <h3>Lịch sử</h3>
      <ol className="history">
        {m.history.map((h, i) => (
          <li key={i}>
            <StatusChip status={h.status} /> {BY_LABELS[h.by] ?? h.by}
            {h.actor ? ` · ${displayName(h.actor)}` : ''} · {formatDateTime(h.at)}
            {h.note ? <em> · {h.note}</em> : null}
          </li>
        ))}
      </ol>
    </div>
  );
}
