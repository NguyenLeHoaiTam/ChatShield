// Hàng chờ duyệt (DESIGN 16): lọc, realtime qua review_queue_changed, mở tin thì tự nhận xử lý (claim 5 phút,
// gia hạn mỗi 4 phút khi còn mở, trả lại khi chuyển tin), duyệt / chặn + nạp ngược (hash / cụm từ).
import { useCallback, useEffect, useRef, useState } from 'react';
import { useOutletContext, useSearchParams } from 'react-router';
import { api } from '../../lib/api';
import { BLOCKABLE_CATEGORIES, CATEGORY_LABELS, categoryLabel, displayName, formatDuration, reasonLabel } from '../../lib/format';
import { useAuth } from '../../state/AuthContext';
import { useSocketEvent } from '../../state/ChatContext';
import MessageDetail from '../../components/admin/MessageDetail';
import RuleFields, { emptyRule, ruleBody } from '../../components/admin/RuleFields';

const REASONS = [
  ['', 'Mọi lý do'],
  ['between_thresholds', 'Điểm giữa 2 ngưỡng'],
  ['all_providers_failed', 'Provider lỗi'],
  ['fallback_unverified', 'Dự phòng quyết'],
  ['frame_failed', 'Khung video lỗi'],
  ['stuck', 'Kẹt quá lâu'],
  ['watchlist_hit', 'Khớp watchlist'],
];

const conflictText = (e) => {
  if (e?.code === 'CLAIMED') return `Tin đang được ${e.body?.claim?.name ?? 'admin khác'} xử lý`;
  if (e?.code === 'ALREADY_DECIDED' || e?.code === 'NOT_IN_REVIEW') return 'Tin đã được quyết định (có thể bởi admin khác hoặc hệ thống chạy lại)';
  return e?.message || 'Có lỗi xảy ra';
};

function DecisionPanel({ detail, claim, me, onDone, textRef }) {
  const blocked = claim && claim.by !== me;
  const firstCat = detail.categories.find((c) => BLOCKABLE_CATEGORIES.includes(c)) ?? 'violence';
  const [category, setCategory] = useState(firstCat);
  const [note, setNote] = useState('');
  const [recordHash, setRecordHash] = useState(true);
  const [addRule, setAddRule] = useState(false);
  const [rule, setRule] = useState(() => emptyRule(firstCat));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const takeSelection = () => {
    const sel = window.getSelection();
    const text = sel?.toString().trim();
    if (text && textRef.current?.contains(sel.anchorNode)) {
      setRule((r) => ({ ...r, phrase: text.slice(0, 200) }));
      setAddRule(true);
    }
  };

  const decide = async (decision) => {
    setBusy(true);
    setError(null);
    const feedback = {};
    if (detail.type !== 'text') feedback.hash = recordHash;
    if (detail.type === 'text' && addRule && rule.phrase.trim()) feedback.rule = ruleBody(rule);
    try {
      const res = await api(`/admin/reviews/${detail.id}/decision`, {
        method: 'POST',
        body: { decision, ...(decision === 'block' ? { category } : {}), ...(note.trim() ? { note: note.trim() } : {}), feedback },
      });
      onDone(res);
    } catch (e) {
      setError(conflictText(e));
      setBusy(false);
    }
  };

  return (
    <div className="decision">
      {blocked && <div className="banner warn">Đang được {claim.name} xem (tới {new Date(claim.until).toLocaleTimeString('vi-VN')}). Bạn chưa quyết định được tin này.</div>}
      <div className="decision-row">
        <label>
          Danh mục khi chặn
          <select className="input" value={category} onChange={(e) => setCategory(e.target.value)}>
            {BLOCKABLE_CATEGORIES.map((c) => (
              <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>
            ))}
          </select>
        </label>
        <label className="grow">
          Ghi chú (không bắt buộc)
          <input className="input" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="vd nói đùa giữa bạn bè" />
        </label>
      </div>

      <fieldset className="feedback">
        <legend>Nạp ngược (tin sau quyết định nhanh hơn)</legend>
        {detail.type !== 'text' ? (
          <label className="check">
            <input type="checkbox" checked={recordHash} onChange={(e) => setRecordHash(e.target.checked)} />
            Ghi SHA-256 của file: lần sau ai gửi lại đúng file này thì tầng 1 tự {`"duyệt / chặn"`} theo quyết định này
          </label>
        ) : (
          <>
            <label className="check">
              <input type="checkbox" checked={addRule} onChange={(e) => setAddRule(e.target.checked)} />
              Thêm một cụm từ vào blocklist / watchlist / ngoại lệ
            </label>
            {addRule && (
              <RuleFields value={rule} onChange={setRule}>
                <button type="button" className="btn small" onMouseDown={(e) => e.preventDefault()} onClick={takeSelection} title="Bôi đen một đoạn trong tin rồi bấm">
                  Lấy đoạn đang bôi đen
                </button>
              </RuleFields>
            )}
          </>
        )}
      </fieldset>

      {error && <div className="form-error" role="alert">{error}</div>}
      <div className="decision-actions">
        <button type="button" className="btn success" disabled={busy || blocked} onClick={() => decide('approve')}>Duyệt (giao tin)</button>
        <button type="button" className="btn danger" disabled={busy || blocked} onClick={() => decide('block')}>Chặn · {categoryLabel(category)}</button>
      </div>
    </div>
  );
}

