// Cấu hình đang chạy (chỉ đọc, Q15): provider, phiên bản, danh mục, ngưỡng, giới hạn media.
import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { formatBytes } from '../../lib/format';

const POLICY_LABELS = { enforce: 'Tự chặn theo ngưỡng', review_only: 'Tối đa đưa admin', record: 'Chỉ ghi lại' };

const fmt = (v) => (v == null ? 'không tự chặn' : String(v));

export default function ConfigPage() {
  const [cfg, setCfg] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    api('/admin/config').then(setCfg).catch((e) => setError(e.message));
  }, []);
  if (error) return <div className="page"><div className="banner error">{error}</div></div>;
  if (!cfg) return <div className="page"><p className="muted">Đang tải…</p></div>;

  // thresholds.json: { text: { <provider>: { <danh mục | *>: { low, high } } }, image: {…}, labelOverrides, … }
  const providers = ['text', 'image'].flatMap((kind) =>
    Object.entries(cfg.thresholds[kind] ?? {}).map(([name, cats]) => [`${kind === 'text' ? 'Text' : 'Ảnh'} · ${name}`, cats])
  );
  return (
    <div className="page">
      <section className="card">
        <h3>Provider đang dùng</h3>
        <table className="table compact">
          <thead>
            <tr><th>Loại</th><th>Chính</th><th>Dự phòng</th></tr>
          </thead>
          <tbody>
            <tr><td>Text</td><td>{cfg.providers.text.primary}</td><td>{cfg.providers.text.fallback}</td></tr>
            <tr><td>Ảnh / khung video</td><td>{cfg.providers.image.primary}</td><td>{cfg.providers.image.fallback}</td></tr>
          </tbody>
        </table>
        <p className="muted">
          Phiên bản: {Object.entries(cfg.versions).map(([k, v]) => `${k} ${v}`).join(' · ')}. Sửa ngưỡng bằng file trong <code>backend/src/config/moderation/</code> (có version, Q15).
        </p>
      </section>

      <section className="card">
        <h3>Danh mục</h3>
        <table className="table compact">
          <thead>
            <tr><th>Mã</th><th>Tên</th><th>Chính sách</th></tr>
          </thead>
          <tbody>
            {Object.entries(cfg.categories).map(([k, c]) => (
              <tr key={k}>
                <td className="mono">{k}</td>
                <td>{c.label}</td>
                <td>{POLICY_LABELS[c.policy] ?? c.policy}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="card">
        <h3>Ngưỡng (thấp → chờ duyệt, cao → chặn)</h3>
        {providers.length === 0 && <pre className="mono small">{JSON.stringify(cfg.thresholds, null, 2)}</pre>}
        {providers.map(([name, p]) => (
          <div key={name}>
            <h4>{name}</h4>
            <table className="table compact">
              <thead>
                <tr><th>Danh mục</th><th className="n">Thấp</th><th className="n">Cao</th></tr>
              </thead>
              <tbody>
                {Object.entries(p).filter(([, t]) => t && typeof t === 'object' && 'low' in t).map(([cat, t]) => (
                  <tr key={cat}>
                    <td>{cat === '*' ? 'Mọi danh mục khác' : cfg.categories[cat]?.label ?? cat}</td>
                    <td className="n">{fmt(t.low)}</td>
                    <td className="n">{fmt(t.high)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
        {cfg.thresholds.labelOverrides && (
          <>
            <h4>Ngưỡng riêng theo nhãn</h4>
            <table className="table compact">
              <thead>
                <tr><th>Nhãn</th><th className="n">Thấp</th><th className="n">Cao</th></tr>
              </thead>
              <tbody>
                {Object.entries(cfg.thresholds.labelOverrides).filter(([k]) => !k.startsWith('_')).map(([k, t]) => (
                  <tr key={k}>
                    <td className="mono">{k}</td>
                    <td className="n">{fmt(t.low)}</td>
                    <td className="n">{fmt(t.high)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
        <p className="muted">fallbackPolicy: {JSON.stringify(cfg.thresholds.fallbackPolicy ?? null)}</p>
      </section>

      <section className="card">
        <h3>Giới hạn media</h3>
        <ul>
          <li>Ảnh: tối đa {formatBytes(cfg.limits.image.maxBytes)} · {cfg.limits.image.mimeTypes.join(', ')}</li>
          <li>Video: tối đa {formatBytes(cfg.limits.video.maxBytes)}, {cfg.limits.video.maxDurationSec} giây · {cfg.limits.video.mimeTypes.join(', ')}</li>
          <li>Đang chờ duyệt cùng lúc mỗi người: {cfg.limits.pendingPerUser.image} ảnh, {cfg.limits.pendingPerUser.video} video</li>
          <li>Link xem file sống {cfg.limits.mediaUrlTtlSec / 60} phút · media bị chặn giữ {cfg.limits.retention.blockedMediaDays} ngày</li>
        </ul>
      </section>
    </div>
  );
}
