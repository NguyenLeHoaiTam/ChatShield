// Cắt theo code point (Array.from) thay vì .slice(): .slice() đếm UTF-16 nên có thể cắt đôi
// emoji (cặp surrogate) → ký tự lỗi trong preview / notification. Giữ từ chat-service.
const toPreview = (text, max) => {
  if (typeof text !== 'string') return '';
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : text;
};

// Escape để đưa chuỗi người dùng nhập vào RegExp (tìm user)
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

module.exports = { toPreview, escapeRegex };
