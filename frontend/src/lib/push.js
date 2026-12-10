// Web push (Q16): service worker + PushSubscription, gửi lên /devices. Server chỉ push tin ĐÃ DUYỆT.
import { api } from './api';

export const pushSupported = () =>
  typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

let registration = null;

export const registerServiceWorker = async () => {
  if (!pushSupported()) return null;
  if (!registration) registration = await navigator.serviceWorker.register('/sw.js');
  return registration;
};

const urlBase64ToUint8Array = (base64) => {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};

/** Server có bật push không (có VAPID key) */
export const fetchPublicKey = async () => {
  try {
    const { publicKey } = await api('/devices/vapid-public-key', { auth: false });
    return publicKey;
  } catch {
    return null;
  }
};

/**
 * Đăng ký nhận push cho tài khoản đang đăng nhập.
 * @param {{ ask?: boolean }} opts  ask = hỏi quyền (chỉ gọi trong sự kiện bấm nút của người dùng)
 * @returns {Promise<'enabled'|'denied'|'unsupported'|'disabled'|'default'>}
 */
export const enablePush = async ({ ask = false } = {}) => {
  if (!pushSupported()) return 'unsupported';
  const key = await fetchPublicKey();
  if (!key) return 'disabled';
  let permission = Notification.permission;
  if (permission === 'default' && ask) permission = await Notification.requestPermission();
  if (permission !== 'granted') return permission === 'denied' ? 'denied' : 'default';
  const reg = await registerServiceWorker();
  await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  // Server đổi VAPID key thì subscription cũ vô dụng: huỷ rồi đăng ký lại
  const current = sub?.options?.applicationServerKey;
  if (sub && current) {
    const same = btoa(String.fromCharCode(...new Uint8Array(current))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') === key;
    if (!same) {
      await sub.unsubscribe();
      sub = null;
    }
  }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(key) });
  await api('/devices', { method: 'POST', body: { subscription: sub.toJSON() } });
  return 'enabled';
};

/** Lúc đăng xuất: gỡ thiết bị khỏi tài khoản để người dùng sau trên máy này không nhận push của mình */
export const disablePush = async () => {
  if (!pushSupported()) return;
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) return;
  await api('/devices', { method: 'DELETE', query: { endpoint: sub.endpoint } }).catch(() => {});
  await sub.unsubscribe().catch(() => {});
};