export default function ReviewQueuePage() {
  const { user } = useAuth();
  const me = String(user._id);
  const { refreshCounts } = useOutletContext() ?? {};
  const [params, setParams] = useSearchParams();
  const filters = { type: params.get('type') ?? '', category: params.get('category') ?? '', reason: params.get('reason') ?? '' };
  const [list, setList] = useState({ items: [], total: 0, nextCursor: null, loading: true, error: null });
  const [selectedId, setSelectedId] = useState(params.get('id'));
  const [detail, setDetail] = useState(null);
  const [claim, setClaim] = useState(null);
  const [notice, setNotice] = useState(null);
  const [rerun, setRerun] = useState(null);
  const textRef = useRef(null);
  const reloadTimer = useRef(null);

  const load = useCallback(
    async (cursor = null) => {
      try {
        const res = await api('/admin/reviews', { query: { ...filters, limit: 50, cursor } });
        setList((l) => ({ items: cursor ? [...l.items, ...res.items] : res.items, total: res.total, nextCursor: res.nextCursor, loading: false, error: null }));
      } catch (e) {
        setList((l) => ({ ...l, loading: false, error: e.message }));
      }
    },
    [filters.type, filters.category, filters.reason] // eslint-disable-line react-hooks/exhaustive-deps
  );

  useEffect(() => {
    load();
  }, [load]);

  // Mở tin: tải chi tiết + nhận xử lý. Đổi tin / rời trang: trả lại.
  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      return undefined;
    }
    let alive = true;
    let held = false;
    setNotice(null);
    setDetail(null);
    const claimIt = async () => {
      try {
        const res = await api(`/admin/reviews/${selectedId}/claim`, { method: 'POST' });
        held = true;
        // Đã chọn tin khác / rời trang trong lúc chờ claim: trả lại ngay, không giữ tin vô chủ 5 phút
        if (!alive) release();
        else setClaim(res.claim);
      } catch (e) {
        if (!alive) return;
        if (e.code === 'CLAIMED') setClaim(e.body.claim);
        else if (e.code === 'NOT_IN_REVIEW') setNotice('Tin này không còn trong hàng chờ.');
      }
    };
    (async () => {
      try {
        const d = await api(`/admin/reviews/${selectedId}`);
        if (!alive) return;
        setDetail(d);
        setClaim(d.moderation.claim);
        if (d.moderation.status === 'review') await claimIt();
        else setNotice('Tin này không còn trong hàng chờ.');
      } catch (e) {
        if (alive) setNotice(e.status === 404 ? 'Không tìm thấy tin.' : e.message);
      }
    })();
    const renew = setInterval(claimIt, 4 * 60 * 1000);
    // Trả claim khi chọn tin khác, rời trang, tải lại hoặc đóng tab (keepalive: request vẫn đi khi trang đang đóng)
    const release = () => {
      if (!held) return;
      held = false;
      api(`/admin/reviews/${selectedId}/claim`, { method: 'DELETE', keepalive: true }).catch(() => {});
    };
    window.addEventListener('pagehide', release);
    return () => {
      alive = false;
      clearInterval(renew);
      window.removeEventListener('pagehide', release);
      release();
    };
  }, [selectedId]);

  const select = (id) => {
    setSelectedId(id);
    const next = new URLSearchParams(params);
    if (id) next.set('id', id);
    else next.delete('id');
    setParams(next, { replace: true });
  };

  const setFilter = (k, v) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: true });
  };

  useSocketEvent('review_queue_changed', (p) => {
    if (p.removed?.length) {
      setList((l) => ({ ...l, items: l.items.filter((i) => !p.removed.includes(i.id)), total: Math.max(0, l.total - p.removed.length) }));
      if (p.removed.includes(selectedId)) setNotice('Tin này vừa được xử lý (bởi admin khác hoặc hệ thống chạy lại).');
    }
    if (p.claimed || p.released) {
      setList((l) => ({
        ...l,
        items: l.items.map((i) => {
          const c = p.claimed?.find((x) => String(x.messageId) === i.id);
          if (c) return { ...i, claim: { by: String(c.by), name: c.name, until: c.until } };
          if (p.released?.map(String).includes(i.id)) return { ...i, claim: null };
          return i;
        }),
      }));
      const mine = p.claimed?.find((x) => String(x.messageId) === selectedId);
      if (mine) setClaim({ by: String(mine.by), name: mine.name, until: mine.until });
      if (p.released?.map(String).includes(selectedId)) setClaim(null);
    }
    if (p.added?.length) {
      // gom nhiều tin tới liền nhau thành một lần tải
      clearTimeout(reloadTimer.current);
      reloadTimer.current = setTimeout(() => load(), 300);
    }
  });

  const onDone = (res) => {
    const idx = list.items.findIndex((i) => i.id === res.id);
    const rest = list.items.filter((i) => i.id !== res.id);
    setList((l) => ({ ...l, items: rest, total: Math.max(0, l.total - 1) }));
    const parts = [`Đã ${res.status === 'approved' ? 'duyệt' : 'chặn'} tin.`];
    if (res.feedback?.rule) parts.push(`Đã ${res.feedback.rule.created ? 'thêm' : 'có sẵn'} cụm "${res.feedback.rule.phrase}".`);
    if (res.feedback?.hash) parts.push('Đã ghi hash file.');
    setNotice(null);
    setRerun(parts.join(' '));
    select(rest[Math.min(idx, rest.length - 1)]?.id ?? null);
    refreshCounts?.();
  };

  const runRerun = async () => {
    try {
      const r = await api('/admin/reviews/rerun', { method: 'POST' });
      setRerun(
        r.breakerOpen.length
          ? `Đã yêu cầu chạy lại. Bỏ qua loại ${r.breakerOpen.join(', ')} vì provider chính vẫn đang lỗi.`
          : 'Đã yêu cầu chạy lại các tin chờ duyệt do provider lỗi / do dự phòng quyết.'
      );
    } catch (e) {
      setRerun(e.message);
    }
  };

  return (
    <div className="split">
      <section className="split-list">
        <div className="toolbar">
          <select className="input" value={filters.type} onChange={(e) => setFilter('type', e.target.value)}>
            <option value="">Mọi loại</option>
            <option value="text">Text</option>
            <option value="image">Ảnh</option>
            <option value="video">Video</option>
          </select>
          <select className="input" value={filters.category} onChange={(e) => setFilter('category', e.target.value)}>
            <option value="">Mọi danh mục</option>
            {Object.entries(CATEGORY_LABELS).map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </select>
          <select className="input" value={filters.reason} onChange={(e) => setFilter('reason', e.target.value)}>
            {REASONS.map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </select>
        </div>
        <div className="toolbar between">
          <small className="muted">{list.total} tin đang chờ · cũ nhất trước</small>
          <button type="button" className="btn small" onClick={runRerun} title="Chạy lại ngay các tin vào hàng chờ do provider lỗi (Q13)">Chạy lại tự động</button>
        </div>
        {rerun && <div className="banner info" onClick={() => setRerun(null)}>{rerun}</div>}
        {list.error && <div className="banner error">{list.error}</div>}
        <ul className="queue">
          {list.items.map((i) => (
            <li key={i.id}>
              <button type="button" className={`queue-item ${i.id === selectedId ? 'active' : ''}`} onClick={() => select(i.id)}>
                <span className="queue-top">
                  <span className="chip">{i.type === 'text' ? 'Text' : i.type === 'image' ? 'Ảnh' : 'Video'}</span>
                  <strong>{displayName(i.sender)}</strong>
                  <small className="muted">chờ {formatDuration(i.waitingMs)}</small>
                </span>
                <span className="queue-preview">{i.preview ?? (i.media ? `${i.media.mimeType}${i.media.durationSec ? ` · ${Math.round(i.media.durationSec)}s` : ''}` : '')}</span>
                <span className="chips">
                  {i.categories.map((c) => (
                    <span key={c} className="chip strong">{categoryLabel(c)}</span>
                  ))}
                  {i.reasons.filter((r) => !r.startsWith('between_thresholds')).slice(0, 2).map((r) => (
                    <span key={r} className="chip">{reasonLabel(r)}</span>
                  ))}
                  {i.claim && <span className={`chip ${i.claim.by === me ? 'info' : 'warn'}`}>{i.claim.by === me ? 'Bạn đang xem' : `${i.claim.name} đang xem`}</span>}
                </span>
              </button>
            </li>
          ))}
        </ul>
        {!list.loading && list.items.length === 0 && <p className="empty">Hàng chờ trống.</p>}
        {list.nextCursor && (
          <button type="button" className="btn block" onClick={() => load(list.nextCursor)}>Tải thêm</button>
        )}
      </section>
      <section className="split-detail">
        {!selectedId && <p className="empty">Chọn một tin ở bên trái để xem và quyết định.</p>}
        {notice && <div className="banner info">{notice}</div>}
        {detail && (
          <>
            <MessageDetail detail={detail} textRef={textRef} />
            {detail.moderation.status === 'review' && !notice && <DecisionPanel key={detail.id} detail={detail} claim={claim} me={me} onDone={onDone} textRef={textRef} />}
          </>
        )}
      </section>
    </div>
  );
}
