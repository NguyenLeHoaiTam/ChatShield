// Xử lý lỗi tập trung. Express 5 tự chuyển promise bị reject trong handler về đây.
const mongoose = require('mongoose');
const { HttpError } = require('../../utils/httpError');
const logger = require('../../utils/logger');

const notFound = (req, res) => res.status(404).json({ message: 'Không tìm thấy', code: 'NOT_FOUND' });

// eslint-disable-next-line no-unused-vars
const errorHandler = (err, req, res, next) => {
  if (err instanceof HttpError) {
    if (err.headers) res.set(err.headers);
    return res.status(err.status).json({ ...(err.details ?? {}), message: err.message, code: err.code });
  }
  if (err instanceof mongoose.Error.ValidationError || err instanceof mongoose.Error.CastError) {
    return res.status(400).json({ message: err.message, code: 'VALIDATION' });
  }
  // Lỗi của body-parser (JSON hỏng, body quá lớn) đã có status
  if (err.type && Number.isInteger(err.status) && err.status < 500) {
    return res.status(err.status).json({ message: 'Request không hợp lệ', code: 'BAD_REQUEST' });
  }
  logger.error({ err: err.message, stack: err.stack, path: req.path }, 'Lỗi không xử lý được');
  return res.status(500).json({ message: 'Lỗi máy chủ', code: 'INTERNAL' });
};

module.exports = { notFound, errorHandler };
