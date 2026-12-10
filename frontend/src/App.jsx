import { useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router';
import { AuthProvider, useAuth } from './state/AuthContext';
import { ChatProvider } from './state/ChatContext';
import { LoginPage, RegisterPage } from './pages/AuthPages';
import ChatPage from './pages/ChatPage';
import AdminLayout from './pages/admin/AdminLayout';
import ReviewQueuePage from './pages/admin/ReviewQueuePage';
import MessagesPage from './pages/admin/MessagesPage';
import PostchecksPage from './pages/admin/PostchecksPage';
import RulesPage from './pages/admin/RulesPage';
import HashesPage from './pages/admin/HashesPage';
import StatsPage from './pages/admin/StatsPage';
import ConfigPage from './pages/admin/ConfigPage';

/** Bấm vào thông báo push khi app đang mở: service worker nhắn tab chuyển tới phòng đó */
function PushNavigation() {
  const navigate = useNavigate();
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return undefined;
    const onMessage = (e) => {
      if (e.data?.type === 'open' && typeof e.data.url === 'string' && e.data.url.startsWith('/')) navigate(e.data.url);
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, [navigate]);
  return null;
}

function Splash() {
  return (
    <div className="splash">
      <img src="/favicon.svg" alt="" width="56" height="56" />
      <p>Đang mở ChatShield…</p>
    </div>
  );
}

function GuestOnly({ children }) {
  const { status } = useAuth();
  const location = useLocation();
  if (status === 'loading') return <Splash />;
  if (status === 'authed') return <Navigate to={location.state?.from ?? '/'} replace />;
  return children;
}

function AuthedApp() {
  const { status, user } = useAuth();
  const location = useLocation();
  if (status === 'loading') return <Splash />;
  if (status !== 'authed') return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  const isAdmin = user?.role === 'admin';
  return (
    // key theo user: đổi tài khoản thì dựng lại socket + state chat từ đầu
    <ChatProvider key={user._id}>
      <PushNavigation />
      <Routes>
        <Route path="/" element={<ChatPage />} />
        <Route path="/c/:conversationId" element={<ChatPage />} />
        {isAdmin && (
          <Route path="/admin" element={<AdminLayout />}>
            <Route index element={<ReviewQueuePage />} />
            <Route path="messages" element={<MessagesPage />} />
            <Route path="postchecks" element={<PostchecksPage />} />
            <Route path="rules" element={<RulesPage />} />
            <Route path="hashes" element={<HashesPage />} />
            <Route path="stats" element={<StatsPage />} />
            <Route path="config" element={<ConfigPage />} />
          </Route>
        )}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </ChatProvider>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<GuestOnly><LoginPage /></GuestOnly>} />
          <Route path="/register" element={<GuestOnly><RegisterPage /></GuestOnly>} />
          <Route path="/*" element={<AuthedApp />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}
