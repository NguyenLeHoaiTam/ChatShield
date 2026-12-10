import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import ConversationView from '../components/ConversationView';
import Sidebar from '../components/Sidebar';
import { useChat } from '../state/ChatContext';

export default function ChatPage() {
  const { conversationId } = useParams();
  const { openConversation, closeConversation } = useChat();
  const navigate = useNavigate();
  const [error, setError] = useState(null);

  useEffect(() => {
    setError(null);
    if (!conversationId) {
      closeConversation();
      return;
    }
    openConversation(conversationId).catch((e) => {
      setError(e?.status === 404 || e?.status === 400 ? 'Không tìm thấy cuộc trò chuyện' : 'Không tải được cuộc trò chuyện');
    });
  }, [conversationId, openConversation, closeConversation]);

  // Rời trang chat (vd sang trang admin) thì rời phòng
  useEffect(() => () => closeConversation(), [closeConversation]);

  return (
    <div className={`chat-layout ${conversationId ? 'has-active' : ''}`}>
      <Sidebar activeId={conversationId} />
      {conversationId && !error && <ConversationView key={conversationId} conversationId={conversationId} />}
      {conversationId && error && (
        <section className="conversation empty-state">
          <p>{error}</p>
          <button type="button" className="btn" onClick={() => navigate('/')}>Về hộp thư</button>
        </section>
      )}
      {!conversationId && (
        <section className="conversation empty-state">
          <img src="/favicon.svg" alt="" width="64" height="64" />
          <h2>Chọn một cuộc trò chuyện</h2>
          <p>Ảnh, video và tin nhắn đều được kiểm tra an toàn trước khi tới người nhận. Tin chưa qua kiểm tra chỉ bạn thấy.</p>
        </section>
      )}
    </div>
  );
}
