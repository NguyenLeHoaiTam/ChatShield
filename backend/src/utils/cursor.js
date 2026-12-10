const mongoose = require('mongoose');

// Mốc thời gian của cursor: nhận ISO string hoặc timestamp (ms). Không hợp lệ → null.
const parseCursorDate = (value) => {
  if (typeof value !== 'string' || !value) return null;
  const num = Number(value);
  const date = new Date(Number.isNaN(num) ? value : num);
  return Number.isNaN(date.getTime()) ? null : date;
};

// Điều kiện "nằm trước / sau mốc (sortAt, _id)" đúng thứ tự sort { sortAt, _id }.
// op = '$lt' → cũ hơn mốc; '$gt' → mới hơn. Có _id thì tin cùng millisecond được so tiếp theo
// _id nên không sót tin (giữ từ chat-service, đổi createdAt → sortAt, DESIGN 8.6).
const cursorFilter = (op, date, id) =>
  id
    ? {
        $or: [
          { sortAt: { [op]: date } },
          { sortAt: date, _id: { [op]: new mongoose.Types.ObjectId(id) } },
        ],
      }
    : { sortAt: { [op]: date } };

module.exports = { parseCursorDate, cursorFilter };
