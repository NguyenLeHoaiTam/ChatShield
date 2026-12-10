import { initials } from '../lib/format';

const COLORS = ['#0f766e', '#7c3aed', '#c2410c', '#0369a1', '#be123c', '#4d7c0f', '#a16207', '#4338ca'];

const colorOf = (id = '') => {
  let h = 0;
  for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return COLORS[h % COLORS.length];
};

export default function Avatar({ user, online = false, size = 40 }) {
  return (
    <span className="avatar" style={{ width: size, height: size, background: colorOf(user?._id ?? user?.id), fontSize: size * 0.38 }} aria-hidden="true">
      {initials(user)}
      {online && <span className="avatar-online" />}
    </span>
  );
}
