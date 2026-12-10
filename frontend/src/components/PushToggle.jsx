import { useEffect, useState } from 'react';
import { enablePush, fetchPublicKey, pushSupported } from '../lib/push';

const TITLES = {
  enabled: 'Đã bật thông báo',
  default: 'Bật thông báo tin nhắn mới',
  denied: 'Trình duyệt đang chặn thông báo của trang này',
  unsupported: 'Trình duyệt không hỗ trợ thông báo',
  disabled: 'Máy chủ chưa bật web push (thiếu VAPID key)',
};

/** Chuông bật web push. Quyền thông báo chỉ được hỏi khi người dùng bấm (yêu cầu của trình duyệt). */
export default function PushToggle() {
  const [status, setStatus] = useState('default');

  useEffect(() => {
    let alive = true;
    (async () => {
      if (!pushSupported()) return setStatus('unsupported');
      if (!(await fetchPublicKey())) return alive && setStatus('disabled');
      // Đã cho phép từ trước: đăng ký lại cho tài khoản này, không hỏi gì
      const s = await enablePush({ ask: false }).catch(() => 'default');
      if (alive) setStatus(s);
      return undefined;
    })();
    return () => {
      alive = false;
    };
  }, []);

  const click = async () => {
    if (status !== 'default') return;
    setStatus(await enablePush({ ask: true }).catch(() => 'default'));
  };

  if (status === 'unsupported' || status === 'disabled') return null;
  return (
    <button type="button" className={`icon-btn push-${status}`} title={TITLES[status]} onClick={click} aria-label={TITLES[status]}>
      <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
        <path
          fill="currentColor"
          d="M12 22a2.5 2.5 0 0 0 2.45-2h-4.9A2.5 2.5 0 0 0 12 22zm7-6V11a7 7 0 0 0-5.5-6.84V3.5a1.5 1.5 0 0 0-3 0v.66A7 7 0 0 0 5 11v5l-2 2v1h18v-1z"
        />
        {status === 'denied' && <path stroke="currentColor" strokeWidth="2" d="M4 4l16 16" />}
      </svg>
    </button>
  );
}
