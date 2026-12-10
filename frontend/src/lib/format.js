// Hiển thị: tên danh mục (DESIGN 7.3, categories.json), thời gian, dung lượng.

export const CATEGORY_LABELS = {
  sexual: 'Khiêu dâm',
  violence: 'Bạo lực',
  gore: 'Máu me, ghê rợn',
  terrorism: 'Khủng bố, cực đoan',
  hate: 'Thù ghét',
  self_harm: 'Tự gây hại',
  weapons: 'Vũ khí',
  drugs: 'Chất cấm',
  suggestive: 'Gợi cảm',
  alcohol: 'Rượu bia',
  tobacco: 'Thuốc lá',
  gambling: 'Cờ bạc',
  rude_gesture: 'Cử chỉ thô lỗ',
  harassment: 'Chửi bới, xúc phạm',
};

/** Danh mục admin được chọn khi chặn (bỏ nhóm "chỉ ghi lại") */
export const BLOCKABLE_CATEGORIES = ['sexual', 'violence', 'gore', 'terrorism', 'hate', 'self_harm', 'weapons', 'drugs'];

export const categoryLabel = (c) => (c ? CATEGORY_LABELS[c] ?? c : '');

export const STATUS_LABELS = {
  pending: 'Đang kiểm tra',
  approved: 'Đã duyệt',
  review: 'Chờ duyệt',
  blocked: 'Bị chặn',
  error: 'Lỗi',
};

// Mã lý do (DESIGN 10.2)
export const REASON_LABELS = {
  blocklist_hit: 'Khớp blocklist',
  watchlist_hit: 'Khớp watchlist',
  exception_suppressed: 'Bị cụm ngoại lệ bỏ qua',
  unaccented_match: 'Khớp dạng không dấu',
  hash_blocked: 'Hash đã bị chặn',
  hash_approved: 'Hash đã được duyệt',
  cache_allow: 'Cache: đã duyệt trước đó',
  above_high: 'Vượt ngưỡng cao',
  between_thresholds: 'Điểm nằm giữa 2 ngưỡng',
  below_low: 'Dưới ngưỡng thấp',
  composite: 'Luật tổ hợp',
  primary_failed: 'Provider chính lỗi',
  primary_circuit_open: 'Provider chính đang ngắt (breaker)',
  fallback_used: 'Dùng provider dự phòng',
  fallback_unverified: 'Dự phòng quyết, chờ kiểm tra lại',
  all_providers_failed: 'Mọi provider lỗi',
  rechecked_by_primary: 'Provider chính kiểm tra lại',
  postcheck_flag: 'Hậu kiểm gắn cờ',
  frame_blocked: 'Khung video vi phạm',
  frame_failed: 'Có khung video không kiểm tra được',
  invalid_media: 'File không hợp lệ',
  stuck: 'Kẹt quá lâu',
  admin_approved: 'Admin duyệt',
  admin_blocked: 'Admin chặn',
};

/** "between_thresholds:violence" → "Điểm nằm giữa 2 ngưỡng · Bạo lực"; "frame_blocked@3000" → "… · 0:03" */
export const reasonLabel = (r) => {
  const s = String(r);
  const at = /^frame_blocked@(\d+)$/.exec(s);
  if (at) return `${REASON_LABELS.frame_blocked} · ${formatSeconds(Number(at[1]) / 1000)}`;
  const i = s.indexOf(':');
  const code = i < 0 ? s : s.slice(0, i);
  const arg = i < 0 ? null : s.slice(i + 1);
  const base = REASON_LABELS[code] ?? code;
  if (!arg) return base;
  return `${base} · ${CATEGORY_LABELS[arg] ?? arg}`;
};

export const MEDIA_LIMITS = {
  image: { maxBytes: 10 * 1024 * 1024, mimeTypes: ['image/jpeg', 'image/png', 'image/webp'] },
  video: { maxBytes: 50 * 1024 * 1024, mimeTypes: ['video/mp4', 'video/webm', 'video/quicktime'], maxDurationSec: 60 },
};

export const formatBytes = (n) => {
  if (n == null) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
};

const pad = (n) => String(n).padStart(2, '0');

/** Giờ:phút nếu hôm nay, ngày/tháng giờ:phút nếu khác ngày */
export const formatTime = (value) => {
  if (!value) return '';
  const d = new Date(value);
  const now = new Date();
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (d.toDateString() === now.toDateString()) return hm;
  const sameYear = d.getFullYear() === now.getFullYear();
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}${sameYear ? '' : `/${d.getFullYear()}`} ${hm}`;
};

export const formatDateTime = (value) => {
  if (!value) return '';
  const d = new Date(value);
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};

/** 95000 → "1 phút 35 giây" */
export const formatDuration = (ms) => {
  if (ms == null) return '';
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} giây`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} phút${s % 60 ? ` ${s % 60} giây` : ''}`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} giờ${m % 60 ? ` ${m % 60} phút` : ''}`;
  return `${Math.floor(h / 24)} ngày`;
};

export const formatSeconds = (sec) => {
  if (sec == null) return '';
  const s = Math.round(sec);
  return `${Math.floor(s / 60)}:${pad(s % 60)}`;
};

export const displayName = (u) => u?.displayName || u?.username || 'Người dùng';

export const initials = (u) => {
  const name = displayName(u).trim();
  const parts = name.split(/\s+/);
  const letters = parts.length > 1 ? parts[0][0] + parts[parts.length - 1][0] : name.slice(0, 2);
  return letters.toUpperCase();
};

export const percent = (v, digits = 1) => (v == null ? '—' : `${(v * 100).toFixed(digits)}%`);
