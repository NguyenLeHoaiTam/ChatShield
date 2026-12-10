// Bảng ModerationResult theo lượt chạy (DESIGN 16 "Nhãn và bằng chứng"): provider, dự phòng, nhãn gốc → danh mục,
// điểm so với ngưỡng thấp / cao, phiên bản ngưỡng, lỗi.
import { categoryLabel, formatDateTime, reasonLabel } from '../../lib/format';

const SCALE_MAX = { '0-1': 1, '0-100': 100, 'level-0-2': 2, match: 1 };
const PROVIDER_LABELS = { keyword: 'Từ khoá (tầng 1)', hash: 'Hash (tầng 1)', composite: 'Luật tổ hợp', admin: 'Admin', system: 'Hệ thống' };
const DECISION_LABELS = { allow: 'Cho qua', review: 'Chờ duyệt', block: 'Chặn' };

const fmt = (v, scale) => {
  if (v == null) return '—';
  if (scale === '0-1') return v.toFixed(3);
  if (scale === '0-100') return v.toFixed(1);
  return String(v);
};

/** Thanh điểm: vạch ngưỡng thấp (vàng) và cao (đỏ) */
function ScoreBar({ label }) {
  const max = SCALE_MAX[label.scale] ?? 1;
  const pct = (v) => `${Math.min(100, Math.max(0, (v / max) * 100))}%`;
  const t = label.threshold;
  return (
    <span className="score">
      <span className="score-bar">
        <span className="score-fill" style={{ width: pct(label.rawScore ?? 0) }} />
        {t?.low != null && <span className="score-mark low" style={{ left: pct(t.low) }} title={`Ngưỡng thấp ${fmt(t.low, label.scale)}`} />}
        {t?.high != null && <span className="score-mark high" style={{ left: pct(t.high) }} title={`Ngưỡng cao ${fmt(t.high, label.scale)}`} />}
      </span>
      <span className="score-num">
        {fmt(label.rawScore, label.scale)}
        {t && (
          <small>
            {' '}/ thấp {fmt(t.low, label.scale)} · cao {t.high == null ? 'không tự chặn' : fmt(t.high, label.scale)}
          </small>
        )}
      </span>
    </span>
  );
}

export default function ResultsTable({ results = [], currentAttempt }) {
  if (!results.length) return <p className="muted">Chưa có kết quả kiểm duyệt.</p>;
  const attempts = [...new Set(results.map((r) => r.attempt ?? 1))].sort((a, b) => b - a);
  return (
    <div className="results">
      {attempts.map((a) => (
        <div key={a} className="attempt">
          <h4>
            Lượt {a}
            {a === currentAttempt && attempts.length > 1 ? ' (hiện tại)' : ''}
          </h4>
          <table className="table">
            <thead>
              <tr>
                <th>Tầng</th>
                <th>Provider</th>
                <th>Kết luận</th>
                <th>Lý do</th>
                <th>Nhãn → danh mục · điểm</th>
              </tr>
            </thead>
            <tbody>
              {results
                .filter((r) => (r.attempt ?? 1) === a)
                .map((r) => (
                  <tr key={r.resultId}>
                    <td>{r.tier}</td>
                    <td>
                      {PROVIDER_LABELS[r.provider] ?? r.provider}
                      {r.isFallback && <span className="chip warn">dự phòng</span>}
                      {r.kind === 'frame' && <span className="chip">khung</span>}
                      <small className="block muted">
                        {r.latencyMs != null ? `${r.latencyMs < 1 ? '<1' : Math.round(r.latencyMs)} ms · ` : ''}
                        {formatDateTime(r.checkedAt)}
                      </small>
                      {r.thresholdsVersion && <small className="block muted">ngưỡng {r.thresholdsVersion}{r.thresholdsCurrent === false ? ' (cũ)' : ''}</small>}
                    </td>
                    <td>
                      <span className={`chip decision-${r.decision}`}>{DECISION_LABELS[r.decision] ?? r.decision}</span>
                      {r.error && (
                        <small className="block error">
                          {r.error.code}: {r.error.message}
                        </small>
                      )}
                      {r.actor?.note && <small className="block">Ghi chú: {r.actor.note}</small>}
                    </td>
                    <td>
                      {r.reasons.map((x) => (
                        <span key={x} className="chip">{reasonLabel(x)}</span>
                      ))}
                    </td>
                    <td>
                      {r.labels.length === 0 && <span className="muted">—</span>}
                      {r.labels.map((l, i) => (
                        <div key={i} className="label-row">
                          <span className="label-name">
                            {l.rawLabel}
                            {l.category ? ` → ${categoryLabel(l.category)}` : ' (không map)'}
                            {l.policy === 'record' && <span className="chip">chỉ ghi lại</span>}
                            {l.policy === 'review_only' && <span className="chip">chỉ review</span>}
                            {l.evidence?.type === 'frame' && <span className="chip">khung {Math.round((l.evidence.timestampMs ?? 0) / 1000)}s</span>}
                            {l.evidence?.type === 'text' && <span className="chip">"{l.evidence.matched}"</span>}
                          </span>
                          {l.scale !== 'match' && <ScoreBar label={l} />}
                        </div>
                      ))}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      ))}
    </div>
  );
}
