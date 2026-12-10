const mongoose = require('mongoose');

// Giữ từ chat-service. Chuẩn hoá id client gửi lên về hex thường 24 ký tự; không hợp lệ → null.
//
// Dùng isObjectIdOrHexString (chỉ nhận ObjectId / chuỗi 24 hex) thay vì isValidObjectId
// (nhận cả chuỗi 12 ký tự bất kỳ). Kết quả dùng làm TÊN ROOM: không chuẩn hoá thì client join
// "6AD0..." (hoa) vẫn qua kiểm tra DB nhưng vào room khác room tin nhắn được phát tới.
const normalizeObjectId = (id) =>
  mongoose.isObjectIdOrHexString(id) ? new mongoose.Types.ObjectId(id).toHexString() : null;

const toObjectId = (id) => new mongoose.Types.ObjectId(String(id));

const sameId = (a, b) => a != null && b != null && String(a) === String(b);

module.exports = { normalizeObjectId, toObjectId, sameId };
