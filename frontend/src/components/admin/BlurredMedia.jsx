import { forwardRef, useImperativeHandle, useRef, useState } from 'react';

/**
 * Ảnh / video chờ duyệt MẶC ĐỊNH LÀM MỜ (DESIGN 16): admin bấm mới hiện, bấm "Ẩn" để làm mờ lại.
 * ref.seek(giây) tua video tới đúng giây và hiện (bấm vào khung hình bị gắn cờ).
 */
const BlurredMedia = forwardRef(function BlurredMedia({ type, src, poster, alt = '', small = false }, ref) {
  const [revealed, setRevealed] = useState(false);
  const videoRef = useRef(null);

  useImperativeHandle(ref, () => ({
    seek: (sec) => {
      setRevealed(true);
      const v = videoRef.current;
      if (v) {
        v.currentTime = sec;
        v.pause();
      }
    },
  }));

  if (!src) return <div className={`blur-box missing ${small ? 'small' : ''}`}>Không còn file (đã xoá hoặc hết hạn)</div>;
  return (
    <div className={`blur-box ${revealed ? 'revealed' : ''} ${small ? 'small' : ''}`}>
      {type === 'video' ? (
        <video ref={videoRef} src={src} poster={poster ?? undefined} controls={revealed} preload="metadata" />
      ) : (
        <img src={src} alt={alt} />
      )}
      {!revealed ? (
        <button type="button" className="blur-cover" onClick={() => setRevealed(true)}>
          {small ? 'Hiện' : 'Nội dung có thể nhạy cảm · Bấm để xem'}
        </button>
      ) : (
        !small && (
          <button type="button" className="btn small blur-hide" onClick={() => setRevealed(false)}>Ẩn</button>
        )
      )}
    </div>
  );
});

export default BlurredMedia;
