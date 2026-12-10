import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { registerServiceWorker } from './lib/push';
import './styles.css';

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>
);

// Service worker chỉ để nhận web push; đăng ký sớm để bấm thông báo mở lại được app
registerServiceWorker().catch(() => {});
