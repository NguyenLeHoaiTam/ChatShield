import { useEffect, useRef, useState } from 'react';
import { MEDIA_LIMITS } from '../lib/format';

const ACCEPT = [...MEDIA_LIMITS.image.mimeTypes, ...MEDIA_LIMITS.video.mimeTypes].join(',');
const MAX_LENGTH = 5000;

/**
 * Ô soạn tin: Enter gửi, Shift+Enter xuống dòng, nút đính kèm ảnh / video (hoặc kéo thả / dán ảnh).
 * Báo "đang nhập…" tối đa 1 lần / giây (server cũng chặn), tắt sau 3 giây không gõ.
 */
export default function Composer({ onSendText, onSendFile, onTyping, disabled }) {
  const [text, setText] = useState('');
  const [error, setError] = useState(null);
  const fileRef = useRef(null);
  const areaRef = useRef(null);
  const typingRef = useRef({ last: 0, timer: null });

  useEffect(() => () => clearTimeout(typingRef.current.timer), []);

  const stopTyping = () => {
    clearTimeout(typingRef.current.timer);
    if (typingRef.current.last) {
      typingRef.current.last = 0;
      onTyping?.(false);
    }
  };

  const onChange = (e) => {
    setText(e.target.value);
    setError(null);
    const now = Date.now();
    if (now - typingRef.current.last > 1000) {
      typingRef.current.last = now;
      onTyping?.(true);
    }
    clearTimeout(typingRef.current.timer);
    typingRef.current.timer = setTimeout(stopTyping, 3000);
  };

  const submit = () => {
    const value = text.trim();
    if (!value || disabled) return;
    if (value.length > MAX_LENGTH) {
      setError(`Tin nhắn tối đa ${MAX_LENGTH} ký tự`);
      return;
    }
    setText('');
    stopTyping();
    onSendText(value);
    areaRef.current?.focus();
  };

  const sendFiles = async (files) => {
    for (const file of files) {
      const problem = await onSendFile(file); // eslint-disable-line no-await-in-loop
      if (problem) {
        setError(`${file.name}: ${problem}`);
        break;
      }
    }
  };

  const onKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  const onPaste = (e) => {
    const files = [...(e.clipboardData?.files ?? [])];
    if (files.length) {
      e.preventDefault();
      sendFiles(files);
    }
  };

  const onDrop = (e) => {
    e.preventDefault();
    const files = [...(e.dataTransfer?.files ?? [])];
    if (files.length) sendFiles(files);
  };

  return (
    <div className="composer" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
      {error && <div className="composer-error" role="alert">{error}</div>}
      <div className="composer-row">
        <button type="button" className="icon-btn" title="Gửi ảnh / video" onClick={() => fileRef.current?.click()} disabled={disabled}>
          <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
            <path fill="currentColor" d="M21 19V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2zM8.5 13.5l2.5 3 3.5-4.5 4.5 6H5l3.5-4.5z" />
          </svg>
          <span className="sr-only">Gửi ảnh / video</span>
        </button>
        <input
          ref={fileRef}
          type="file"
          accept={ACCEPT}
          multiple
          hidden
          onChange={(e) => {
            sendFiles([...e.target.files]);
            e.target.value = '';
          }}
        />
        <textarea
          ref={areaRef}
          className="composer-input"
          rows={1}
          placeholder={disabled ? 'Đang kết nối lại…' : 'Nhập tin nhắn…'}
          value={text}
          onChange={onChange}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          onBlur={stopTyping}
          maxLength={MAX_LENGTH + 100}
        />
        <button type="button" className="btn primary" onClick={submit} disabled={disabled || !text.trim()}>
          Gửi
        </button>
      </div>
    </div>
  );
}
