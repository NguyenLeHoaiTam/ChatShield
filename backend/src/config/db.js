const mongoose = require('mongoose');
const env = require('./env');
const logger = require('../utils/logger');

// Kết nối MongoDB. Index khai báo trong schema được tạo khi app khởi động (autoIndex),
// nên không cần tạo collection hay index bằng tay (DESIGN 14.5).
const connectDB = async (uri = env.MONGO_URI) => {
  await mongoose.connect(uri, {
    maxPoolSize: env.MONGO_MAX_POOL_SIZE,
    serverSelectionTimeoutMS: 10000,
  });
  logger.info({ host: mongoose.connection.host, db: mongoose.connection.name }, 'MongoDB đã kết nối');
  return mongoose.connection;
};

const disconnectDB = () => mongoose.disconnect();

module.exports = { connectDB, disconnectDB };
