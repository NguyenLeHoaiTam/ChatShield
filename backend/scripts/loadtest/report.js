#!/usr/bin/env node
// Sinh số liệu load test cho tài liệu (DESIGN 18.3) từ một hoặc nhiều thư mục kết quả của run.js:
//
//   npm run loadtest:report -- scripts/loadtest/out/<lần chạy> [<lần chạy khác> …]
//
// Ghi vào docs/loadtest/:
//   results.md           bảng đầy đủ của từng kịch bản (bản xem dạng bảng của mọi biểu đồ)
//   *.svg                biểu đồ (SVG tĩnh, có chế độ tối theo cài đặt hệ điều hành)
//   data/<kịch bản>/     summary.json + samples.csv (bằng chứng gốc, sinh lại được biểu đồ)
// Kịch bản trùng tên ở nhiều thư mục: lấy thư mục ghi sau. docs/LOADTEST.md (viết tay) dẫn tới các file này.
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../../..');
const DOCS = path.join(ROOT, 'docs', 'loadtest');

// ===== Đọc dữ liệu =====

const parseCsv = (text) => {
  const lines = text.trim().split(/\r?\n/);
  const cols = lines[0].split(',');
  return lines.slice(1).map((line) => {
    // cột cuối (ctl) có thể chứa dấu phẩy trong ngoặc kép
    const cells = line.match(/("[^"]*"|[^,]*)(,|$)/g).map((c) => c.replace(/,$/, ''));
    return Object.fromEntries(cols.map((c, i) => [c, cells[i] === '' || cells[i] === undefined ? null : Number.isNaN(Number(cells[i])) ? cells[i] : Number(cells[i])]));
  });
};

const load = (dirs) => {
  const runs = {};
  const storage = {};
  for (const dir of dirs) {
    for (const name of fs.readdirSync(dir)) {
      const st = path.join(dir, name, 'storage.json');
      if (fs.existsSync(st)) storage[name] = { dir: path.join(dir, name), name, data: JSON.parse(fs.readFileSync(st, 'utf8')) };
      const sp = path.join(dir, name, 'summary.json');
      if (!fs.existsSync(sp)) continue;
      const samplesPath = path.join(dir, name, 'samples.csv');
      runs[name] = {
        dir: path.join(dir, name),
        summary: JSON.parse(fs.readFileSync(sp, 'utf8')),
        samples: fs.existsSync(samplesPath) ? parseCsv(fs.readFileSync(samplesPath, 'utf8')) : [],
      };
    }
  }
  return { runs, storage };
};

// ===== Định dạng =====

const fmt = (x, d = 0) => (x === null || x === undefined || Number.isNaN(x) ? '–' : Number(x).toLocaleString('vi-VN', { maximumFractionDigits: d, minimumFractionDigits: 0 }));
const ms = (x) => (x === null || x === undefined ? '–' : x >= 10000 ? `${fmt(x / 1000, 1)} s` : `${fmt(x)} ms`);
const pct = (a, b) => (b ? `${fmt((100 * a) / b, 1)}%` : '–');
const table = (head, rows) => [`| ${head.join(' | ')} |`, `|${head.map((h, i) => (i === 0 ? '---' : '---:')).join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');

// ===== SVG =====

// Bảng màu tham chiếu đã qua bộ kiểm tra màu (4 ô đầu, nền sáng #ffffff và nền tối #191919)
const SERIES = { light: ['#257de0', '#f47230', '#00b894', '#f2a600'], dark: ['#338ced', '#e76624', '#00a888', '#d28e05'] };
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const niceStep = (max, count = 4) => {
  const raw = max / count;
  const mag = 10 ** Math.floor(Math.log10(raw || 1));
  const n = raw / mag;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * mag;
};

/** Đoạn thẳng a→b có cắt (hoặc nằm trong) hình chữ nhật r = { x0, x1, y0, y1 } không (Liang–Barsky). */
const segHitsBox = ([ax, ay], [bx, by], r) => {
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  const dy = by - ay;
  for (const [p, q] of [[-dx, ax - r.x0], [dx, r.x1 - ax], [-dy, ay - r.y0], [dy, r.y1 - ay]]) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const t = q / p;
    if (p < 0) {
      if (t > t1) return false;
      t0 = Math.max(t0, t);
    } else {
      if (t < t0) return false;
      t1 = Math.min(t1, t);
    }
  }
  return true;
};

/**
 * Biểu đồ đường một trục. series: [{ name, points: [[x, y]], label?, labelAt? }], bands: [{ from, to, label }] (vùng sự cố).
 * xCategories: trục x rời rạc (vd số worker) thay vì liên tục.
 * labelAt: 'end' (mặc định) | 'max' (giữa, phía trên đỉnh) | { below: y } (cạnh phải đoạn đi xuống, chỗ đường cắt mức y).
 * rightMargin: lề phải; mặc định chừa chỗ cho nhãn ở lề khi có đường chạm mép phải.
 */
const lineChart = ({ title, subtitle, xTitle, yTitle, series, bands = [], xCategories = null, yMaxHint = 0, endLabels = true, rightMargin, width = 680, height = 360 }) => {
  const M = { left: 64, right: rightMargin ?? (endLabels ? 150 : 24), top: 92, bottom: 52 };
  const W = width - M.left - M.right;
  const H = height - M.top - M.bottom;
  const allY = series.flatMap((s) => s.points.map((p) => p[1]));
  const yStep = niceStep(Math.max(yMaxHint, ...allY, 1));
  const yMax = Math.ceil(Math.max(yMaxHint, ...allY, 1) / yStep) * yStep;
  const xs = xCategories ?? series.flatMap((s) => s.points.map((p) => p[0]));
  const xMin = xCategories ? 0 : Math.min(...xs);
  const xMax = xCategories ? xCategories.length - 1 : Math.max(...xs);
  const X = (x) => M.left + (xCategories ? xCategories.indexOf(x) : x - xMin) * (W / Math.max(1e-9, xMax - xMin));
  const Y = (y) => M.top + H - (y / yMax) * H;

  const parts = [];
  // Vùng sự cố: mảng xám nhạt + chữ phụ
  for (const b of bands) {
    const x0 = X(Math.max(xMin, b.from));
    const x1 = X(Math.min(xMax, b.to));
    parts.push(`<rect class="band" x="${x0}" y="${M.top}" width="${Math.max(0, x1 - x0)}" height="${H}"/>`);
    parts.push(`<text class="sub" x="${x0 + 6}" y="${M.top + 14}">${esc(b.label)}</text>`);
  }
  // Lưới + nhãn trục y
  for (let v = 0; v <= yMax + 1e-9; v += yStep) {
    parts.push(`<line class="${v === 0 ? 'axis' : 'grid'}" x1="${M.left}" x2="${M.left + W}" y1="${Y(v)}" y2="${Y(v)}"/>`);
    parts.push(`<text class="tick" x="${M.left - 8}" y="${Y(v) + 4}" text-anchor="end">${fmt(v, yStep < 1 ? 1 : 0)}</text>`);
  }
  // Nhãn trục x
  const xTicks = xCategories ?? (() => {
    const step = niceStep(xMax - xMin, 6);
    const t = [];
    for (let v = Math.ceil(xMin / step) * step; v <= xMax + 1e-9; v += step) t.push(v);
    return t;
  })();
  for (const v of xTicks) parts.push(`<text class="tick" x="${X(v)}" y="${M.top + H + 18}" text-anchor="middle">${fmt(v)}</text>`);
  parts.push(`<text class="sub" x="${M.left + W / 2}" y="${height - 10}" text-anchor="middle">${esc(xTitle)}</text>`);
  parts.push(`<text class="sub" transform="translate(16 ${M.top + H / 2}) rotate(-90)" text-anchor="middle">${esc(yTitle)}</text>`);

  // Đường + điểm (vòng màu nền 2px) + nhãn trực tiếp
  const margin = []; // đường chạm mép phải: nhãn ở lề phải
  const inner = []; // nhãn trong vùng vẽ, ngay cạnh điểm neo
  series.forEach((s, i) => {
    if (!s.points.length) return;
    const d = s.points.map((p, k) => `${k ? 'L' : 'M'}${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join('');
    parts.push(`<path class="s${i} line" d="${d}"/>`);
    if (xCategories) {
      for (const p of s.points) parts.push(`<circle class="s${i} dot" cx="${X(p[0])}" cy="${Y(p[1])}" r="4.5"><title>${esc(`${s.name}: ${xTitle} ${p[0]} → ${fmt(p[1], 1)}`)}</title></circle>`);
    }
    const iMax = s.points.reduce((a, p, k) => (p[1] > s.points[a][1] ? k : a), 0);
    const iBelow = s.labelAt?.below == null ? -1 : s.points.findIndex((p, k) => k > iMax && p[1] <= s.labelAt.below);
    const at = s.labelAt === 'max' ? s.points[iMax] : iBelow >= 0 ? s.points[iBelow] : s.points.at(-1);
    const e = { x: X(at[0]), y: Y(at[1]), text: s.label ?? `${s.name}: ${fmt(at[1])}` };
    const w = e.text.length * 6.6; // ước lượng rộng hơn chữ thật một chút: dùng để tránh chồng nhau
    if (s.labelAt === 'max') inner.push({ x: e.x - w / 2, y: e.y - 10, w, text: e.text, anchor: 'middle' });
    else if (iBelow >= 0 && e.x + 8 + w <= width - 8) inner.push({ x: e.x + 8, y: e.y + 4, w, text: e.text });
    else if (iBelow >= 0) inner.push({ x: e.x - 8 - w, y: e.y + 4, w, text: e.text, anchor: 'end' }); // tràn mép phải: sang trái đường
    else if (e.x >= M.left + W - 4) margin.push({ ...e, oy: e.y });
    else inner.push({ x: e.x + 6, y: e.y - 8, w, text: e.text });
  });
  if (endLabels) {
    margin.sort((a, b) => a.y - b.y);
    for (let k = 1; k < margin.length; k += 1) if (margin[k].y - margin[k - 1].y < 15) margin[k].y = margin[k - 1].y + 15;
    for (const e of margin) {
      if (Math.abs(e.y - e.oy) > 2) parts.push(`<line class="leader" x1="${e.x + 6}" y1="${e.oy}" x2="${M.left + W + 8}" y2="${e.y}"/>`);
      parts.push(`<text class="lbl" x="${M.left + W + 12}" y="${e.y + 4}">${esc(e.text)}</text>`);
    }
    // Nhãn trong vùng vẽ: không tràn mép phải, không chồng lên nhãn khác, không cắt đường nào.
    // Thử các vị trí lân cận theo khoảng cách tăng dần; không có chỗ trống thì đẩy lên trên như cũ.
    const paths = series.map((s) => s.points.map((p) => [X(p[0]), Y(p[1])]));
    // e.w (6,6 px/ký tự) cố ý rộng để chừa chỗ; khi xét cắt đường dùng độ rộng sát chữ thật hơn, đặt theo neo của nhãn
    const textBox = (e, x, y) => {
      const tw = e.text.length * 5.8;
      const left = e.anchor === 'end' ? x + e.w - tw : e.anchor === 'middle' ? x + (e.w - tw) / 2 : x;
      return { x0: left - 3, x1: left + tw + 3, y0: y - 12, y1: y + 4 };
    };
    const crossesLine = (r) => paths.some((pts) => pts.some((p, k) => k > 0 && segHitsBox(pts[k - 1], p, r)));
    const overlapsLabel = (x, y, w, done) => done.some((q) => Math.abs(q.y - y) < 15 && x < q.x + q.w && q.x < x + w);
    const nudges = [];
    for (let dx = -36; dx <= 36; dx += 3) for (let dy = -45; dy <= 6; dy += 3) nudges.push([dx, dy]);
    nudges.sort((a, b) => Math.hypot(...a) - Math.hypot(...b));
    const done = [];
    for (const e of inner.sort((a, b) => b.y - a.y)) {
      if (e.x + e.w > width - 8) e.x = width - 8 - e.w;
      const fit = nudges.find(([dx, dy]) => {
        const x = e.x + dx;
        const y = e.y + dy;
        return x >= M.left + 2 && x + e.w <= width - 8 && y - 12 >= M.top && !overlapsLabel(x, y, e.w, done) && !crossesLine(textBox(e, x, y));
      });
      if (fit) { e.x += fit[0]; e.y += fit[1]; }
      else while (overlapsLabel(e.x, e.y, e.w, done)) e.y -= 15;
      done.push(e);
      const ax = e.anchor === 'end' ? e.x + e.w : e.anchor === 'middle' ? e.x + e.w / 2 : e.x;
      parts.push(`<text class="lbl" x="${ax}" y="${e.y}"${e.anchor ? ` text-anchor="${e.anchor}"` : ''}>${esc(e.text)}</text>`);
    }
  }
  // Chú giải (≥ 2 chuỗi): vạch màu + tên, chữ màu chữ
  let lx = M.left;
  const legend = series.length > 1
    ? series.map((s, i) => {
        const g = `<g transform="translate(${lx} 66)"><line class="s${i} key" x1="0" x2="16" y1="0" y2="0"/><text class="sub" x="22" y="4">${esc(s.name)}</text></g>`;
        lx += 34 + s.name.length * 6.6;
        return g;
      })
    : [];

  const css = (mode, c) => `
  .bg{fill:${c.surface}} .title{fill:${c.ink};font:600 15px ${FONT}} .sub{fill:${c.ink2};font:12px ${FONT}}
  .tick{fill:${c.ink2};font:11px ${FONT};font-variant-numeric:tabular-nums} .lbl{fill:${c.ink};font:12px ${FONT}}
  .grid{stroke:${c.grid};stroke-width:1} .axis{stroke:${c.axis};stroke-width:1} .band{fill:${c.band}}
  .leader{stroke:${c.axis};stroke-width:1} .line{fill:none;stroke-width:2;stroke-linejoin:round;stroke-linecap:round}
  .key{stroke-width:3;stroke-linecap:round} .dot{stroke:${c.surface};stroke-width:2}
  ${SERIES[mode].map((col, i) => `.s${i}.line,.s${i}.key{stroke:${col}} .s${i}.dot{fill:${col}}`).join(' ')}`;
  const FONT = 'system-ui,-apple-system,"Segoe UI",Roboto,sans-serif';
  const light = { surface: '#ffffff', ink: '#191919', ink2: '#666666', grid: '#e7e7e7', axis: '#c2c2c2', band: '#efefef' };
  const dark = { surface: '#191919', ink: '#efefef', ink2: '#9c9c9c', grid: '#303030', axis: '#474747', band: '#2a2a2a' };

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${esc(title)}">
<title>${esc(title)}</title>
<style>${css('light', light)}
@media (prefers-color-scheme: dark){${css('dark', dark)}}
</style>
<rect class="bg" width="${width}" height="${height}" rx="8"/>
<text class="title" x="${M.left - 48}" y="26">${esc(title)}</text>
<text class="sub" x="${M.left - 48}" y="46">${esc(subtitle)}</text>
${legend.join('\n')}
${parts.join('\n')}
</svg>
`;
};

const movingAvg = (pts, k = 5) => pts.map((p, i) => {
  const w = pts.slice(Math.max(0, i - k + 1), i + 1);
  return [p[0], w.reduce((s, q) => s + q[1], 0) / w.length];
});
const every = (rows, sec) => rows.filter((r, i) => i === rows.length - 1 || Math.round(r.t) % sec === 0);

// ===== Biểu đồ =====

const charts = (runs) => {
  const out = {};
  const steps = [1, 2, 4, 8].filter((w) => runs[`S1-w${w}`] || runs[`S2-w${w}`]);
  if (steps.length) {
    const thr = (prefix) => steps.filter((w) => runs[`${prefix}-w${w}`]?.summary.server.frameThroughput).map((w) => [w, runs[`${prefix}-w${w}`].summary.server.frameThroughput.steadyPerSec]);
    out['throughput.svg'] = lineChart({
      title: 'Số khung hình kiểm duyệt mỗi giây theo số worker-frame',
      subtitle: 'MockProvider 300 ± 100 ms, 20 job song song mỗi worker; trung bình ở 80% giữa của lượt đo',
      xTitle: 'Số container worker-frame',
      yTitle: 'Khung / giây',
      xCategories: steps,
      series: [
        { name: 'Không giới hạn TPS (S1)', points: thr('S1'), label: `S1: ${fmt(thr('S1').at(-1)?.[1])} khung/s` },
        { name: 'FRAME_TPS = 50, giả lập quota (S2)', points: thr('S2'), label: `S2: ${fmt(thr('S2').at(-1)?.[1])} khung/s` },
      ].filter((s) => s.points.length),
    });
  }
  const backlog = [1, 2, 4, 8].filter((w) => runs[`S1-w${w}`]);
  if (backlog.length) {
    out['s1-backlog.svg'] = lineChart({
      title: 'Số khung hình đang chờ trong queue mod-frame (S1)',
      subtitle: `${fmt(runs[`S1-w${backlog[0]}`].summary.config.videos)} video × ${runs[`S1-w${backlog[0]}`].summary.config.frames} khung mỗi lượt; số giây trên nhãn = lúc hàng chờ cạn, xử lý xong`,
      xTitle: 'Thời gian từ lúc bắt đầu gửi (giây)',
      yTitle: 'Khung đang chờ',
      rightMargin: 24,
      // Các đường ứ đầy cùng một mức nên nhãn ở đỉnh sẽ chồng nhau: đặt nhãn cạnh đoạn đi xuống (còn 20% mức cao nhất);
      // đường không ứ tới mức đó (worker đủ nhiều) thì đặt nhãn phía trên đỉnh của nó.
      series: (() => {
        const lines = backlog.map((w) => {
          const rows = every(runs[`S1-w${w}`].samples, 2);
          const lastBusy = rows.findLastIndex((r) => r.q_frame_wait > 0 || r.q_frame_active > 0);
          return { w, pts: rows.slice(0, Math.min(rows.length, lastBusy + 2)).map((r) => [r.t, r.q_frame_wait]) };
        });
        const ref = 0.2 * Math.max(1, ...lines.flatMap((l) => l.pts.map((p) => p[1])));
        return lines.map(({ w, pts }) => ({
          name: `${w} worker`,
          points: pts,
          labelAt: Math.max(0, ...pts.map((p) => p[1])) > ref ? { below: ref } : 'max',
          label: `${w} worker: ${fmt(pts.at(-1)?.[0])} s`,
        }));
      })(),
    });
  }
  const textRuns = [['S3-idle', 'Hệ thống rảnh (S3)'], ['S1-w8', 'Đang kiểm video, 8 worker-frame (S1)']].filter(([k]) => runs[k]?.summary.producer.series?.text?.length);
  if (textRuns.length) {
    const s1 = runs['S1-w8']?.summary.config;
    out['text-latency.svg'] = lineChart({
      title: 'Độ trễ tin text p95 (gửi → có kết quả) theo thời gian',
      subtitle: s1 ? `Mỗi điểm: p95 của tin gửi trong 5 giây. S1: ${fmt(s1.videos)} video, mỗi người gửi 3 video cùng lúc từ giây 0` : 'Mỗi điểm: p95 của tin gửi trong 5 giây',
      xTitle: 'Thời điểm gửi, tính từ lúc bắt đầu (giây)',
      yTitle: 'Độ trễ p95 (ms)',
      series: textRuns.map(([k, label]) => {
        const pts = runs[k].summary.producer.series.text.filter((b) => b.n >= 3).map((b) => [b.t, b.p95]);
        return { name: label, points: pts, label: `${k === 'S3-idle' ? 'Rảnh' : 'S1'}: ${fmt(pts.at(-1)?.[1])} ms` };
      }),
    });
  }
  if (runs['S1-w8'] && runs['S1-w8-disk']) {
    const perSec = (k) => {
      const rows = runs[k].samples;
      const last = rows.findLastIndex((r) => r.calls_frame > 0);
      return movingAvg(rows.slice(0, last + 1).map((r) => [r.t, r.calls_frame]));
    };
    out['s1-storage.svg'] = lineChart({
      title: 'Khung hình kiểm duyệt mỗi giây: storage trong RAM và trên đĩa',
      subtitle: '8 worker-frame, 2.000 video × 10 khung, trung bình trượt 5 giây. Đĩa: RustFS fsync chung đĩa với Mongo, Redis',
      xTitle: 'Thời gian từ lúc bắt đầu gửi (giây)',
      yTitle: 'Khung / giây',
      series: [
        { name: 'Storage trong RAM (tmpfs)', points: perSec('S1-w8'), label: `RAM: xong ở ${fmt(perSec('S1-w8').at(-1)[0])} s` },
        { name: 'Storage trên đĩa', points: perSec('S1-w8-disk'), label: `Đĩa: xong ở ${fmt(perSec('S1-w8-disk').at(-1)[0])} s` },
      ],
    });
  }
  if (runs.S5) {
    const s = runs.S5;
    const rows = s.samples;
    const prim = rows.map((r) => [r.t, r.calls_text + r.calls_image + r.calls_frame - r.calls_fallback]);
    const fb = rows.map((r) => [r.t, r.calls_fallback]);
    const lastBusy = rows.findLastIndex((r) => r.calls_frame + r.calls_text > 0);
    const o = s.summary.config.outage;
    out['s5-fallback.svg'] = lineChart({
      title: 'Lần gọi provider thành công mỗi giây: chính và dự phòng (S5)',
      subtitle: 'Trung bình trượt 5 giây. Vùng xám: provider chính sập (mock:control)',
      xTitle: 'Thời gian từ lúc bắt đầu gửi (giây)',
      yTitle: 'Lần gọi / giây',
      bands: [{ from: o.fromSec, to: o.toSec, label: 'Provider chính sập' }],
      series: [
        { name: 'Provider chính', points: movingAvg(prim).slice(0, lastBusy + 2), label: 'Provider chính' },
        { name: 'Provider dự phòng', points: movingAvg(fb).slice(0, lastBusy + 2), label: 'Dự phòng' },
      ],
    });
  }
  if (runs.S9) {
    const s = runs.S9;
    const rows = every(s.samples, 2);
    const o = s.summary.config.outage;
    out['s9-review.svg'] = lineChart({
      title: 'Tin đang chờ duyệt và chờ hậu kiểm khi provider text chính sập (S9)',
      subtitle: `Text 5 tin/giây, 30% có từ trong watchlist; job recheck / postcheck chạy mỗi ${fmt(s.summary.config.recheckEveryMs / 1000)} giây`,
      xTitle: 'Thời gian từ lúc bắt đầu gửi (giây)',
      yTitle: 'Số tin',
      bands: [{ from: o.fromSec, to: o.toSec, label: 'Provider chính sập' }],
      series: [
        { name: 'Chờ admin duyệt (review)', points: rows.map((r) => [r.t, r.st_review]), label: 'Chờ duyệt' },
        { name: 'Đã giao, chờ hậu kiểm', points: rows.map((r) => [r.t, r.pc_pending]), label: 'Chờ hậu kiểm' },
      ],
    });
  }
  return out;
};

// ===== results.md =====

const scenarioTitle = {
  'S3-idle': 'S3 (mốc): text khi hệ thống rảnh',
  S4: 'S4: nhiều lần gửi, ít file khác nhau (tầng 1 bằng SHA-256)',
  S5: 'S5: provider chính sập giữa chừng',
  S6: 'S6: cả hai provider sập (fail-closed)',
  S7: 'S7: docker kill một worker-frame giữa chừng',
  S8: 'S8: 3 instance API, nhiều socket',
  S9: 'S9: provider text chính sập rồi hoạt động lại',
  'S1b-ffmpeg': 'S1b: chi phí thật của bước prepare (ffmpeg)',
};
const titleOf = (name) =>
  name.endsWith('-disk') ? `${titleOf(name.slice(0, -5))} · đối chứng: storage ghi xuống đĩa` : scenarioTitle[name] ??
  (name.startsWith('S1-full') ? 'S1 (đầy đủ): 10.000 video, 8 worker-frame' : name.startsWith('S1-w') ? `S1: ${name.slice(4)} worker-frame, không giới hạn TPS` : name.startsWith('S2-w') ? `S2: ${name.slice(4)} worker-frame, FRAME_TPS = 50` : name);

const STEP_NAMES = { download: 'tải file + SHA-256 + tầng 1', extract: 'cắt khung', dedupe: 'dHash bỏ khung trùng', upload: 'upload khung', flow: 'tạo job (FlowProducer)' };

const section = (name, run) => {
  const s = run.summary;
  const p = s.producer;
  const sv = s.server;
  const lines = [`### ${titleOf(name)}`, '', `Thời điểm: ${s.at.replace('T', ' ').slice(0, 19)} UTC · thời gian đo ${fmt(s.durationSec, 1)} s · ${fmt(s.sockets)} socket · cấu hình \`${JSON.stringify(s.config)}\``, ''];
  const statuses = ['approved', 'blocked', 'review', 'error', 'send_error', 'timeout'];
  lines.push(table(['Phía client', ...statuses, 'gửi lại'], [[`${fmt(p.sent)} tin`, ...statuses.map((k) => fmt(p.byStatus[k] ?? 0)), fmt(p.retries)]]));
  lines.push('');
  const latRows = Object.entries(p.latencyMs).map(([k, v]) => [k, ms(v.sendToFinal.p50), ms(v.sendToFinal.p95), ms(v.sendToFinal.max), ms(v.steadyToFinal?.p95), ms(v.sendToReceiver.p50), ms(v.sendToReceiver.p95)]);
  if (latRows.length) {
    lines.push(table(['Độ trễ (client)', 'gửi → kết quả p50', 'p95', 'max', `p95 sau ${fmt((p.warmupMs ?? 15000) / 1000)} s đầu`, 'gửi → người nhận p50', 'p95'], latRows));
    lines.push('');
  }
  const d = p.delivery;
  lines.push(table(['Giao tin', 'được duyệt', 'đã tới người nhận', 'thiếu', 'giao 2 lần', 'tới người nhận khi chưa duyệt'], [['', fmt(d.approved), fmt(d.delivered), fmt(d.missing), fmt(d.duplicates), fmt(d.deliveredNotApproved)]]));
  lines.push('');
  const calls = Object.entries(sv.providerCalls).map(([k, v]) => [k, fmt(v.ok), fmt(v.fallbackOk), fmt(v.failed)]);
  if (calls.length) {
    lines.push(table(['Gọi provider (server)', 'chính, thành công', 'dự phòng, thành công', 'lỗi'], calls));
    lines.push('');
  }
  const v = sv.video ?? {};
  if (v.videos) {
    lines.push(
      table(
        ['Video (server)', 'kết quả tổng', 'khung cắt ra', 'bỏ do gần trùng', 'đã kiểm', 'bỏ qua nhờ dừng sớm', 'khung lỗi', 'tin trúng hash tầng 1'],
        [['', fmt(v.videos), fmt(v.framesExtracted), fmt(v.framesDeduped), fmt(v.framesChecked), fmt(v.framesSkippedEarlyStop), fmt(v.framesFailed), fmt(v.hashHits)]]
      )
    );
    lines.push('');
  }
  const ft = sv.frameThroughput;
  const extra = [
    ft ? `khung/giây ổn định **${fmt(ft.steadyPerSec, 1)}** (trung bình cả lượt ${fmt(ft.overallPerSec, 1)}, ${fmt(ft.calls)} lần gọi trong ${fmt(ft.activeSec)} s)` : null,
    sv.makespanSec !== null ? `từ tin đầu tới quyết định cuối ${fmt(sv.makespanSec, 1)} s` : null,
    sv.prepareMs ? `bước prepare p50 ${ms(sv.prepareMs.p50)}, p95 ${ms(sv.prepareMs.p95)} (${fmt(sv.prepareMs.n)} job)` : null,
    sv.prepareSteps && Object.keys(sv.prepareSteps).length
      ? `trong đó (p50 / p95): ${Object.entries(sv.prepareSteps).map(([k, x]) => `${STEP_NAMES[k] ?? k} ${ms(x.p50)} / ${ms(x.p95)}`).join(', ')}`
      : null,
    `đỉnh hàng chờ: mod-frame ${fmt(sv.peaks.frameQueue)}, mod-video ${fmt(sv.peaks.videoQueue)}, mod-text ${fmt(sv.peaks.textQueue)}, review ${fmt(sv.peaks.review)}, hậu kiểm ${fmt(sv.peaks.postcheckPending)}`,
    ...Object.entries(sv.decisionLatencyMs).map(([k, x]) => `server ${k}: tạo tin → quyết định p50 ${ms(x.p50)}, p95 ${ms(x.p95)}`),
    s.killed ? `container bị kill: \`${s.killed}\`` : null,
    s.recoveredAtSec ? `hàng chờ rút hết ở giây ${fmt(s.recoveredAtSec)} (còn lại ${fmt(s.leftInQueue)})` : null,
    p.typingReceived ? `"đang nhập…" tới người nhận: ${fmt(p.typingReceived)}` : null,
    Object.keys(p.transitions ?? {}).length ? `đổi trạng thái sau kết quả đầu tiên: ${Object.entries(p.transitions).map(([k, x]) => `${k} ${fmt(x)}`).join(', ')}` : null,
    Object.keys(p.errors ?? {}).length ? `lỗi gửi: ${Object.entries(p.errors).map(([k, x]) => `${fmt(x)} × \`${k.replace(/`/g, "'")}\``).join('; ')}` : null,
  ].filter(Boolean);
  lines.push(...extra.map((x) => `- ${x}`), '');
  return lines.join('\n');
};

const storageSection = ({ data }) =>
  [
    data.storage === 'disk' ? '### S0 (đối chứng): trần của object storage ghi xuống đĩa' : '### S0: trần của object storage (RustFS một node, dữ liệu trong RAM)',
    '',
    `Thời điểm: ${data.at.replace('T', ' ').slice(0, 19)} UTC · đối tượng ${fmt(data.objectBytes / 1000)} KB (cỡ một khung tổng hợp) · ${fmt(data.opsPerLevel)} thao tác mỗi mức · gọi thẳng cổng ${19000} của stack load test`,
    '',
    table(['Số yêu cầu song song', 'PUT / giây', 'PUT p50', 'PUT p95', 'GET / giây', 'GET p50', 'GET p95'], data.rows.map((r) => [fmt(r.concurrency), fmt(r.put.opsPerSec), ms(r.put.p50), ms(r.put.p95), fmt(r.get.opsPerSec), ms(r.get.p50), ms(r.get.p95)])),
    '',
    '- Mỗi video tổng hợp ở S1 tốn 12 PUT (file gốc, thumbnail, 10 khung) và 11 GET (file gốc, 10 khung).',
    '',
  ].join('\n');

const ORDER = ['S1-w1', 'S1-w2', 'S1-w4', 'S1-w8', 'S1-full-w8', 'S1-w8-disk', 'S2-w1', 'S2-w2', 'S2-w4', 'S2-w8', 'S3-idle', 'S4', 'S5', 'S6', 'S7', 'S8', 'S9', 'S1b-ffmpeg'];

const main = () => {
  const dirs = process.argv.slice(2);
  if (!dirs.length) throw new Error('Cách dùng: npm run loadtest:report -- <thư mục kết quả> [...]');
  const { runs, storage } = load(dirs.map((d) => path.resolve(d)));
  const names = Object.keys(runs).sort((a, b) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99));
  if (!names.length) throw new Error('Không thấy summary.json nào');
  for (const st of Object.values(storage)) {
    fs.mkdirSync(path.join(DOCS, 'data', st.name), { recursive: true });
    fs.copyFileSync(path.join(st.dir, 'storage.json'), path.join(DOCS, 'data', st.name, 'storage.json'));
  }

  fs.mkdirSync(path.join(DOCS, 'data'), { recursive: true });
  for (const name of names) {
    const dst = path.join(DOCS, 'data', name);
    fs.mkdirSync(dst, { recursive: true });
    for (const f of ['summary.json', 'samples.csv']) if (fs.existsSync(path.join(runs[name].dir, f))) fs.copyFileSync(path.join(runs[name].dir, f), path.join(dst, f));
  }
  const svgs = charts(runs);
  for (const [file, svg] of Object.entries(svgs)) fs.writeFileSync(path.join(DOCS, file), svg);

  const md = [
    '# Kết quả load test (sinh tự động)',
    '',
    `Sinh bởi \`npm run loadtest:report\` (backend/scripts/loadtest/report.js) ngày ${new Date().toISOString().slice(0, 10)}. Không sửa tay: chạy lại script để cập nhật. Phân tích và cách chạy: [../LOADTEST.md](../LOADTEST.md). Số liệu gốc: [data/](data/).`,
    '',
    'Cột "Phía client" đếm trạng thái cuối mà người gửi nhận qua `message_status`; `send_error` = server từ chối tin, `timeout` = không có kết quả trong 10 phút (tin mất / kẹt). "Giao 2 lần" và "tới người nhận khi chưa duyệt" đếm `new_message` phía người nhận theo `_id` (bất biến I5, I1).',
    '',
    ...Object.keys(storage).sort().map((k) => storageSection(storage[k])),
    ...names.map((n) => section(n, runs[n])),
  ].join('\n');
  fs.writeFileSync(path.join(DOCS, 'results.md'), md);
  console.log(`Đã ghi ${path.relative(ROOT, DOCS)}: results.md, ${Object.keys(svgs).join(', ') || '(không có biểu đồ)'}, data/ (${names.length} kịch bản)`);
};

main();
