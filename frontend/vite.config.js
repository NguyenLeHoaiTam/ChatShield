import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Dev: trình duyệt chỉ nói chuyện với Vite (localhost:5173), Vite chuyển tiếp giống nginx ở bản Docker:
//   /api/*      → API (bỏ tiền tố /api)
//   /socket.io  → API (websocket)
// Cookie refresh API đặt Path=/auth (REFRESH_COOKIE_PATH mặc định) được đổi thành /api/auth để trình duyệt
// gửi kèm khi gọi /api/auth/refresh. Bản Docker đặt thẳng REFRESH_COOKIE_PATH=/api/auth.
const API = process.env.VITE_API_TARGET || 'http://localhost:3000';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: API,
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api/, ''),
        cookiePathRewrite: { '/auth': '/api/auth' },
      },
      '/socket.io': { target: API, ws: true, changeOrigin: true },
    },
  },
  test: {
    environment: 'node',
    include: ['test/**/*.test.js'],
  },
});
