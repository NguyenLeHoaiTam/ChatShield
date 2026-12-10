// Lỗi có HTTP status, ném từ service / controller; middleware xử lý lỗi đổi thành response JSON.
// details: trường thêm vào body (vd 409 kèm { claim } để admin biết ai đang xử lý tin).
class HttpError extends Error {
  constructor(status, message, code = undefined, details = undefined) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

module.exports = { HttpError };
