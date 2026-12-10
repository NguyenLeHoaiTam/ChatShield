import { categoryLabel } from '../../lib/format';

/**
 * Text gốc, tô sáng đoạn tầng 1 khớp (evidence.start / end trỏ vào chuỗi gốc, DESIGN 16).
 * Đoạn chồng nhau thì giữ đoạn bắt đầu trước.
 */
export default function HighlightedText({ text, highlights = [] }) {
  if (!text) return null;
  const parts = [];
  let pos = 0;
  const sorted = [...highlights].filter((h) => h.end > h.start).sort((a, b) => a.start - b.start || b.end - a.end);
  sorted.forEach((h, i) => {
    if (h.start < pos) return;
    if (h.start > pos) parts.push(<span key={`t${i}`}>{text.slice(pos, h.start)}</span>);
    parts.push(
      <mark key={`h${i}`} className={`hl hl-${h.list}`} title={`${h.list === 'block' ? 'Blocklist' : h.list === 'watch' ? 'Watchlist' : h.list} · ${categoryLabel(h.category)}`}>
        {text.slice(h.start, h.end)}
      </mark>
    );
    pos = h.end;
  });
  if (pos < text.length) parts.push(<span key="tail">{text.slice(pos)}</span>);
  return <div className="hl-text">{parts}</div>;
}
