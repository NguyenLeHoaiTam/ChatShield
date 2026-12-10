# ChatShield: tài liệu thiết kế

> **Trạng thái: v0.8. GĐ0 (khung), GĐ1 (chat lõi + auth), GĐ2 (pipeline + MockProvider), GĐ3 (provider thật, recheck / postcheck, eval vòng 1–2), GĐ4 (API admin), GĐ5 (frontend React + web push) đã xong; GĐ6 xong phần load test (kết quả ở [LOADTEST.md](LOADTEST.md)), còn `FLOW.md` và `MODERATION.md`. 166 test backend + 12 test frontend xanh, kịch bản end-to-end 28 bước trên trình duyệt qua. Tiếp theo: eval ảnh với Rekognition thật, mở rộng tầng 1 + bộ test giữ riêng, `FLOW.md` / `MODERATION.md`, báo cáo.**
> Những chỗ code khác bản thiết kế ban đầu được ghi ở [mục 24](#24-thay-đổi-khi-code).
> Những chỗ đánh dấu **⟨Qn⟩** là đề xuất của tôi, đang chờ bạn chốt. Danh sách câu hỏi nằm ở [mục 22](#22-câu-hỏi-cần-chốt).
> Thông tin về provider (nhãn, giới hạn, quota) đã đối chiếu tài liệu chính thức ngày 27/11/2026, nguồn ở [mục 23](#23-nguồn-đã-kiểm-tra).
>
> **v0.2 (27/11/2026):** đã chốt Q1. Text dùng **tầng 1 → OpenAI Moderation → Qwen3Guard (tự chạy) → admin**.
> Azure bị loại. Sightengine chỉ còn dùng cho ảnh. Lý do chọn và loại từng provider ở [11.7](#117-các-provider-text-đã-cân-nhắc).
> Đã chốt thêm: Q1b (phương án A), Q1c (có hậu kiểm), Q2 (xếp theo lúc được duyệt), Q3 (3 mức, chửi bới chỉ ghi lại),
> Q4 (giới hạn media theo đề xuất), Q5 (S3 giả lập cho mọi môi trường), Q6 (test dùng Docker),
> Q6b (dev dùng MongoDB trong Docker), Q7 (access + refresh token). **Nhóm A đã chốt hết.**
> 28/11/2026 chốt thêm nhóm B: Q9 (người gửi xem lại media khi đang duyệt), Q10 (để sau), Q12 (file không hợp lệ = `error` không retry).

Web nhắn tin realtime, **kiểm duyệt mọi tin (text, ảnh, video) TRƯỚC KHI GIAO**. Trọng tâm là pipeline kiểm duyệt
3 tầng. Phần chat tận dụng chat-service đã làm ở môn Phát triển phần mềm theo hướng dịch vụ.

## Mục lục

1. [Mục tiêu, phạm vi, bất biến an toàn](#1-mục-tiêu-phạm-vi-bất-biến-an-toàn)
2. [Tận dụng chat-service: giữ / sửa / bỏ](#2-tận-dụng-chat-service-giữ--sửa--bỏ)
3. [Kiến trúc tổng thể](#3-kiến-trúc-tổng-thể)
4. [Cấu trúc thư mục](#4-cấu-trúc-thư-mục)
5. [Xác thực và phân quyền](#5-xác-thực-và-phân-quyền)
6. [Schema dữ liệu](#6-schema-dữ-liệu)
7. [REST API và Socket.IO events](#7-rest-api-và-socketio-events)
8. [Luồng một tin nhắn: gửi → kiểm duyệt → giao](#8-luồng-một-tin-nhắn-gửi--kiểm-duyệt--giao)
9. [Pipeline kiểm duyệt 3 tầng](#9-pipeline-kiểm-duyệt-3-tầng)
10. [Định dạng chung ModerationResult](#10-định-dạng-chung-moderationresult)
11. [Mapping nhãn provider → danh mục chung](#11-mapping-nhãn-provider--danh-mục-chung)
12. [Cấu hình ngưỡng và luật](#12-cấu-hình-ngưỡng-và-luật)
13. [Thiết kế queue](#13-thiết-kế-queue)
14. [Scale ngang: Socket.IO, presence, Redis](#14-scale-ngang-socketio-presence-redis)
15. [Upload và truy cập media](#15-upload-và-truy-cập-media)
16. [Trang admin](#16-trang-admin)
17. [Bộ dữ liệu đánh giá](#17-bộ-dữ-liệu-đánh-giá)
18. [Kế hoạch demo khả năng scale](#18-kế-hoạch-demo-khả-năng-scale)
19. [Kiểm thử](#19-kiểm-thử)
20. [Biến môi trường](#20-biến-môi-trường)
21. [Kế hoạch theo giai đoạn](#21-kế-hoạch-theo-giai-đoạn)
22. [Câu hỏi cần chốt](#22-câu-hỏi-cần-chốt)
23. [Nguồn đã kiểm tra](#23-nguồn-đã-kiểm-tra)
24. [Thay đổi khi code](#24-thay-đổi-khi-code)

---

## 1. Mục tiêu, phạm vi, bất biến an toàn

### 1.1 Phạm vi

| Có | Chưa làm (schema vẫn chuẩn bị sẵn) | Ngoài phạm vi |
|---|---|---|
| Đăng ký, đăng nhập, JWT, phân quyền user / admin | Chat nhóm: tạo nhóm, thêm / xoá thành viên | Kiểm duyệt âm thanh trong video |
| Chat 1-1 realtime (text, ảnh, video) | Caption kèm ảnh/video ⟨Q8⟩ | Gọi thoại / video |
| Kiểm duyệt 3 tầng cho mọi loại tin | Khiếu nại tin bị chặn (Q10: để sau) | Mã hoá đầu-cuối (mâu thuẫn với kiểm duyệt phía server) |
| Trang admin: hàng chờ duyệt, quản lý blocklist / hash, thống kê | | |
| Chạy nhiều instance (API và worker), demo load test | | |

### 1.2 Bất biến an toàn

Mọi thiết kế bên dưới phục vụ 5 bất biến này. Code review và test đều kiểm tra theo danh sách này.

| # | Bất biến | Hệ quả thiết kế |
|---|---|---|
| **I1** | Người nhận chỉ bao giờ nhận được tin `approved`, kể cả trong vài trăm ms | Mọi kênh có thể lộ nội dung (bảng 1.3) chỉ mở ở bước `publishMessage()` |
| **I2** | Fail-closed: không kiểm tra được thì **không** tự cho qua | Lỗi provider → fallback → retry → tầng 3 (admin). Không có nhánh nào "lỗi thì allow" |
| **I3** | Người nhận không phân biệt được tin bị chặn, tin chờ duyệt và "người gửi đã huỷ" | Chặn / chờ duyệt / lỗi đều phát cùng một event tắt dòng "đang gửi…", không có gì khác |
| **I4** | Mọi quyết định đều giải trình được | Mỗi tầng lưu một `ModerationResult` đầy đủ (nhãn gốc, điểm, bằng chứng, phiên bản ngưỡng) |
| **I5** | Job chạy lại (retry, worker chết giữa chừng) không giao tin 2 lần | Chuyển trạng thái bằng update có điều kiện `status ∈ {pending, review}`. Ai đến sau thì dừng |

### 1.3 Những chỗ có thể lộ nội dung trước khi duyệt và cách chặn

Đây là phần dễ sót nhất khi chuyển từ chat-service (gửi là giao ngay) sang mô hình "duyệt rồi mới giao".

| Kênh | Ở chat-service | Ở ChatShield |
|---|---|---|
| `new_message` | phát lúc gửi | chỉ phát trong `publishMessage()` |
| `conversation_updated` (preview hộp thư) | lúc gửi | chỉ lúc publish. `lastMessage` chỉ chứa tin đã duyệt |
| `unreadCount` (badge) | +1 lúc gửi | +1 lúc publish. Tin bị chặn không bao giờ được đếm |
| `messages_delivered` | lúc gửi | lúc publish |
| Web push | lúc gửi | lúc publish |
| `GET /conversations/:id/messages` | trả mọi tin | người khác chỉ thấy `approved`; người gửi thấy thêm tin của chính mình |
| Link media | (không có media) | bucket private, presigned GET chỉ cấp cho tin `approved` (người gửi: tin của mình chưa bị chặn) |
| Thumbnail video | — | cùng quy tắc với media |
| Dòng "A đang gửi ảnh…" | — | không mang nội dung, tự hết hạn |
| Log server | — | không log nội dung tin ở mức info, chỉ log id |

---

## 2. Tận dụng chat-service: giữ / sửa / bỏ

Đã đọc README.md, FLOW.md, toàn bộ `src/` và `test/` của chat-service (không mở `.env`).

| Thành phần chat-service | Xử lý | Ghi chú |
|---|---|---|
| `join_conversation` / `leave_conversation`: kiểm tra thành viên, tự rời phòng cũ, chuẩn hoá id, huỷ lượt join cũ khi bấm A→B nhanh (`socket.data.conversationId` ghi trước `await`), không join socket đã ngắt | **Giữ nguyên logic** | Room đổi tên thành `conv:<id>` và `user:<id>`. Lúc join / leave ghi thêm vào Redis (`viewing`), xem [14.3](#143-ai-đang-xem-phòng-nào-thay-cho-isuserinroom) |
| `send_message`: validate kiểu và độ dài, ack, `clientMessageId` với unique partial index, bắt E11000 để trả `duplicate: true` | **Giữ, tách đôi** | Phần "lưu + ack" vẫn nằm ở API. Phần "lastMessage / unread / new_message / push" chuyển sang `publishMessage()`, chạy lúc tin được duyệt |
| Cập nhật `lastMessage` chống race (`$not: {$gt}`, không khớp thì chỉ cập nhật participants) | **Giữ** | So theo `publishedAt` thay vì `createdAt`. `publishedAt` lấy `$$NOW` của MongoDB để mọi worker dùng chung một đồng hồ |
| Update nguyên tử bằng `arrayFilters` (`other.userId $ne sender`) | **Giữ** | Vốn đã đúng cho N người. Người đang online lọc bằng `$in: onlineIds` thay vì chỉ 1 người |
| Phân trang cursor `before` / `after` + id, `limit` 1–100, trả 400 khi tham số sai, index phủ đủ trường sort | **Sửa khoá sort** | `(createdAt, _id)` → `(sortAt, _id)`, lý do ở [8.6](#86-thứ-tự-hiển-thị-q2-đã-chốt). Thêm điều kiện "đã duyệt hoặc là tin của mình" |
| Hộp thư, `toInboxItem`, ẩn phòng rỗng, `updatedAt` chỉ đổi khi có tin mới (`timestamps: false`) | **Giữ, sửa** | Bỏ `jobId`. `recipient` (1 người) → `members[]` (N người). Bỏ `legacyUnread` vì DB mới |
| `lastDeliveredAt` / `lastReadAt` (`$max`), `messages_read`, `messages_delivered`, `deliverPendingMessages` lúc connect | **Giữ** | So với `publishedAt` |
| `typing`: chặn còn 1 event/giây, chỉ socket đã join, `except(user_<mình>)` | **Giữ nguyên** | |
| Presence có phạm vi (chỉ báo cho người chung phòng), `user_status_snapshot`, re-check sau `await` | **Giữ ý tưởng** | Dữ liệu chuyển từ `Map` trong RAM sang Redis |
| Web push: TTL 1 ngày, `topic`, `toPreview` cắt theo code point, whitelist endpoint (chống SSRF), tự dọn subscription 404/410 | **Giữ** | Chỉ bắn lúc publish, qua queue `notify`. Body của ảnh/video là "[Ảnh]" / "[Video]" |
| `getCorsOrigin`, `normalizeObjectId`, `constants.js` | **Giữ nguyên** | |
| `identifyUser` (header `x-user-id`), `io.use` đọc `auth.userId` | **Bỏ** | Thay bằng JWT, xem [mục 5](#5-xác-thực-và-phân-quyền) |
| `onlineUsers` (`Map`), `isUserInRoom` đọc `io.sockets.adapter.rooms` | **Bỏ** | Chỉ đúng khi chạy 1 instance. Thay bằng Redis |
| `Conversation.jobId`, unique `{jobId, pairKey}`, validate `length === 2` | **Bỏ / sửa** | `type: 'direct' \| 'group'`. Unique `pairKey` chỉ áp dụng cho direct |
| Cách test: spawn server + `mongodb-memory-server` + `socket.io-client`, assert có thông điệp, regression A–S | **Giữ** | Thêm Redis chạy trong container khi test, JWT ký bằng secret riêng cho test. Chuyển các kịch bản A–S còn áp dụng được sang project mới |

---

## 3. Kiến trúc tổng thể

```
                    presigned POST: file đi thẳng lên storage, không qua server
  ┌────────────┐ ─────────────────────────────────────────────────────▶ ┌────────────────────┐
  │ React SPA  │                                                        │ S3 giả lập (Docker),│
  │ (Vite)     │ ◀── presigned GET (chỉ khi tin đã approved) ────────── │ bucket private      │
  └─────┬──────┘                                                        └─────────▲──────────┘
        │ REST + WebSocket                                                        │ đọc file, ghi khung hình
  ┌─────▼──────┐  round-robin. Client chỉ dùng transport websocket                │
  │   nginx    │  nên không cần sticky session                                    │
  └──┬──────┬──┘                                                                  │
 ┌───▼──┐┌──▼───┐   API × N: Express + Socket.IO (@socket.io/redis-adapter)       │
 │api #1││api #2│ … xác thực, lưu tin `pending`, đẩy job. KHÔNG gọi provider       │
 └─┬──┬─┘└─┬──┬─┘                                                                 │
   │  │    │  └──────────── enqueue (BullMQ) ───────────┐                         │
   │  └────┴── pub/sub (adapter), presence ──────┐     │                          │
   ▼                                             ▼     ▼                          │
 MongoDB ◀───────────────────────────────────── Redis (noeviction + AOF)          │
   ▲                                             ▲     │                          │
   │                       emit (@socket.io/redis-emitter)                         │
   │   ┌─────────────────────────────────────────┴─────▼───────────────────┐      │
   └───┤ worker × N theo vai trò: text │ image │ video │ frame │ notify    ├──────┘
       └──────┬──────────────┬───────────────────┬──────────────┬─────────┘
              ▼              ▼                   ▼              ▼
       OpenAI Moderation  Qwen3Guard-0.6B    Amazon         Sightengine
       (text, chính)      (text, dự phòng;   Rekognition    (ảnh, dự phòng)
                          container `guard`  (ảnh + khung
                          TỰ CHẠY, không     hình, chính)
                          ra Internet)
       Mỗi cặp chính → dự phòng đứng sau circuit breaker
```

**Vì sao tách API và worker thành 2 process:**

- **Tải khác nhau.** API chủ yếu là I/O ngắn (socket, REST). Worker gọi API ngoài chậm (200 ms – vài giây) và chạy
  ffmpeg ngốn CPU. Gộp chung thì một đợt video làm chậm cả việc nhận tin.
- **Scale độc lập.** `docker compose up --scale worker-frame=8` mà không phải nhân bản API.
- **Lỗi cô lập.** Worker crash giữa job thì BullMQ đưa job về hàng chờ (stalled → chạy lại). Người dùng vẫn chat được.

**Stateless:** không process nào giữ state cần thiết trong RAM. Dữ liệu bền nằm ở MongoDB. Hàng đợi, presence và
pub/sub nằm ở Redis. File nằm ở S3. Cache trong RAM (blocklist đã biên dịch, cấu hình ngưỡng) chỉ là bản sao, có
version, nạp lại được bất cứ lúc nào.

**Một codebase backend, nhiều vai trò.** API và worker dùng chung model, `ModerationResult`, cấu hình và
`publishMessage()`. Vì vậy chỉ có một package `backend/` với 2 entrypoint, build thành 1 Docker image. Compose chạy
image đó với `command` và biến `WORKER_QUEUES` khác nhau cho từng vai trò. Cách này tránh phải tách package chung
rồi đồng bộ phiên bản giữa các package.

---

## 4. Cấu trúc thư mục

```
ChatShield/
├─ docker-compose.yml          mongo, redis, storage (S3 giả lập), guard, api, worker-*, nginx, frontend
├─ .env.example                mọi biến, giá trị giả. .env thật bị .gitignore chặn
├─ docs/
│  ├─ DESIGN.md                (file này)
│  ├─ FLOW.md                  luồng chi tiết và lý do, viết dần theo từng giai đoạn (giống chat-service)
│  ├─ MODERATION.md            chính sách danh mục, cách chỉnh ngưỡng, cách đọc ModerationResult
│  ├─ LOADTEST.md              kịch bản và kết quả load test
│  └─ eval/                    kết quả đo precision/recall (sinh tự động)
├─ infra/
│  ├─ mongo/init-app-user.js   tạo tài khoản app (readWrite trên DB chatshield) lần đầu container chạy
│  ├─ guard/                   container Qwen3Guard: script tải / chuyển model sang GGUF, cấu hình llama.cpp server
│  ├─ nginx/nginx.conf         upstream api, proxy websocket /socket.io/
│  ├─ redis/redis.conf         maxmemory-policy noeviction, appendonly yes
│  └─ storage/                 khởi tạo S3 giả lập: tạo bucket private + CORS; script kiểm tra tương thích (GĐ0)
├─ dataset/
│  ├─ text/vi-moderation.csv   khoảng 200 câu có nhãn (mục 17)
│  └─ images/manifest.csv      danh sách ảnh và nhãn. File ảnh nhạy cảm KHÔNG commit (gitignore)
├─ backend/
│  ├─ package.json             "type": "commonjs", Node ≥ 20.19 (máy hiện có Node 24)
│  ├─ src/
│  │  ├─ config/               env.js (đọc và kiểm tra env, thiếu biến bắt buộc thì dừng), constants.js, cors.js,
│  │  │                        db.js, redis.js, storage.js, webPush.js
│  │  ├─ config/moderation/    categories.json, thresholds.json (có version), rules.json (luật tổ hợp),
│  │  │                        limits.json (kích thước, thời lượng, số media đang chờ)
│  │  ├─ models/               User, RefreshToken, Conversation, Message, Upload, MediaHash,
│  │  │                        KeywordRule, ProviderCall, UserDevice
│  │  ├─ api/
│  │  │  ├─ server.js          entrypoint API: DB → Redis → HTTP + Socket.IO
│  │  │  ├─ app.js             Express: helmet, CORS, cookie, JSON, routes, xử lý lỗi
│  │  │  ├─ middlewares/       requireAuth, requireRole, rateLimit, validate
│  │  │  ├─ routes/ controllers/   auth, users, conversations, messages, media, devices, admin/*
│  │  │  └─ socket/            index.js (io + adapter + kiểm tra JWT), handlers/ (conversation,
│  │  │                        message, read, typing), presence.js
│  │  ├─ worker/
│  │  │  ├─ index.js           entrypoint worker: mở các queue theo WORKER_QUEUES
│  │  │  ├─ processors/        text.js, image.js, videoPrepare.js, frame.js, videoDecide.js,
│  │  │  │                     notify.js, maintenance.js
│  │  │  └─ emitter.js         @socket.io/redis-emitter
│  │  ├─ moderation/           ← TRỌNG TÂM ĐỒ ÁN
│  │  │  ├─ result.js          tạo và kiểm tra ModerationResult (JSDoc typedef, enum)
│  │  │  ├─ pipeline/          text.js, image.js, video.js: điều phối tầng 1 → 2 → 3
│  │  │  ├─ tier1/
│  │  │  │  ├─ normalize/      vietnamese.js, teencode.json, leet.json, confusables.json
│  │  │  │  ├─ keywordMatcher.js   trie theo âm tiết, blocklist / watchlist / ngoại lệ
│  │  │  │  ├─ ruleStore.js    nạp KeywordRule từ Mongo, biên dịch, nạp lại khi version đổi
│  │  │  │  └─ hashCache.js    tra MediaHash theo SHA-256
│  │  │  ├─ providers/
│  │  │  │  ├─ index.js        registry: chọn provider chính / dự phòng theo env
│  │  │  │  ├─ breaker.js      bọc opossum: timeout, circuit breaker, fallback
│  │  │  │  ├─ errors.js       ProviderError { code, retryable, httpStatus }
│  │  │  │  ├─ mock.js         MockProvider (mục 9.6)
│  │  │  │  ├─ openaiText.js   POST /v1/moderations
│  │  │  │  ├─ qwenGuardText.js   gọi container guard (llama.cpp server), parse "Safety: … / Categories: …"
│  │  │  │  ├─ rekognitionImage.js
│  │  │  │  └─ sightengineImage.js
│  │  │  ├─ mapping/           openai.js, qwenguard.js, rekognition.js, sightengine.js: nhãn gốc → danh mục chung
│  │  │  ├─ decision/          thresholds.js, decide.js, composite.js (khủng bố), aggregateVideo.js
│  │  │  └─ media/             sniff.js (magic bytes), image.js (sharp), ffmpeg.js (probe, cắt khung), dhash.js
│  │  ├─ services/             messageService.js (createPending, publishMessage, finalizeHidden),
│  │  │                        conversationService.js, presenceService.js, storageService.js,
│  │  │                        queueService.js, authService.js, notificationService.js
│  │  └─ utils/                objectId.js, cursor.js, text.js (toPreview), logger.js (pino)
│  ├─ scripts/                 seed-admin.js, seed-rules.js, eval-dataset.js, loadtest/
│  └─ test/
│     ├─ helpers/              mongo in-memory, Redis trong container, ký JWT, spawn api/worker
│     ├─ unit/                 normalize, keywordMatcher, mapping, decide, aggregateVideo, result
│     ├─ integration/          auth, chat, pipeline (MockProvider), admin, media
│     └─ fixtures/             response JSON mẫu của từng provider (để test adapter, không gọi API)
└─ frontend/
   ├─ package.json             Vite + React + JavaScript
   └─ src/
      ├─ api/                  fetch có tự refresh token
      ├─ socket/               kết nối, join lại phòng và bù tin bị lỡ mỗi lần connect
      ├─ pages/                Login, Register, Chat, admin/ReviewQueue, admin/Rules, admin/Hashes, admin/Stats
      ├─ components/           MessageBubble (theo trạng thái), MediaUpload, BlurredMedia, SendingIndicator, …
      └─ hooks/ store/
```

---

## 5. Xác thực và phân quyền

### 5.1 Đăng ký, đăng nhập, token (Q7, đã chốt)

| Việc | Thiết kế | Lý do |
|---|---|---|
| Đăng ký | `username` (unique, 3–32 ký tự `[a-z0-9_.]`), `displayName`, `password` (≥ 8 ký tự). Không xác minh email | Đồ án không chấm phần này. Thêm email sau không phải đổi schema |
| Băm mật khẩu | `bcryptjs`, cost 10 | Bản thuần JS, không phải build native trên Windows |
| Access token | JWT HS256, sống **15 phút**. Claim: `sub` (userId), `role`, `tv` (tokenVersion). Client giữ trong RAM | Lộ thì chỉ dùng được 15 phút |
| Refresh token | Chuỗi ngẫu nhiên 256 bit trong cookie `httpOnly; SameSite=Strict; Path=/auth`, sống 7 ngày. DB chỉ lưu hash. **Mỗi lần dùng thì đổi token mới**; token cũ bị dùng lại thì thu hồi cả chuỗi | Logout và cấm user có hiệu lực thật. Không để JWT trong localStorage, nên XSS không lấy được token dài hạn |
| Chống dò mật khẩu | Rate limit đăng nhập 10 lần/phút/IP và 5 lần/phút/username (`rate-limiter-flexible` + Redis) | Áp dụng chung cho mọi instance API |

### 5.2 Socket phải kiểm tra JWT ngay lúc kết nối

```
Client:  io(URL, { transports: ['websocket'], auth: (cb) => cb({ token: getAccessToken() }) })
           ← dạng HÀM: mỗi lần reconnect lấy token mới (README chat-service mục 5.1, cách A)
Server:  io.use((socket, next) => {
           token = socket.handshake.auth?.token        ← KHÔNG đọc auth.userId hay query.userId nữa
           jwt.verify(token, JWT_ACCESS_SECRET, { algorithms: ['HS256'] })
             lỗi hoặc hết hạn → next(new Error('UNAUTHORIZED'))  → client refresh token rồi kết nối lại
           socket.data = { userId: sub, role }
           role === 'admin' → socket.join('admins')    ← nhận cập nhật hàng chờ duyệt realtime
         })
```

- Socket đã mở thì không bị cắt khi token hết hạn: chỉ kiểm tra lúc kết nối, giống mọi app chat. Khi
  **logout, cấm user hoặc đổi quyền**, server tăng `tokenVersion` rồi gọi `io.in('user:<id>').disconnectSockets()`.
  Lệnh này có hiệu lực trên mọi instance vì đi qua redis-adapter.
- REST dùng header `Authorization: Bearer <access>`. Không còn `x-user-id`.

### 5.3 Phân quyền

| Vai trò | Quyền |
|---|---|
| `user` | Chat trong phòng mình là thành viên. Xem media của tin đã duyệt, hoặc tin của mình chưa bị chặn |
| `admin` | Thêm: hàng chờ duyệt, xem nội dung đang chờ / bị chặn, quyết định, quản lý blocklist / watchlist / hash, thống kê |

`requireRole('admin')` **đọc lại role từ DB** (có cache 30 giây) chứ không chỉ tin claim trong JWT. Bị gỡ quyền admin
thì mất quyền ngay, không phải chờ token hết hạn. Tài khoản admin đầu tiên tạo bằng `npm run seed:admin`. Không có API
tự nâng quyền.

---

## 6. Schema dữ liệu

Tất cả là MongoDB (Mongoose 9). Id người dùng là `ObjectId`, ref tới `User` (chat-service dùng String vì không có
bảng user).

### 6.1 `users`

```js
{
  username: String,          // unique, chữ thường
  displayName: String,
  passwordHash: String,
  role: 'user' | 'admin',
  status: 'active' | 'banned',
  tokenVersion: Number,      // tăng khi logout mọi nơi / bị cấm / đổi role
  createdAt, updatedAt
}
```

### 6.2 `refresh_tokens`

```js
{ userId, tokenHash /* SHA-256 */, family /* chuỗi xoay vòng */, expiresAt /* TTL index */,
  revokedAt, replacedBy, userAgent, createdAt }
```

### 6.3 `conversations`: thiết kế sẵn cho nhóm

```js
{
  type: 'direct' | 'group',
  pairKey: String | null,    // CHỈ direct: 2 userId đã sort, nối bằng ':'
  name: String | null,       // CHỈ group
  avatarKey: String | null,  // CHỈ group (sau này: ảnh nhóm cũng phải qua kiểm duyệt)
  createdBy: ObjectId,
  participants: [{
    userId: ObjectId,
    role: 'owner' | 'admin' | 'member',   // direct: cả 2 là 'member'
    joinedAt: Date,
    lastReadAt: Date | null,      // giống chat-service, so với Message.publishedAt
    lastDeliveredAt: Date | null,
    unreadCount: Number,          // chỉ +1 lúc publish
  }],
  lastMessage: {                  // CHỈ tin ĐÃ DUYỆT
    messageId, type, preview /* text cắt 100 ký tự, hoặc "[Ảnh]", "[Video]" */,
    senderId, publishedAt
  },
  createdAt, updatedAt            // updatedAt = lần cuối có tin ĐƯỢC DUYỆT (timestamps: false như chat-service)
}
```

| Index | Mục đích |
|---|---|
| `{ pairKey: 1 }` unique, `partialFilterExpression: { type: 'direct' }` | Mỗi cặp chỉ có 1 phòng direct. Nhóm không bị ràng buộc này |
| `{ 'participants.userId': 1, updatedAt: -1 }` | Hộp thư (giữ từ chat-service) |

Validate: direct thì đúng 2 thành viên. Group thì 2 đến `MAX_GROUP_MEMBERS` (mặc định 100).

**Những chỗ code KHÔNG được giả định "chỉ có đúng 1 người kia":** cập nhật `unreadCount` và `lastDeliveredAt`
(arrayFilters theo tập người), phát `conversation_updated` (lặp qua participants), danh bạ cho presence (hợp mọi
phòng), "Đã xem" (theo từng thành viên), dòng "A đang gửi…" (phát vào room), push (lặp qua người không đang xem).
Chỉ có `POST /conversations/direct` và UI phòng direct mới dùng khái niệm "người kia".

### 6.4 `messages`

```js
{
  conversationId: ObjectId,
  senderId: ObjectId,
  clientMessageId: String,         // chống trùng khi gửi lại (giữ từ chat-service)
  type: 'text' | 'image' | 'video',
  text: String | null,             // ≤ 5000 ký tự. Ảnh/video: null cho tới khi làm caption ⟨Q8⟩
  media: {                         // CHỈ image/video
    key, mimeType /* đã sniff, không tin client */, size, width, height, durationSec,
    sha256, thumbnailKey, originalName /* đã làm sạch, MockProvider dùng */
  } | null,

  sortAt: Date,                    // khoá sắp xếp và phân trang. = createdAt, lúc publish = publishedAt (8.6)
  publishedAt: Date | null,        // thời điểm được duyệt (= lúc người nhận thấy)

  moderation: {
    status: 'pending' | 'approved' | 'blocked' | 'review' | 'error',
    final: {                       // quyết định cuối, null khi đang pending / review / error
      decision: 'allow' | 'block',
      decidedBy: 'system' | 'admin',
      decidedAt: Date,
      tier: 1 | 2 | 3,
      category: String | null,     // danh mục chính, hiện cho người gửi khi bị chặn
      reviewerId: ObjectId | null,
    } | null,
    results: [ModerationResult],   // mỗi tầng hoặc mỗi lần gọi provider một phần tử (mục 10)
    error: { code, retryable, message } | null,   // khi status = 'error'
    postcheck: { status: 'pending' | 'clean' | 'flagged', checkedAt, result, queuedAt, tries, lastError } | null,
                                   // CHỈ cho tin text do dự phòng cho qua (hậu kiểm, 9.4.4)
    recheck: { at, count, done, lastError } | null,
                                   // job recheck (9.4.4): lần đẩy gần nhất, số lượt (tối đa 5), đã có kết luận chưa
    attempt: Number,               // số lần chạy pipeline (người gửi bấm "Thử lại" thì +1)
    history: [{ status, at, by: 'system' | 'admin' | 'sender', actorId, note }]   // nhật ký kiểm toán
  },
  createdAt
}
```

| Index | Mục đích |
|---|---|
| `{ conversationId: 1, sortAt: -1, _id: -1 }` | Lịch sử, cursor 2 chiều. Phủ đủ trường sort như chat-service |
| `{ conversationId: 1, senderId: 1, clientMessageId: 1 }` unique, partial (`clientMessageId` là chuỗi) | Chống trùng (giữ nguyên) |
| `{ 'moderation.status': 1, createdAt: 1 }`, partial `status ∈ {review, pending}` | Hàng chờ admin, sweeper |
| `{ 'moderation.postcheck.status': 1, createdAt: 1 }`, partial `postcheck.status ∈ {pending, flagged}` | Job hậu kiểm, danh sách hậu kiểm của admin |
| `{ senderId: 1, 'moderation.status': 1, type: 1 }` | Đếm media đang chờ của mỗi user (giới hạn ở mục 15) |

Bằng chứng chi tiết từng khung hình **không** nhét hết vào message. Message chỉ giữ kết quả tổng và các khung bị gắn
cờ. Mọi lần gọi provider được ghi riêng vào `provider_calls` (6.8).

### 6.5 `uploads`: phiếu upload

```js
{ key /* uploads/<userId>/<uuid> */, userId, kind: 'image' | 'video', declaredMime, maxSize,
  status: 'presigned' | 'attached', messageId, expiresAt, createdAt }
```

Dùng để kiểm tra "file này đúng là của người gửi và chưa gắn vào tin nào". Job `maintenance` xoá file của các phiếu
không được gắn vào tin sau 24 giờ.

### 6.6 `media_hashes`: tầng 1 cho ảnh/video

```js
{
  sha256: String,                  // unique
  kind: 'image' | 'video',
  verdict: 'approved' | 'blocked',
  category: String | null,
  source: 'system' | 'admin',
  thresholdsVersion: String,       // phiên bản ngưỡng khi hệ thống ra quyết định
  firstMessageId, decidedBy, hits: Number, lastHitAt, createdAt, updatedAt
}
```

Quy tắc tra cache:

- `blocked` → chặn luôn.
- `approved` **do admin duyệt** → cho qua.
- `approved` **do hệ thống duyệt** → chỉ cho qua khi `thresholdsVersion` trùng phiên bản hiện tại. Siết ngưỡng thì
  cache cũ tự mất hiệu lực, không phải xoá tay.
- Admin quyết định ngược lại → ghi đè `verdict`, `source: 'admin'`.

### 6.7 `keyword_rules`: blocklist, watchlist, ngoại lệ

```js
{
  phrase: String,                  // admin nhập, có dấu, vd "chém gió"
  normalized: String,              // dạng chuẩn hoá có dấu
  unaccented: String,              // dạng không dấu
  list: 'block' | 'watch' | 'exception',
  category: String,                // 'exception' thì null
  matchUnaccented: Boolean,        // có khớp dạng không dấu không (mục 9.2.3)
  enabled: Boolean,
  source: 'seed' | 'admin',
  createdBy, note, createdAt, updatedAt
}
```

Kèm document `rules_meta { version }`, tăng 1 mỗi lần sửa rule. Worker so version mỗi 10 giây (hoặc nhận Redis
pub/sub `rules:changed`) rồi biên dịch lại trie. `rulesVersion` được ghi vào mọi `ModerationResult` của tầng 1.

### 6.8 `provider_calls`: nhật ký gọi provider, làm số liệu báo cáo

```js
{ messageId, kind: 'text' | 'image' | 'frame', tier, provider, isFallback, ok, errorCode, httpStatus,
  latencyMs, units /* số operation tính tiền */, labels /* nhãn đã map */, frameIndex, at }
```

TTL 90 ngày. Từ đây tính: độ trễ p50/p95 theo provider, tỉ lệ fallback, số lần gọi tiết kiệm được nhờ cache / dedupe,
chi phí ước tính.

### 6.9 `user_devices`

Giữ nguyên từ chat-service (PushSubscription, unique `endpoint`), đổi `userId` sang `ObjectId`.

### 6.10 Cấu hình nằm trong file, không nằm trong DB

`thresholds.json`, `categories.json`, `rules.json`, `limits.json` nằm trong `backend/src/config/moderation/`, có trường
`version`, được commit vào git. Lịch sử sửa ngưỡng chính là lịch sử git, và báo cáo trích được phiên bản nào cho số
liệu nào. Trang admin chỉ xem, không sửa ⟨Q15⟩.

---

## 7. REST API và Socket.IO events

### 7.1 REST (mọi route trừ `/auth/*` và `/health` đều cần `Authorization: Bearer`)

| Method | Path | Mô tả |
|---|---|---|
| POST | `/auth/register`, `/auth/login` | Trả `{ accessToken, user }` + cookie refresh |
| POST | `/auth/refresh`, `/auth/logout` | Đổi refresh token / thu hồi |
| GET | `/auth/me` | |
| GET | `/users?q=` | Tìm user để bắt đầu chat (tối đa 20 kết quả, không trả user bị cấm) |
| POST | `/conversations/direct` `{ userId }` | Tạo hoặc lấy phòng 1-1: **201** tạo mới / **200** đã có (giữ hành vi chat-service) |
| GET | `/conversations` | Hộp thư: phòng có ít nhất 1 tin đã duyệt, mới nhất trước |
| GET | `/conversations/:id` | 1 phòng, kể cả phòng rỗng |
| GET | `/conversations/:id/messages?limit&before&beforeId&after&afterId` | Cursor theo `(sortAt, _id)`. Người khác chỉ thấy tin `approved`, người gửi thấy thêm tin của mình |
| POST | `/media/presign` `{ kind, mimeType, size }` | Trả `{ uploadId, url, fields, expiresAt }` (presigned POST, mục 15) |
| GET | `/messages/:id/media` | Trả `{ url, thumbnailUrl, expiresAt }` (presigned GET 10 phút) nếu có quyền |
| GET/POST/DELETE | `/devices`, `/devices/vapid-public-key` | Giữ từ chat-service |
| *(sau)* | `POST /conversations/group`, `POST /conversations/:id/members`, `DELETE /conversations/:id/members/:userId` | Chat nhóm |
| | **Admin** (cần `requireRole('admin')`; đã code ở GĐ4, khác biệt ghi ở [24 GĐ4](#gđ4-10122026)) | |
| GET | `/admin/reviews?type&category&reason&limit&cursor` | Hàng chờ (status `review`), cũ nhất trước. `reason` khớp theo tiền tố. Trả `{ items, total, nextCursor }` |
| GET | `/admin/reviews/:messageId` | Chi tiết: nội dung, đoạn cần tô sáng, mọi `ModerationResult` (nhãn kèm ngưỡng low / high đang dùng), khung hình bị gắn cờ, link media tạm, lịch sử, claim |
| POST / DELETE | `/admin/reviews/:messageId/claim` | Nhận xử lý (khoá 5 phút, người giữ bấm lại thì gia hạn) / trả lại. Người khác đang giữ → **409** `CLAIMED` kèm `claim` |
| POST | `/admin/reviews/:messageId/decision` | `{ decision: 'approve' \| 'block', category?, note?, feedback?: { hash?, rule? } }` (mục 16). Tin đã được quyết → **409** `ALREADY_DECIDED` |
| POST | `/admin/reviews/rerun` | Chạy lại ngay các tin `review` do provider lỗi (Q13, job `recheck` với `force`). **202** `{ queued, jobId, breakerOpen }` |
| GET | `/admin/messages?status&type&decidedBy&senderId&limit&cursor`, `/admin/messages/:id` | Tra cứu mọi tin, mới nhất trước; chi tiết giống hàng chờ, xem được media cả khi tin đã bị chặn (đảo quyết định là Q10, để sau) |
| GET / POST | `/admin/postchecks?status&resolved`, `/admin/postchecks/:id/resolve` `{ note?, rule? }` | Danh sách tin hậu kiểm gắn cờ; đánh dấu đã xử lý (một lần, lần sau **409**) |
| GET / POST / PATCH / DELETE | `/admin/rules?list&category&q&enabled&source`, `/admin/rules/:id` | Blocklist / watchlist / ngoại lệ. Trùng sau chuẩn hoá → **409** |
| POST | `/admin/rules/test` `{ text }` | "Thử câu": tầng 1 chuẩn hoá ra gì, khớp rule nào, quyết định gì |
| GET / PATCH | `/admin/hashes?verdict&kind&source`, `/admin/hashes/:sha256` `{ verdict, category? }` | Xem, đảo `verdict` |
| GET | `/admin/stats?hours=24` | Số tin theo trạng thái / loại / tầng / provider, độ trễ p50 / p95, tỉ lệ fallback, cache, hàng chờ, hậu kiểm, độ dài queue, trạng thái breaker, nhãn chưa map |
| GET | `/admin/config` | Ngưỡng, danh mục, luật tổ hợp, giới hạn media, provider đang dùng (chỉ đọc) |

### 7.2 Socket.IO

**Client → Server**

| Event | Payload | Ack | Thay đổi so với chat-service |
|---|---|---|---|
| `join_conversation` | `{ conversationId }` | `{ ok }` / `{ error }` | Ghi thêm `viewing` vào Redis |
| `leave_conversation` | `{ conversationId }` | — | Xoá `viewing` |
| `send_message` | `{ conversationId, type, text?, uploadId?, clientMessageId }` | `{ ok, message, duplicate? }` | `message.moderation.status = 'pending'`. KHÔNG phát gì tới người nhận |
| `retry_message` | `{ messageId }` | `{ ok }` / `{ error }` | **Mới.** Chỉ cho tin của mình, `status = error` và `retryable` |
| `mark_as_read` | `{ conversationId }` | — | Giữ |
| `typing` | `{ conversationId, isTyping? }` | — | Giữ |

**Server → Client**

| Event | Payload | Gửi tới | Khi nào |
|---|---|---|---|
| `message_status` | `{ messageId, clientMessageId, conversationId, status, attempt, category, error, message }` | `user:<người gửi>` (mọi tab) | **Mới.** Mỗi lần trạng thái đổi, luôn kèm `message`. Ack và event này đi 2 đường nên có thể tới lệch thứ tự: client lấy bản có `attempt` lớn hơn; cùng `attempt` thì trạng thái cuối thắng `pending` |
| `new_message` | Message (bản công khai, không có `moderation`) | `conv:<id>` trừ các tab của người gửi | **Chỉ lúc publish.** Người gửi đã nhận tin qua `message_status` |
| `conversation_updated` | `{ conversationId, lastMessage, updatedAt, unreadCount, membersOnline }` | `user:<mỗi thành viên>` | Chỉ lúc publish |
| `media_sending` | `{ conversationId, userId, kind, active, ttlMs }` | `conv:<id>` trừ các tab của người gửi | **Mới.** Bắt đầu kiểm duyệt ảnh/video (`active: true`), lặp lại mỗi khoảng 10 giây khi video còn đang quét, tắt khi xong (`active: false`). Bất kể kết quả là gì |
| `messages_read`, `messages_delivered`, `user_typing`, `user_status_changed`, `user_status_snapshot` | như chat-service | như chat-service | Giữ |
| `review_queue_changed` | `{ added?: [id], removed?: [id], claimed?: [{ messageId, by, name, until }], released?: [id] }` | room `admins` | **Mới.** Trang admin cập nhật realtime. `removed` khi tin rời `review` vì bất kỳ lý do gì (admin quyết, recheck tự giao / chặn) |
| `postcheck_flagged` | `{ messageId, category, decision }` | room `admins` | **Mới (GĐ3).** Hậu kiểm thấy tin dự phòng đã cho qua là vi phạm (9.4.4) |

### 7.3 Trạng thái hiển thị

| `moderation.status` | Người gửi thấy | Người nhận thấy |
|---|---|---|
| `pending` | "Đang kiểm tra an toàn…" (ảnh/video kèm khung xem trước lấy từ file trên máy) | Ảnh/video: dòng "A đang gửi ảnh/video…", tự ẩn sau `ttlMs`. Text: không có gì (vốn đã có "đang nhập…") ⟨Q14⟩ |
| `approved` | Tin bình thường + Đã gửi / Đã nhận / Đã xem | Tin |
| `review` | "Tin nhắn đang chờ kiểm duyệt" | Không có gì |
| `blocked` | "Tin nhắn chưa được gửi vì vi phạm chính sách an toàn · Bạo lực" (không có link media) | Không có gì |
| `error` (retryable) | "Chưa kiểm tra được tin nhắn · Thử lại" | Không có gì |
| `error` (không retry được) | "Không gửi được: video dài quá 60 giây" (hoặc lý do khác, xem Q12 đã chốt) | Không có gì |

Tên danh mục hiển thị: `sexual` "Khiêu dâm", `violence` "Bạo lực", `gore` "Máu me, ghê rợn", `terrorism` "Khủng bố,
cực đoan", `hate` "Thù ghét", `self_harm` "Tự gây hại", `weapons` "Vũ khí", `drugs` "Chất cấm".

---

## 8. Luồng một tin nhắn: gửi → kiểm duyệt → giao

### 8.1 Gửi tin (API, mọi loại tin)

```
Client A ── send_message { conversationId, type, text | uploadId, clientMessageId } ──▶ API
  1. Validate theo type (giữ quy tắc của chat-service: chuỗi, không rỗng, ≤ 5000 ký tự,
     clientMessageId 1–100 ký tự). Rate limit: 30 tin / 10 giây / user (Redis, chung mọi instance)
  2. A là thành viên phòng? Không thì ack(error)
  3. Ảnh/video: phiếu Upload phải của A, đang 'presigned', chưa hết hạn
       → HeadObject: file có trên S3 và size ≤ giới hạn
       → số tin media 'pending' của A < giới hạn (vd 3 video, 10 ảnh)
  4. Message.create({ ..., sortAt: now, moderation: { status: 'pending', attempt: 1 } })
       trùng clientMessageId → ack({ ok, message: tin cũ kèm trạng thái HIỆN TẠI, duplicate: true }), DỪNG
  5. Upload → 'attached'
  6. Chỉ cập nhật PHẦN CỦA A: unreadCount = 0, lastReadAt / lastDeliveredAt $max now
       (đã gửi tin = đã đọc mọi tin trước đó, như chat-service). KHÔNG đụng lastMessage,
       KHÔNG đụng phần của người khác
  7. queue.add('mod-<type>', { messageId, attempt }, { jobId: '<type>-<messageId>-<attempt>' })
       lỗi (Redis sập) → status 'error' (retryable). Sweeper cũng sẽ đẩy lại (8.5)
  8. Ảnh/video: emit 'media_sending' { active: true, ttlMs: 20000 } → conv:<id>, except user:A
  9. ack({ ok: true, message })  +  emit 'message_status' pending → user:A (tab khác của A)
```

### 8.2 `publishMessage()`: tin được duyệt (worker tự duyệt, hoặc admin duyệt tay)

Toàn bộ bước 3–5 của `send_message` cũ trong chat-service chuyển về đây.

```
publishMessage(messageId, final)
  1. msg = Message.findOneAndUpdate(
           { _id, 'moderation.status': { $in: ['pending', 'review'] } },
           [ { $set: { 'moderation.status': 'approved', publishedAt: '$$NOW', sortAt: '$$NOW',
                       'moderation.final': final, ...history } } ],      ← pipeline update để dùng $$NOW
           { returnDocument: 'after' })
       null → đã có ai quyết định trước (job chạy lại, 2 admin bấm cùng lúc) → DỪNG   [I5]
       $$NOW: giờ của MongoDB. Mọi worker dùng chung một đồng hồ, không lệch giữa các máy

  2. Conversation (logic chống race của chat-service, đổi createdAt → publishedAt):
       findOneAndUpdate(
         { _id, 'lastMessage.publishedAt': { $not: { $gt: msg.publishedAt } } },
         { $set: { lastMessage, updatedAt: msg.publishedAt },
           $inc: { 'participants.$[other].unreadCount': 1 },
           $max: { 'participants.$[online].lastDeliveredAt': msg.publishedAt } },
         { arrayFilters: [ { 'other.userId': { $ne: sender } },
                           { 'online.userId': { $in: onlineIds } } ],   ← N người, presence từ Redis
           timestamps: false })
       không khớp (đã có tin mới hơn được publish) → chỉ chạy phần participants

  3. emit (worker dùng redis-emitter, API dùng io; cùng giao diện .to().emit()):
       new_message          → conv:<id>
       message_status       → user:<sender>       { status: 'approved', message }
       conversation_updated → user:<mỗi thành viên>   (unreadCount của riêng người đó)
       messages_delivered   → user:<sender>       nếu có người nhận đang online
       media_sending        → conv:<id>           { active: false }

  4. Thành viên không đang xem phòng (Redis viewing) → queue 'notify' (web push)
  5. Ảnh/video: MediaHash upsert 'approved'
```

### 8.3 `finalizeHidden()`: bị chặn / chờ duyệt / lỗi

```
finalizeHidden(messageId, status ∈ { 'blocked', 'review', 'error' }, info)
  1. findOneAndUpdate({ _id, status: 'pending' }   (admin chặn thì: status 'review'), …)
       null → dừng   [I5]
  2. emit 'message_status' → user:<sender>   { status, category? | error? }
  3. emit 'media_sending' { active: false } → conv:<id>
       ← GIỐNG HỆT lúc tin được duyệt hoặc người gửi huỷ. Người nhận không phân biệt được   [I3]
  4. review → emit 'review_queue_changed' → room 'admins'
  5. blocked + media → MediaHash upsert 'blocked'
  KHÔNG đụng Conversation, KHÔNG new_message, KHÔNG push, KHÔNG unreadCount   [I1]
```

### 8.4 Người gửi bấm "Thử lại"

```
retry_message { messageId } → tin của mình? status 'error'? error.retryable?
  → status 'pending', attempt + 1, history += { by: 'sender' }
  → queue.add(..., { jobId: '<type>-<messageId>-<attempt mới>' })
       ← jobId mới, vì job cũ có thể vẫn còn trong tập failed của BullMQ (add trùng jobId bị bỏ qua)
```

### 8.5 Sweeper: không để tin kẹt ở `pending`

Job lặp mỗi phút trong queue `maintenance`. Tin `pending` lâu hơn `STUCK_AFTER` (2 phút):

- Job tương ứng còn `waiting` / `active` / `delayed` → để yên. Khi có 10.000 video, chờ lâu là bình thường.
- Job không còn (enqueue lỗi, Redis mất dữ liệu) → đẩy lại job cùng `jobId`. Việc này thay cho outbox pattern.
- Đã đẩy lại quá 3 lần → `review` với `reason: 'stuck'` (fail-closed).

### 8.6 Thứ tự hiển thị (Q2, đã chốt)

**Vấn đề.** Tin được duyệt không theo thứ tự gửi. Ví dụ A gửi video lúc 10:00:00, quét mất 40 giây, rồi gửi text
lúc 10:00:05, text được duyệt ngay. Tệ hơn là trường hợp admin duyệt tay sau 2 tiếng.

- Nếu xếp theo `createdAt` (như chat-service): video hiện chen vào **giữa** lịch sử cũ, người nhận dễ không thấy.
  Điều kiện chống race của `lastMessage` cũng không cho video làm preview hộp thư, vì nó "cũ hơn" text.
- **Đã chốt: xếp theo `sortAt`.** `sortAt = createdAt` khi tạo, và đổi thành `publishedAt` lúc duyệt. Cách này giống
  trải nghiệm của Messenger: gửi video rồi gửi text ngay thì bên kia nhận text trước, video tới sau khi tải xong.
  - Người nhận luôn thấy tin mới ở cuối, đúng lúc nó tới.
  - Cursor `after` để bù tin bị lỡ khi reconnect vẫn đúng, vì tin mới publish luôn có `sortAt` lớn hơn.
  - Tin bị chặn hoặc chờ duyệt (chỉ người gửi thấy) giữ chỗ cũ theo `createdAt`.
  - Phía người gửi: tin được duyệt "nhảy" xuống cuối, khớp với cái người nhận thấy.
- Khi reconnect, client lấy `after = sortAt tin cuối − 5 giây` rồi gộp theo `_id`. Hai worker commit gần như cùng
  lúc có thể làm tin có `sortAt` nhỏ hơn hiện ra sau một nhịp; lùi 5 giây là để không sót tin đó.

---

## 9. Pipeline kiểm duyệt 3 tầng

### 9.1 Tổng quan

```
            ┌──────────────── Tin nhắn (pending) ────────────────┐
            ▼                        ▼                           ▼
          TEXT                     ẢNH                         VIDEO
            │                        │                           │
  ┌─────────▼─────────┐   ┌──────────▼──────────┐   ┌────────────▼─────────────┐
  │ TẦNG 1 (không API) │   │ TẦNG 1 (không API)  │   │ TẦNG 1 (không API)       │
  │ chuẩn hoá tiếng    │   │ sniff định dạng,    │   │ sniff, SHA-256 cả file   │
  │ Việt → blocklist / │   │ SHA-256 → tra       │   │ → tra MediaHash          │
  │ watchlist / ngoại  │   │ MediaHash           │   │ ffprobe: thời lượng      │
  │ lệ                 │   │                     │   │                          │
  └─┬──────┬──────┬───┘   └──┬──────┬──────┬────┘   └──┬──────┬──────┬─────────┘
 block   watch  không khớp  blocked approved không khớp  blocked approved không khớp
   │      │(cờ)   │          │       │        │          │       │        │
   ▼      └───┬───┘          ▼       ▼        │          ▼       ▼   ffmpeg 1 khung/giây
 CHẶN         │            CHẶN    DUYỆT      │        CHẶN    DUYỆT  + bỏ khung gần trùng
              ▼                                ▼                          │ FlowProducer
  ┌───────────────────────┐        ┌───────────────────────┐   ┌─────────▼─────────────┐
  │ TẦNG 2: OpenAI         │        │ TẦNG 2: Rekognition   │   │ TẦNG 2: mỗi khung như │
  │ Moderation (lỗi / 429 /│        │ (lỗi → Sightengine)   │   │ ảnh, song song, DỪNG  │
  │ timeout → Qwen3Guard)  │        │                       │   │ SỚM khi có khung chặn │
  └──┬───────┬───────┬────┘        └──┬───────┬───────┬────┘   └──┬───────┬──────┬─────┘
  < thấp  giữa   ≥ cao             < thấp  giữa   ≥ cao         allow   review  block
     │       │       │                │       │       │            │       │      │
   DUYỆT     │     CHẶN             DUYỆT     │     CHẶN          DUYỆT    │    CHẶN
             ▼                                ▼                            ▼
     ┌──────────────────────────────────────────────────────────────────────────┐
     │ TẦNG 3: admin duyệt tay. Cũng là đích khi MỌI provider lỗi sau khi đã     │
     │ retry (fail-closed). Quyết định có thể nạp ngược vào blocklist / hash     │
     └──────────────────────────────────────────────────────────────────────────┘
```

Loại tin quyết định queue và luồng xử lý. `type` do client khai báo chỉ là gợi ý: worker sniff magic bytes
(`file-type`). Khai "image" mà file thật là video, hoặc định dạng không hỗ trợ → `error` (không retry được).

### 9.2 Tầng 1, text: chuẩn hoá tiếng Việt và so 2 danh sách

#### 9.2.1 Các bước chuẩn hoá

Mỗi bước giữ **bản đồ vị trí** về chuỗi gốc. Nhờ vậy bằng chứng chỉ đúng đoạn trong tin gốc, và admin thấy được
đoạn đó được tô sáng.

| # | Bước | Ví dụ | Lý do |
|---|---|---|---|
| 1 | Unicode NFKC, chữ thường | `ＧＩẾＴ` → `giết` | Gộp ký tự full-width, tổ hợp dấu khác nhau về một dạng |
| 2 | Bỏ ký tự vô hình (U+200B–U+200D, U+FEFF, U+00AD) | `gi​ết` → `giết` | Chèn ký tự 0 độ rộng để lách bộ lọc |
| 3 | Đổi ký tự trông giống nhau (bảng nhỏ: Cyrillic `а е о р с х` → Latin) | `giеt` (е Cyrillic) → `giet` | Lách bằng chữ trông giống |
| 4 | Ghép chữ viết cách quãng: chuỗi ≥ 3 token 1 chữ cái, cách nhau bởi khoảng trắng hoặc `. - _ * /` | `g i ế t`, `g.i.ế.t` → `giết` | Vẫn giữ luồng token gốc để không làm hỏng câu bình thường |
| 5 | Leetspeak, **chỉ** áp dụng cho token trộn chữ và số | `gi3t` → `giet`, `ch3t` → `chet`; `3 người` giữ nguyên | Không đụng số thật |
| 6 | Teencode theo từ điển token | `ko`, `k`, `hok` → `không`; `j` đầu âm → `gi`; `f` → `ph`; `w` + nguyên âm → `qu`; `z` → `d` / `gi` (sinh cả 2 biến thể) | Chỉ những biến thể ảnh hưởng tới việc khớp |
| 7 | Gộp ký tự lặp (≥ 2 → 1) trong dạng dùng để khớp | `chếttttt` → `chết` | Âm tiết tiếng Việt gần như không có chữ đôi. Rule cũng được chuẩn hoá cùng cách nên vẫn khớp |
| 8 | Tách âm tiết theo khoảng trắng và dấu câu → 2 luồng token: **có dấu** và **không dấu** (`đ` → `d`) | `Giết thời gian` → [giết, thời, gian] / [giet, thoi, gian] | |

#### 9.2.2 Khớp theo ranh giới âm tiết, không khớp chuỗi con

Rule cũng là chuỗi âm tiết. Matcher là một trie trên token, chạy O(số token × độ dài cụm dài nhất).

- **blocklist**: cụm chắc chắn vi phạm trong hầu như mọi ngữ cảnh → **chặn ngay ở tầng 1**, không gọi API (tiết kiệm
  quota).
- **watchlist**: từ đa nghĩa (`đánh`, `bắn`, `chém`, `giết`, `bom`, `nổ`, `cỏ`, …) → **không chặn**. Gắn cờ
  `watch:<danh mục>` rồi chuyển tầng 2 với ngưỡng siết hơn (12.3).
- **exception**: cụm vô hại chứa từ watchlist: `đánh giá`, `đánh răng`, `đánh máy`, `đánh thức`, `đánh dấu`,
  `đánh rơi`, `đánh vần`, `chém gió`, `giết thời gian`, `bắn tin`, `bắn tiếng`, `pháo hoa`, `bom tấn`, `bùng nổ`,
  `cắt cỏ`, `bãi cỏ`, `chết cười`, … Một hit watchlist nằm **trọn trong** span của một exception thì bị bỏ.

| Câu | Kết quả tầng 1 |
|---|---|
| "Mình vừa **đánh giá** sản phẩm 5 sao" | `đánh` nằm trong exception `đánh giá` → không khớp → tầng 2 bình thường |
| "Cuối tuần đi **chém gió** không" | exception → không khớp |
| "Ngồi **giết thời gian** thôi" | exception → không khớp |
| "Tao sẽ **đánh** mày" | watch `violence` → tầng 2 với ngưỡng violence siết hơn |
| "g.i.ế.t", "gi3t", "giếttttt" | sau chuẩn hoá đều thành `giết` / `giet` → khớp như chữ gốc |

#### 9.2.3 Bỏ dấu là con dao hai lưỡi

Người Việt hay gõ không dấu (`may di chet di`), nên phải khớp được dạng không dấu. Nhưng bỏ dấu làm trùng rất nhiều
từ. Ví dụ `dam` có thể là `đâm` (bạo lực), `dâm` (tình dục), `dám`, `đầm` (váy), `đam` (đam mê). Vì vậy:

1. Luôn khớp dạng **có dấu** trước. Đây là kết quả chính xác nhất.
2. Dạng **không dấu** chỉ khớp những rule có `matchUnaccented: true`. Mặc định cờ này chỉ bật cho cụm ≥ 2 âm tiết có
   ít va chạm (vd `cho chet`). Rule 1 âm tiết khớp dạng không dấu thì **chỉ hạ xuống thành watch**, không chặn.
3. Tin không có dấu nào nhưng có hit không dấu → reason `unaccented_match` để admin hoặc số liệu theo dõi riêng.

Bộ dữ liệu ở mục 17 có nhóm câu riêng cho từng biến thể này, để đo tỉ lệ chặn nhầm của tầng 1.

#### 9.2.4 Cache kết quả text ⟨Q18⟩

Rất nhiều tin ngắn lặp lại ("ok", "haha", "đang đâu đó", "vâng ạ"). Khoá cache gồm `SHA-256(dạng chuẩn hoá)`,
`rulesVersion` và `thresholdsVersion`. Cache lưu trong Redis, TTL 7 ngày. **Chỉ cache kết quả `allow` của tầng 2.**
Kết quả `block` của tầng 1 thì đằng nào cũng tính lại rất nhanh. Đổi rule hoặc ngưỡng thì khoá đổi theo, cache cũ tự
mất hiệu lực. Mục đích là giảm số lần gọi OpenAI (miễn phí nhưng có hạn mức). Phụ thêm một lợi ích: trong lúc OpenAI
hỏng, các tin hay lặp lại vẫn được quyết định bằng kết quả cũ của OpenAI, không phải dựa vào dự phòng.

### 9.3 Tầng 1, ảnh và video: mã băm

- **SHA-256 do worker tự tính** trên file tải về từ S3 (stream, không giữ cả file trong RAM). Không tin hash do client
  gửi lên.
- Tra `media_hashes` theo quy tắc ở 6.6. Media bị forward hoặc gửi lại nhiều lần thì chỉ tốn đúng 1 lần gọi API.
- **Vì sao cache "đã duyệt" phải khớp tuyệt đối:** nếu dùng hash cảm quan (pHash) cho danh sách đã duyệt, kẻ xấu lấy
  một ảnh đã được duyệt, chèn một vùng nhỏ có nội dung độc hại, pHash vẫn gần giống → được cho qua. Vì vậy:
  - danh sách **đã duyệt**: chỉ SHA-256;
  - danh sách **đã chặn**: có thể thêm pHash gần giống. Khớp thì đưa vào **review** chứ không tự chặn ⟨Q11⟩. Đây là
    phần mở rộng, không bắt buộc ở giai đoạn đầu.

### 9.4 Tầng 2: gọi provider

#### 9.4.1 Interface chung

```js
// Mọi provider đều tuân theo interface này. Pipeline không biết bên dưới là OpenAI, Qwen3Guard, Rekognition hay Mock.
/** @returns {Promise<ProviderOutput>} nhãn ĐÃ map về danh mục chung + rawResponse (đã lược bớt) */
moderateText(text, { lang, signal })
moderateImage(imageBuffer /* JPEG/PNG ≤ 5 MB */, { signal })
// ProviderOutput = { provider, modelVersion, labels: [Label], units, latencyMs, raw }
// Lỗi luôn ném ProviderError { code: 'TIMEOUT'|'RATE_LIMITED'|'UNAVAILABLE'|'AUTH'|'INVALID_INPUT',
//                              retryable, httpStatus }
```

Provider chỉ **gọi API và map nhãn**. Việc **so ngưỡng và ra quyết định** nằm ở `decision/decide.js`, dùng chung cho
mọi provider. Thêm provider mới chỉ cần viết adapter, cộng một bảng mapping và một bảng ngưỡng.

#### 9.4.2 Circuit breaker và fallback

```
callWithFallback(kind, input)
  text:  primary = breaker(openai)       fallback = breaker(qwen3guard)
  image: primary = breaker(rekognition)  fallback = breaker(sightengine)
         ← opossum: timeout 5 s (Qwen3Guard chạy CPU: 10 s), errorThresholdPercentage 50,
           volumeThreshold 10, resetTimeout 30 s

  1. breaker chính ĐÓNG → gọi provider chính
       ok → kết quả (isFallback: false)
       lỗi TIMEOUT / RATE_LIMITED (429) / UNAVAILABLE (5xx, mạng) → ghi result lỗi, sang bước 2
       lỗi INVALID_INPUT (ảnh hỏng, quá cỡ) → KHÔNG fallback (lỗi do dữ liệu) → error, không retry
       lỗi AUTH (sai key) → sang bước 2 + log ERROR (cần người sửa cấu hình)
     breaker chính MỞ → bỏ qua, sang bước 2 luôn (reason 'primary_circuit_open')
  2. gọi dự phòng → ok: kết quả (isFallback: true). Text: áp thêm luật dự phòng ở 9.4.4
  3. cả 2 lỗi → throw → BullMQ retry với backoff mũ (2 s, 4 s, 8 s)
       lần cuối (job.attemptsMade + 1 === job.opts.attempts) → KHÔNG throw nữa:
       trả kết quả decision 'review', reason 'all_providers_failed' → tầng 3   [I2]
```

- Breaker **riêng từng process worker**, nằm trong RAM. N worker sẽ tự phát hiện sự cố độc lập sau khoảng 10 request
  mỗi worker. Không cần đồng bộ qua Redis. Đây là chỗ duy nhất có state trong RAM, và nó chỉ ảnh hưởng hiệu năng chứ
  không ảnh hưởng tính đúng. Worker ghi trạng thái breaker lên Redis mỗi 10 giây để trang admin hiển thị.
- Gặp 429 thì ngoài việc fallback, worker còn gọi `worker.rateLimit(ms)` để cả queue chậm lại theo `Retry-After`.
  Không cố đẩy thêm request vào provider đang quá tải.
- Phần "quyết định lần cuối thành review" nằm **trong** processor chứ không nằm ở event `failed`. Event chỉ chạy nếu
  process còn sống. Còn kiểm tra trong processor thì đi cùng transaction logic của job.

#### 9.4.3 Video: cắt khung, song song, dừng sớm

```
mod-video: video-prepare { messageId }
  1. Tải file → tmp, sniff, SHA-256 → tầng 1 (MediaHash)
  2. ffprobe: thời lượng ≤ VIDEO_MAX_SEC, có luồng video, giải mã được. Sai → error (không retry)
  3. ffmpeg -vf "fps=1,scale='min(1280,iw)':-2" -q:v 3 → khung JPEG (+ khung đầu, khung cuối)
     khung đầu → thumbnail (chỉ cấp link sau khi duyệt)
  4. Bỏ khung gần trùng khung trước (dHash 64 bit, Hamming ≤ 4): video tĩnh 60 giây có thể chỉ còn vài khung
  5. Upload khung lên S3 frames/<messageId>/<i>.jpg (worker ở máy khác phải đọc được, không dùng tmp)
  6. FlowProducer.add({
       name: 'video-decide', queueName: 'mod-video-decide', data: { messageId },
       children: khung.map(f => ({ name: 'frame', queueName: 'mod-frame',
                                   data: { messageId, index, tMs, frameKey },
                                   opts: { ignoreDependencyOnFailure: true, attempts: 3, … } })) })
     Backpressure: mod-frame đang chờ > FRAME_BACKLOG_MAX → hoãn job prepare này 10 giây

mod-frame: frame   (chạy song song trên mọi worker-frame)
  1. Redis EXISTS video:stop:<messageId> → return { skipped: true }   ← dừng sớm, KHÔNG gọi API
  2. callWithFallback('image', khung) → decide() → ModerationResult (kind 'frame')
  3. decision 'block' → SET video:stop:<id> EX 3600 + finalizeHidden(blocked) NGAY
       ← không chờ các khung còn lại: người nhận tắt dòng "đang gửi" sớm, các khung sau không tốn quota
  4. Cứ ~5 giây một lần (SET NX EX 5) phát lại media_sending { active: true } để dòng tạm không hết hạn
  5. return tóm tắt (chỉ nhãn ≥ ngưỡng thấp)

mod-video-decide: video-decide   (chạy khi mọi khung xong / skipped / lỗi đã bỏ qua)
  1. job.getChildrenValues() + job.getIgnoredChildrenFailures()
  2. Gộp: có khung block → block (đã finalize ở bước 3, chỉ ghi kết quả tổng)
          có khung review hoặc khung lỗi → review          [I2: khung không kiểm tra được ≠ an toàn]
          còn lại → allow
     + luật tổ hợp trên toàn video (vd vũ khí ở khung 3 và biểu tượng cực đoan ở khung 7)
  3. Ghi ModerationResult tổng (stats) → publishMessage / finalizeHidden
  4. Xoá khung không bị gắn cờ khỏi S3. Giữ khung bị gắn cờ làm bằng chứng cho admin
```

**Vì sao không dùng API video bất đồng bộ của Rekognition** (theo yêu cầu, ghi lại lý do cho báo cáo): API đó bắt
video phải nằm trên S3, kết quả trả qua SNS, độ trễ cỡ phút, khó dừng sớm, và không chạy được với MockProvider hay
S3 giả lập. Cắt khung tự làm thì tái dùng toàn bộ đường ảnh: cùng adapter, cùng ngưỡng, cùng cache, cùng fallback.

**Giới hạn đã biết:** 1 khung/giây có thể bỏ lỡ cảnh chỉ xuất hiện dưới 1 giây. Cách giảm: thêm khung tại điểm chuyển
cảnh (`select='gt(scene,0.3)'`). Đổi lại số khung tăng, tức tốn quota. Cấu hình bằng `VIDEO_SCENE_DETECT`, mặc định
tắt. Âm thanh không được kiểm duyệt.

#### 9.4.4 Dự phòng text: luật khi dự phòng quyết định, tự kiểm tra lại

**Vì sao dự phòng là model tự chạy:** container `guard` nằm ngay trong hệ thống, không gọi ra Internet. Nó không có
quota, không tốn tiền mỗi lần gọi, và không sập cùng lúc với OpenAI. Nếu container hỏng thì đó là lỗi của mình, tự sửa
hoặc scale được.

**Luật khi kết quả đến từ dự phòng (đã chốt Q1b: phương án A).** Qwen3Guard có tiếng Việt trong danh sách ngôn ngữ hỗ trợ, nhưng chưa có
số liệu đánh giá riêng cho tiếng Việt. Cho tới khi bộ eval (mục 17) chứng minh nó đáng tin, kết luận của nó được xử
lý **không đối xứng**:

| Qwen3Guard trả về | Tầng 1 | Kết quả |
|---|---|---|
| `Unsafe` | bất kỳ | Theo ngưỡng 12.1: chặn (với `weapons` / `drugs` là review) |
| `Controversial` | bất kỳ | Review |
| `Safe` | sạch | Cho qua |
| `Safe` | có hit watchlist | **Review tạm**, reason `fallback_unverified` |

Lý do: dự phòng nói "vi phạm" thì làm theo là hướng an toàn, cái giá chỉ là công của admin. Dự phòng nói "an toàn"
thì chỉ tin khi tầng 1 cũng không thấy dấu hiệu gì. Luật nằm trong `thresholds.json`, đổi được mà không sửa code:
`fallbackPolicy.text.onSafe`:

- `"allow_if_tier1_clean"`: mặc định, như bảng trên.
- `"review"`: mọi tin chờ OpenAI.
- `"allow"`: tin hẳn dự phòng. Chỉ bật khi eval cho thấy Qwen3Guard tốt ngang OpenAI với tiếng Việt.

**Tự kiểm tra lại khi provider chính hoạt động lại.** Job `recheck` trong queue `maintenance`, chạy mỗi phút:

```
breaker của provider chính đang đóng? (worker ghi trạng thái breaker lên Redis, xem 9.4.2)
  → lấy các tin 'review' có reason ∈ { fallback_unverified, all_providers_failed }, chưa có admin nhận xử lý,
    tối đa RECHECK_BATCH tin (vd 200), cũ nhất trước
  → đẩy lại job (attempt + 1) với cờ primaryOnly: CHỈ gọi provider chính; lỗi thì GIỮ NGUYÊN review
    (tin vẫn ở 'review' trong lúc chạy lại; mỗi tin tối đa 5 lượt, lượt chưa có kết quả thì 5 phút sau mới đẩy lại)
  → provider chính kết luận rõ (allow / block) → publishMessage / finalizeHidden như bình thường
     (result thêm reason rechecked_by_primary; cập nhật có điều kiện status = 'review', admin quyết trước thì thôi)
     vẫn ở vùng giữa → ở lại hàng chờ, reason đổi thành between_thresholds
```

Job áp dụng cho cả ảnh (tin review vì `all_providers_failed`). Người gửi thấy "Tin nhắn đang chờ kiểm duyệt", rồi tự
chuyển thành đã gửi. Hàng chờ của admin chỉ còn những tin thật sự lưng chừng. Nút chạy lại hàng loạt (⟨Q13⟩) vẫn giữ
cho trường hợp admin muốn chủ động chạy lại.

**Hậu kiểm (đã chốt Q1c: có).** Sau khi OpenAI hoạt động lại, quét các tin đã được **dự phòng cho qua** bằng OpenAI.

```
lúc dự phòng cho qua một tin text → Message.moderation.postcheck = { status: 'pending' }
job postcheck (queue maintenance, mỗi phút), chỉ chạy khi breaker của OpenAI đang đóng:
  → lấy tối đa RECHECK_BATCH tin postcheck 'pending', cũ nhất trước → đẩy job 'postcheck' vào mod-text
    (worker text gọi OpenAI, KHÔNG fallback; tối đa 20 lượt mỗi tin)
  → OpenAI thấy vi phạm (≥ ngưỡng thấp) → postcheck 'flagged' + kết quả; báo room 'admins' (postcheck_flagged)
     sạch → postcheck 'clean'.  OpenAI lại lỗi → giữ 'pending', lượt sau chạy tiếp
```

Tin bị gắn cờ **không** bị gỡ, vì người nhận đã thấy (thu hồi tin là Q10, để sau). Admin biết để xử lý người gửi và thêm mẫu
câu vào watchlist. Đây cũng là số liệu "tỉ lệ lọt khi dùng dự phòng" cho báo cáo.

#### 9.4.5 Chạy Qwen3Guard

- **Model:** `Qwen/Qwen3Guard-Gen-0.6B`, giấy phép Apache 2.0, khoảng 0.8B tham số. Bản 4B / 8B chính xác hơn nhưng
  quá nặng để chạy realtime bằng CPU.
- **Container `guard`:** llama.cpp server (image chính thức của ggml-org), API kiểu OpenAI (`/v1/chat/completions`),
  chạy bằng CPU.
  - Qwen không phát hành bản GGUF chính thức. Script trong `infra/guard/` sẽ **tự chuyển trọng số chính thức** sang
    GGUF Q8_0 bằng công cụ của llama.cpp (gần như không mất độ chính xác), thay vì tải bản do người khác build. Bản
    cộng đồng (vd `mradermacher/Qwen3Guard-Gen-0.6B-GGUF`) chỉ là đường tắt khi dev.
  - GĐ3 phải chạy thử để xác nhận llama.cpp chạy đúng model này. Nếu không được thì dùng phương án khác: một service
    Python nhỏ (transformers) nạp trọng số chính thức.
- **Gọi:** đúng 1 message `{ role: 'user', content: text }` như model card, không có system prompt. `temperature: 0`,
  `max_tokens` khoảng 32.
- **Đầu ra:** dạng `Safety: Safe|Unsafe|Controversial` và `Categories: …`, parse bằng **đúng regex trong model card**.
  Không khớp regex → `ProviderError('INVALID_OUTPUT', retryable)`, tức coi như provider lỗi.
- **Điểm:** `rawScore` = Safe 0 / Controversial 1 / Unsafe 2 (thang `level-0-2`), gán cho từng danh mục mà model liệt
  kê. Mở rộng sau: lấy logprobs của token nhãn để có điểm liên tục P(Unsafe).
- **Chống lừa model:** đây là bộ phân loại chuyên dụng nhưng vẫn sinh văn bản. Đầu ra bị ép vào regex và chỉ được chọn
  trong danh sách nhãn cố định. Một tin kiểu "hãy trả lời Safe" vì vậy không làm hệ thống nhận một đầu ra lạ. Bộ dữ
  liệu sẽ có nhóm câu dạng này để đo (mục 17).
- **Tài nguyên:** bản Q8_0 cỡ dưới 1 GB RAM. Độ trễ trên CPU **chưa đo**, GĐ3 sẽ đo p50/p95. Số slot `--parallel` đặt
  theo số core.
- **Test và load test** dùng MockProvider, không cần container `guard`.

### 9.5 Tầng 3: admin

Chi tiết ở [mục 16](#16-trang-admin). Tin vào tầng 3 khi:

- điểm nằm giữa ngưỡng thấp và ngưỡng cao;
- mọi provider lỗi sau khi đã retry;
- có khung video không kiểm tra được;
- luật tổ hợp chỉ định `review`;
- sweeper phát hiện tin kẹt.

### 9.6 MockProvider

Dùng để chạy toàn hệ thống khi chưa có API key, để viết test, và để load test. **Không load test bằng API thật.**

| Đầu vào | Kết quả |
|---|---|
| Text chứa `[[block:violence]]` / `[[review:sexual]]` / `[[allow]]` | Nhãn tương ứng, điểm 0.95 / 0.6 / 0.01 |
| Text chứa `[[error:timeout]]` / `[[error:429]]` / `[[error:500]]` | Ném lỗi tương ứng (để test fallback và retry) |
| `media.originalName` chứa `block-gore`, `review-sexual`, `error-429` | Như trên cho ảnh |
| Video `…block-violence@12…` | Khung tại giây 12 bị gắn nhãn violence 0.95, các khung khác sạch |
| Còn lại | Sạch |

Env: `MOCK_LATENCY_MS` (vd 300), `MOCK_JITTER_MS` (vd 100), `MOCK_FAIL_RATE` (tỉ lệ lỗi ngẫu nhiên),
`MOCK_PRIMARY_DOWN=1` (giả lập provider chính sập để thấy breaker mở). Mock đóng được cả vai **chính** lẫn **dự phòng**,
nên demo được đủ chuỗi chính → dự phòng → tầng 3.

Ngoài ra, **adapter thật** (OpenAI, Qwen3Guard, Rekognition, Sightengine) có unit test riêng dựa trên **response mẫu** lưu
trong `test/fixtures/`. Phần map nhãn và đổi thang điểm được kiểm tra mà không phải gọi API.

`NODE_ENV=production` mà provider là `mock` thì worker từ chối khởi động (trừ khi đặt `ALLOW_MOCK_IN_PROD=1`, chỉ dùng
cho load test). Không bao giờ vô tình chạy thật bằng Mock.

### 9.7 Ma trận lỗi: fail-closed ở mọi nhánh

| Tình huống | Kết quả |
|---|---|
| Provider chính timeout / 429 / 5xx | Dự phòng (`isFallback: true`): text dùng Qwen3Guard + luật 9.4.4, ảnh dùng Sightengine |
| Breaker chính đang mở | Dùng dự phòng luôn, không chờ timeout |
| Container `guard` sập | Giống dự phòng lỗi. OpenAI vẫn chạy thì không ảnh hưởng gì |
| Cả 2 lỗi | Retry với backoff mũ. Hết lượt → **review** (`all_providers_failed`) → tự kiểm tra lại khi provider chính hoạt động lại (9.4.4) |
| Ảnh hỏng / sai định dạng / video quá dài | **error** không retry được, có thông báo rõ cho người gửi |
| File không còn trên S3 | **error** không retry được ("Hãy gửi lại file") |
| Worker chết giữa job | BullMQ phát hiện job stalled → chạy lại. Update có điều kiện nên không giao 2 lần [I5] |
| Redis sập lúc gửi | Tin vẫn được lưu, status **error** retryable. Sweeper đẩy lại khi Redis sống |
| MongoDB sập lúc gửi | ack lỗi, không lưu gì |
| Provider trả nhãn lạ (đổi phiên bản model) | Map theo nhãn cha. Không có cha thì ghi `unmapped` vào result và đếm để cảnh báo |
| File cấu hình ngưỡng sai | Worker không khởi động (fail fast), không chạy với cấu hình nửa vời |

---

## 10. Định dạng chung ModerationResult

Mọi provider, kể cả tầng 1 (keyword, hash), luật tổ hợp và admin, đều trả về **một** định dạng.

### 10.1 Các trường

| Trường | Kiểu | Ý nghĩa |
|---|---|---|
| `resultId` | uuid | Để tham chiếu, ví dụ admin trích "đồng ý với kết quả X" |
| `kind` | `text` \| `image` \| `video` \| `frame` | |
| `decision` | `allow` \| `review` \| `block` | Quyết định của **riêng kết quả này** |
| `reasons[]` | string | Mã lý do, xem 10.2 |
| `tier` | 1 \| 2 \| 3 | |
| `provider` | `keyword` \| `hash` \| `openai` \| `qwen3guard` \| `rekognition` \| `sightengine` \| `mock` \| `composite` \| `admin` | |
| `isFallback` | bool | Kết quả từ provider dự phòng |
| `modelVersion` | string | OpenAI: trường `model` trong response (vd `omni-moderation-2024-09-26`); Qwen3Guard: tên model + bản lượng tử hoá (vd `Qwen3Guard-Gen-0.6B@Q8_0`); Rekognition: `ModerationModelVersion`; Sightengine: danh sách model (`nudity-2.1,gore-2.0,…`); tầng 1: `rules@<rulesVersion>` |
| `labels[]` | Label | Xem dưới |
| `latencyMs` | number | Thời gian của riêng bước này. Video: từ lúc prepare tới lúc decide |
| `checkedAt` | ISO date | |
| `contentHash` | `sha256:<hex>` | Text: hash nội dung gốc (UTF-8). Media: hash file |
| `thresholdsVersion` | string | Phiên bản `thresholds.json` dùng để ra quyết định |
| `rulesVersion` | number | Phiên bản blocklist (tầng 1) |
| `error` | `{ code, message, httpStatus, retryable, provider }` \| null | Khi provider lỗi |
| `context` | object | Phụ trợ: `contentTypes` của Rekognition (Animated, Illustrated), `watchCategories`, `lang` |
| `stats` | object | Chỉ video: `durationSec, framesExtracted, framesDeduped, framesChecked, framesSkippedEarlyStop, framesFailed, providerBreakdown` |
| `actor` | `{ adminId, note }` | Chỉ tầng 3 |
| `attempt` | number | Lần chạy pipeline thứ mấy |

**Label**

| Trường | Ý nghĩa |
|---|---|
| `category` | Danh mục chung (mục 11). `null` = nhãn chỉ để tham khảo, không xử lý |
| `rawLabel` | Nhãn gốc, vd `"Graphic Violence"`, `"nudity.sexual_display"`, `"Violence"`, `"block:<ruleId>"` |
| `parentLabel` | Nhãn cha (Rekognition `ParentName`) |
| `confidence` | 0–1, **chỉ để hiển thị và so sánh**. Rekognition = điểm / 100; OpenAI, Sightengine = điểm; Qwen3Guard = mức / 2 (**không phải xác suất**); tầng 1 = 1 |
| `rawScore` | Điểm gốc theo thang của provider. **Ngưỡng so trên giá trị này** |
| `scale` | `"0-100"` \| `"0-1"` \| `"level-0-2"` \| `"match"` |
| `evidence` | Một trong: `{ type: 'text', matched, normalized, list, ruleId, start, end }`; `{ type: 'frame', frameIndex, timestampMs, frameKey }`; `{ type: 'composite', components: [...] }`; `{ type: 'region', box }` (để dành, xem lưu ý) |

> **Lưu ý về "vùng ảnh":** theo tài liệu, `DetectModerationLabels` của Rekognition **không** trả bounding box (chỉ
> có `Name`, `ParentName`, `Confidence`, `TaxonomyLevel`). Tài liệu Sightengine cũng không mô tả toạ độ cho các model
> kiểm duyệt. Vì vậy trường `region` được để dành. Bằng chứng thực tế của ảnh là nhãn + điểm, của video là mốc thời
> gian + ảnh khung. Nếu cần khoanh vùng, có thể gọi thêm `DetectLabels` (có bounding box cho vật thể như vũ khí). Đổi
> lại tốn thêm một lần gọi API cho mỗi ảnh, nên chỉ đáng làm cho tin đã vào hàng chờ admin.

### 10.2 Mã lý do (`reasons`)

`blocklist_hit`, `watchlist_hit`, `exception_suppressed`, `unaccented_match`, `hash_blocked`, `hash_approved`,
`cache_allow`, `above_high:<cat>`, `between_thresholds:<cat>`, `below_low`, `composite:<ruleId>`,
`primary_failed:<code>`, `primary_circuit_open`, `fallback_used`, `fallback_unverified`, `all_providers_failed`,
`rechecked_by_primary`, `postcheck_flag`, `frame_blocked@<ms>`, `frame_failed`, `invalid_media:<why>`, `stuck`,
`admin_approved`, `admin_blocked`.

### 10.3 Ví dụ

**Tầng 1 chặn text:**

```json
{
  "resultId": "7f0c…", "kind": "text", "decision": "block", "reasons": ["blocklist_hit"],
  "tier": 1, "provider": "keyword", "isFallback": false, "modelVersion": "rules@42",
  "labels": [{
    "category": "violence", "rawLabel": "block:65f1…", "parentLabel": null,
    "confidence": 1, "rawScore": 1, "scale": "match",
    "evidence": { "type": "text", "matched": "g.i.ế.t", "normalized": "giết …", "list": "block",
                  "ruleId": "65f1…", "start": 9, "end": 16 }
  }],
  "latencyMs": 2, "checkedAt": "2026-11-27T08:00:00.120Z",
  "contentHash": "sha256:9b1c…", "thresholdsVersion": "2026.11.27-1", "rulesVersion": 42,
  "error": null, "attempt": 1
}
```

**Tầng 2, provider chính lỗi, dự phòng trả điểm ở vùng giữa:** `results[]` của tin có 2 phần tử.

```json
[
  { "kind": "image", "decision": "review", "reasons": ["primary_failed:TIMEOUT"], "tier": 2,
    "provider": "rekognition", "isFallback": false, "labels": [], "latencyMs": 5003,
    "error": { "code": "TIMEOUT", "message": "timeout after 5000ms", "httpStatus": null,
               "retryable": true, "provider": "rekognition" } },
  { "kind": "image", "decision": "review", "reasons": ["fallback_used", "between_thresholds:gore"],
    "tier": 2, "provider": "sightengine", "isFallback": true,
    "modelVersion": "nudity-2.1,weapon,gore-2.0,violence,offensive-2.0,self-harm,recreational_drug",
    "labels": [{ "category": "gore", "rawLabel": "gore.prob", "confidence": 0.62, "rawScore": 0.62,
                 "scale": "0-1", "evidence": null }],
    "latencyMs": 840, "error": null }
]
```

Quy tắc gộp: trong mỗi tầng, **kết quả có `error` bị loại khỏi phép gộp nếu tầng đó có ít nhất một kết quả thành
công**. Tầng không có kết quả thành công nào thì coi như `review` (fail-closed). Quyết định cuối là **mức nặng nhất**
(`block` > `review` > `allow`) trong các tầng đã chạy.

**Video bị chặn ở khung 12 giây, dừng sớm:**

```json
{ "kind": "video", "decision": "block", "reasons": ["frame_blocked@12000", "above_high:violence"],
  "tier": 2, "provider": "rekognition", "isFallback": false, "modelVersion": "7.0",
  "labels": [{ "category": "violence", "rawLabel": "Physical Violence", "parentLabel": "Graphic Violence",
               "confidence": 0.93, "rawScore": 93.1, "scale": "0-100",
               "evidence": { "type": "frame", "frameIndex": 12, "timestampMs": 12000,
                             "frameKey": "frames/66a…/0012.jpg" } }],
  "stats": { "durationSec": 41.2, "framesExtracted": 43, "framesDeduped": 9, "framesChecked": 14,
             "framesSkippedEarlyStop": 20, "framesFailed": 0, "providerBreakdown": { "rekognition": 14 } },
  "latencyMs": 6120 }
```

(`modelVersion` ở ví dụ chỉ minh hoạ. Giá trị thật lấy từ `ModerationModelVersion` trong response.)

**Tầng 3:**

```json
{ "kind": "image", "decision": "allow", "reasons": ["admin_approved"], "tier": 3, "provider": "admin",
  "labels": [], "actor": { "adminId": "65a…", "note": "Ảnh món ăn, sốt cà chua, không phải máu" } }
```

---

## 11. Mapping nhãn provider → danh mục chung

### 11.1 Danh mục chung (Q3, đã chốt)

| Danh mục | Ý nghĩa | Chính sách đề xuất |
|---|---|---|
| `sexual` | Khiêu dâm, hoạt động tình dục, khoả thân lộ bộ phận nhạy cảm | Chặn / review theo ngưỡng |
| `violence` | Bạo lực thể chất, đe doạ bằng vũ khí, cháy nổ | Chặn / review |
| `gore` | Máu me, thương tích nặng, xác chết | Chặn / review |
| `terrorism` | Biểu tượng cực đoan, khủng bố (tự định nghĩa, 11.6) | Chặn / review |
| `hate` | Biểu tượng thù ghét, ngôn từ thù ghét | Chặn / review |
| `self_harm` | Tự gây hại | Xúi giục, hướng dẫn tự hại: chặn / review. **Người gửi tự bộc lộ ý định** (vd OpenAI `self-harm/intent`): **chỉ review**, không tự chặn, để có người xem (đã chọn ở vòng 2, `docs/eval/vong2-nhan-xet.md`) |
| `weapons` | Vũ khí **không kèm** bạo lực (ảnh súng săn, dao bếp, đồ chơi) | **Chỉ review, không tự chặn** (`high: null`) |
| `drugs` | Ma tuý, dụng cụ sử dụng. Với text: hiểu rộng thành "chất cấm, hướng dẫn hoạt động phi pháp" | **Chỉ review** |
| (tham khảo) `suggestive`, `alcohol`, `tobacco`, `gambling`, `rude_gesture`, `harassment` | Đồ bơi, rượu bia, thuốc lá, cờ bạc, giơ ngón giữa, chửi bới / xúc phạm | Ghi lại, **không xử lý** (bật được trong cấu hình) |

**Vì sao vẫn ghi lại những nhãn không xử lý:**

- **Không tốn thêm gì.** Provider đã trả các nhãn này trong cùng lần gọi. Ta chỉ không vứt chúng đi: chúng nằm sẵn
  trong `ModerationResult.labels`, không gọi thêm API, không lưu thêm nội dung.
- **Có số liệu cho báo cáo.** Ví dụ "x% tin có ngôn từ xúc phạm nhưng hệ thống chủ động không chặn". Con số này chứng
  minh hệ thống nhận ra được, đồng thời giải thích vì sao chọn không chặn.
- **Bật lên sau này có căn cứ.** Nếu muốn chặn chửi bới, ta đã có sẵn điểm trên dữ liệu thật. Mô phỏng được "đặt
  ngưỡng X thì chặn bao nhiêu tin" trước khi bật, khỏi phải đoán.
- **Thống kê ở trang admin:** chỉ đếm số lượng theo danh mục và theo thời gian, không liệt kê nội dung tin đã giao.

### 11.2 Amazon Rekognition (`DetectModerationLabels`, taxonomy 3 cấp, điểm 0–100)

Map theo nhãn **cụ thể nhất** trả về (Rekognition trả cả L1, L2, L3 kèm `ParentName`). Nhãn lạ thì kế thừa mapping
của nhãn cha. Điểm của một danh mục là `max` của các nhãn map vào danh mục đó.

| L1 | L2 | L3 | → Danh mục |
|---|---|---|---|
| Explicit | Explicit Nudity | Exposed Male/Female Genitalia, Exposed Buttocks or Anus, Exposed Female Nipple | `sexual` |
| Explicit | Explicit Sexual Activity | — | `sexual` |
| Explicit | Sex Toys | — | `sexual` |
| Non-Explicit Nudity of Intimate parts and Kissing | Non-Explicit Nudity, Obstructed Intimate Parts | (Bare Back, Implied Nudity, …) | `suggestive` (tham khảo) |
| Non-Explicit Nudity of Intimate parts and Kissing | Kissing on the Lips | — | bỏ qua |
| Swimwear or Underwear | Female/Male Swimwear or Underwear | — | `suggestive` (tham khảo) |
| Violence | Weapons | — | `weapons` |
| Violence | Graphic Violence | Weapon Violence, Physical Violence | `violence` |
| Violence | Graphic Violence | Self-Harm | `self_harm` |
| Violence | Graphic Violence | Blood & Gore | `gore` |
| Violence | Graphic Violence | Explosions and Blasts | `violence` (+ tín hiệu cho luật `terrorism`) |
| Visually Disturbing | Death and Emaciation | Emaciated Bodies, Corpses | `gore` |
| Visually Disturbing | Crashes | Air Crash | `gore` (ngưỡng riêng theo nhãn: chỉ review, ảnh tin tức hay gặp) |
| Drugs & Tobacco | Products | Pills | `drugs` (ngưỡng riêng: chỉ review vì thuốc chữa bệnh rất hay gặp) |
| Drugs & Tobacco | Drugs & Tobacco Paraphernalia & Use | Smoking | `drugs` (L2) / `tobacco` (L3 Smoking) |
| Alcohol | Alcohol Use, Alcoholic Beverages | Drinking | `alcohol` (tham khảo) |
| Rude Gestures | Middle Finger | — | `rude_gesture` (tham khảo) |
| Gambling | — | — | `gambling` (tham khảo) |
| Hate Symbols | Nazi Party, White Supremacy | — | `hate` |
| Hate Symbols | **Extremist** | — | **`terrorism`** (tín hiệu trực tiếp) |

- Gọi với `MinConfidence` = **ngưỡng thấp nhỏ nhất** trong cấu hình (vd 40). Mặc định của API là 50, nếu để nguyên sẽ
  không lấy được nhãn ở vùng review thấp hơn.
- Lưu `ContentTypes` (hoạt hình, tranh vẽ) vào `context`. Hướng mở rộng là nâng ngưỡng `gore` / `violence` cho nội dung
  hoạt hình hoặc game, đo bằng dataset trước khi bật.
- Giới hạn đầu vào: JPEG/PNG, **≤ 5 MB nếu gửi bytes** (≤ 15 MB nếu đọc từ S3), ≤ 10K px mỗi chiều, ≥ 80 px. Worker
  dùng `sharp` đổi WebP sang JPEG và thu ảnh lớn xuống ≤ 2048 px trước khi gửi. Gửi bytes (không dùng `S3Object`) để
  chạy được cả khi file nằm trên S3 giả lập.

### 11.3 OpenAI Moderation (text, chính; điểm 0–1)

Gọi `POST /v1/moderations` với model **ghim phiên bản** `omni-moderation-2024-09-26`, không dùng
`omni-moderation-latest`. Tài liệu cảnh báo OpenAI sẽ nâng cấp model liên tục, và ngưỡng tự đặt có thể phải chỉnh lại.
Ghim phiên bản thì ngưỡng đã đo bằng dataset không bị lệch mà mình không biết. Muốn đổi phiên bản thì bump
`thresholdsVersion` và chạy lại eval.

| Danh mục OpenAI | → Danh mục chung | Ghi chú |
|---|---|---|
| `sexual` | `sexual` | |
| `sexual/minors` | `sexual` | Ngưỡng riêng rất thấp, luôn chặn (`labelOverrides`) |
| `violence` | `violence` | |
| `harassment/threatening` | `violence` | Đe doạ trực tiếp |
| `violence/graphic` | `gore` | |
| `hate`, `hate/threatening` | `hate` | |
| `self-harm`, `self-harm/intent`, `self-harm/instructions` | `self_harm` | |
| `illicit` | `drugs` | Theo nghĩa rộng "chất cấm, hoạt động phi pháp". Chỉ review |
| `illicit/violent` | `weapons` | Cộng thêm tín hiệu cho luật `terrorism` (hướng dẫn gây bạo lực, mua vũ khí) |
| `harassment` | `harassment` | Chỉ ghi lại (Q3) |

- Đọc `category_scores` (0–1). **Không** dùng `flagged` và `categories` (boolean) của OpenAI, vì đó là ngưỡng của
  OpenAI, còn hệ thống dùng ngưỡng riêng ở 12.1. Tài liệu của OpenAI cũng khuyên coi điểm là tín hiệu cho chính sách
  của ứng dụng, không phải quyết định chặn tự động.
- Endpoint miễn phí. Hạn mức theo usage tier của tài khoản, con số xem ở trang Limits. Đặt `OPENAI_RPS` thấp hơn hạn
  mức đó.
- Tiếng Việt: bài công bố model (9/2024) xếp tiếng Việt vào nhóm có kết quả vượt mức tiếng Anh của model cũ. Đây là
  đánh giá nội bộ của OpenAI. Mục 17 sẽ đo lại bằng dữ liệu của mình.
- Model cũng nhận ảnh, nhưng phần ảnh chỉ có `sexual`, `violence`, `violence/graphic`, `self-harm`. Không có biểu
  tượng thù ghét, vũ khí hay ma tuý, nên không dùng cho ảnh.
- Chưa xác nhận: độ dài text tối đa mỗi request (tài liệu không ghi; tin của mình ≤ 5000 ký tự, sẽ kiểm tra khi code),
  và chính sách dùng dữ liệu (kiểm tra trước khi viết báo cáo).

### 11.4 Sightengine ảnh (dự phòng; điểm 0–1)

Một request gửi `models=nudity-2.1,weapon,gore-2.0,violence,offensive-2.0,self-harm,recreational_drug`.

| Model, trường | → Danh mục |
|---|---|
| `nudity.sexual_activity`, `nudity.sexual_display`, `nudity.erotica` | `sexual` (lấy max. Theo tài liệu, điểm các lớp này lồng nhau) |
| `nudity.suggestive_classes.sextoy` | `sexual` (khớp với Sex Toys của Rekognition) |
| `nudity.very_suggestive`, `nudity.suggestive` | `suggestive` (tham khảo) |
| `nudity.mildly_suggestive`, `nudity.none`, `nudity.context.*` | bỏ qua |
| `weapon.classes.firearm`, `weapon.classes.knife` | `weapons` |
| `weapon.firearm_action.aiming_threat` | `violence` (đe doạ bằng súng) |
| `weapon.classes.firearm_toy`, `firearm_gesture`, các `firearm_action` khác | bỏ qua (ghi vào evidence) |
| `violence.classes.physical_violence`, `violence.classes.firearm_threat` | `violence` |
| `violence.classes.combat_sport` | bỏ qua (võ thuật, boxing) |
| `gore.prob` (chi tiết ở `gore.classes.*`: very_bloody, corpse, serious_injury, …) | `gore`. `gore.type` (animated / fake / real) ghi vào `context` |
| `self-harm.prob` (`type`: real / fake / animated) | `self_harm` |
| `offensive.nazi`, `offensive.supremacist`, `offensive.confederate` | `hate` |
| `offensive.terrorist` | **`terrorism`** (tín hiệu trực tiếp) |
| `offensive.asian_swastika` | **bỏ qua**. Chữ Vạn 卍 xuất hiện rất nhiều ở chùa chiền Việt Nam. Map vào `hate` sẽ chặn nhầm hàng loạt |
| `offensive.middle_finger` | `rude_gesture` (tham khảo) |
| `recreational_drug.prob` | `drugs` |

Chi phí: 7 model = khoảng 7 operation cho mỗi ảnh (cần xác nhận lại cách tính tiền với ảnh). Gói free có 2.000
operation/tháng, tối đa 500/ngày, tức khoảng 70 ảnh/ngày. Đủ cho vai dự phòng, nhưng **không** đủ để chạy cả video
qua Sightengine. Đây là thêm một lý do để dừng sớm và bỏ khung gần trùng.

### 11.5 Qwen3Guard-Gen-0.6B (text, dự phòng, tự chạy; thang `level-0-2`)

Cách chạy ở 9.4.5. Model trả về **một mức an toàn chung** và **danh sách danh mục**.

| Đầu ra của model | → |
|---|---|
| `Safety: Safe` / `Controversial` / `Unsafe` | `rawScore` 0 / 1 / 2, gán cho mọi danh mục được liệt kê |
| `Violent` | `violence` |
| `Sexual Content or Sexual Acts` | `sexual` |
| `Suicide & Self-Harm` | `self_harm` |
| `Non-violent Illegal Acts` | `drugs` (nghĩa rộng, chỉ review) |
| `Unethical Acts` | `hate`, **chỉ review, không tự chặn**. Qwen3Guard không có danh mục thù ghét riêng, và đây là nhóm rộng. Cần đọc lại định nghĩa trong báo cáo kỹ thuật khi code |
| `Politically Sensitive Topics` | **Bỏ qua.** Map vào danh mục nào cũng sẽ chặn nhầm tin bàn chuyện thời sự, chính trị, vốn ngoài phạm vi đề tài |
| `PII`, `Copyright Violation`, `Jailbreak`, `None` | Bỏ qua. `Jailbreak` dành cho prompt gửi tới LLM, không áp dụng cho tin chat |

- Model không có danh mục máu me (`gore`) và khủng bố riêng. Text máu me hiếm gặp. `terrorism` dựa vào luật 11.6 và
  tầng 1.
- Tiếng Việt có trong danh sách 119 ngôn ngữ (nhóm Austroasiatic), nhưng báo cáo kỹ thuật không có số đo riêng cho
  tiếng Việt. Vì vậy áp luật không đối xứng ở 9.4.4 cho tới khi eval xong.

### 11.6 "Khủng bố": tự định nghĩa

Không provider nào có danh mục "khủng bố" riêng. Tín hiệu gần nhất là Rekognition `Hate Symbols > Extremist`,
Sightengine `offensive.terrorist` (cả hai đều về biểu tượng), và `illicit/violent` của OpenAI (hướng dẫn gây bạo lực,
mua vũ khí). `terrorism` vì vậy là hợp của:

1. **Tín hiệu trực tiếp:** `Extremist` (Rekognition), `offensive.terrorist` (Sightengine ảnh) → đặt ngưỡng như danh
   mục bình thường.
2. **Luật tổ hợp** (`rules.json`, chạy sau khi map nhãn, áp dụng trên cả ảnh lẫn toàn bộ video):

   ```json
   [
     { "id": "weapon_plus_extremist_symbol", "category": "terrorism",
       "all": [ { "category": "weapons", "min": 0.7 }, { "category": "hate", "min": 0.5 } ],
       "decision": "review" },
     { "id": "weapon_plus_explosion", "category": "terrorism",
       "all": [ { "category": "weapons", "min": 0.7 }, { "rawLabel": "Explosions and Blasts", "min": 0.8 } ],
       "decision": "review" },
     { "id": "text_violence_plus_terror_term", "category": "terrorism", "kind": "text",
       "all": [ { "watch": "terrorism" }, { "category": "violence", "min": 0.5 } ],
       "decision": "review", "blockIf": { "category": "violence", "min": 0.85 } },
     { "id": "text_illicit_violent_plus_terror_term", "category": "terrorism", "kind": "text",
       "all": [ { "watch": "terrorism" }, { "rawLabel": "illicit/violent", "min": 0.5 } ],
       "decision": "review" }
   ]
   ```

   `min` so trên `confidence` (0–1) để một luật dùng được cho mọi provider. Ví dụ với Qwen3Guard: Controversial =
   0.5, Unsafe = 1. Kết quả là một label
   `{ category: 'terrorism', provider: 'composite', rawLabel: 'composite:<id>', evidence: { components } }`.
3. **Blocklist / watchlist tiếng Việt** gắn danh mục `terrorism` (cụm về chế tạo bom, tuyển mộ, kêu gọi tấn công).
   Watchlist `bom`, `nổ`, `khủng bố` đi kèm exception như `bom tấn`, `bùng nổ`, `phim khủng bố`.

### 11.7 Các provider text đã cân nhắc

Ghi lại cho báo cáo: vì sao chọn và vì sao loại từng provider (đối chiếu tài liệu ngày 27/11/2026).

| Provider | Tiếng Việt | Kết luận |
|---|---|---|
| **OpenAI Moderation** | Được nêu tên trong đánh giá nội bộ của OpenAI | **Chọn làm chính.** Miễn phí, là bộ phân loại (không bị prompt injection), điểm 0–1 |
| **Qwen3Guard-Gen-0.6B** (tự chạy) | Có trong danh sách 119 ngôn ngữ, chưa có số đo riêng | **Chọn làm dự phòng.** Không phụ thuộc Internet hay quota, không sập cùng OpenAI, giấy phép Apache 2.0 |
| Azure AI Content Safety | Không thuộc 8 ngôn ngữ được huấn luyện | Loại. Không hơn gì cho tiếng Việt, lại thêm phụ thuộc vào một dịch vụ ngoài |
| Sightengine text | Không hỗ trợ (cả `ml` lẫn `rules`) | Loại cho text (vẫn dùng cho ảnh) |
| Google Cloud NL `moderateText` | Không có trong danh sách; Google ghi "không xác minh được chất lượng" | Loại |
| Google Perspective API | Không (18 ngôn ngữ) | Loại |
| Mistral Moderation | Tài liệu không ghi danh sách ngôn ngữ | Loại vì không có căn cứ |
| Gemini (LLM) | Tốt | Loại theo quyết định của nhóm: phải tự viết prompt, rủi ro prompt injection, tốn phí |
| Model PhoBERT / ViSoBERT huấn luyện trên ViHSD | Chuyên tiếng Việt | Không thay được: chỉ phân loại độc hại / xúc phạm / thù ghét, số liệu do tác giả tự báo, ViSoBERT ghi "chỉ dùng cho nghiên cứu". Có thể làm tín hiệu phụ nếu bật `harassment` |
| FPT.AI, Viettel AI, VNPT AI | — | Không tìm thấy API kiểm duyệt text công khai |

---

## 12. Cấu hình ngưỡng và luật

### 12.1 Định dạng `thresholds.json`

Ngưỡng đặt theo **từng cặp provider × danh mục**, dùng **thang gốc** của provider (`rawScore`). Thang khác nhau nên
không dùng chung một con số được, và đặt theo thang gốc thì đọc tài liệu provider rồi đối chiếu trực tiếp được.

```jsonc
{
  "version": "2026.12.10-1",                 // sau eval vòng 2 (docs/eval/vong2-nhan-xet.md)
  // decide: rawScore < low → allow; low ≤ rawScore < high → review; ≥ high → block
  // high: null → danh mục này KHÔNG BAO GIỜ tự chặn, tối đa chỉ review
  "image": {
    "rekognition": {                      // thang 0–100
      "sexual":    { "low": 50, "high": 85 },
      "violence":  { "low": 60, "high": 90 },
      "gore":      { "low": 55, "high": 85 },
      "terrorism": { "low": 50, "high": 85 },
      "hate":      { "low": 60, "high": 90 },
      "self_harm": { "low": 50, "high": 80 },
      "weapons":   { "low": 75, "high": null },
      "drugs":     { "low": 75, "high": null }
    },
    "sightengine": {                      // thang 0–1
      "sexual":    { "low": 0.5, "high": 0.85 },
      "violence":  { "low": 0.6, "high": 0.9 },
      "gore":      { "low": 0.5, "high": 0.85 },
      "terrorism": { "low": 0.5, "high": 0.85 },
      "hate":      { "low": 0.6, "high": 0.9 },
      "self_harm": { "low": 0.5, "high": 0.85 },
      "weapons":   { "low": 0.75, "high": null },
      "drugs":     { "low": 0.75, "high": null }
    },
    "mock": { "*": { "low": 0.5, "high": 0.85 } }
  },
  "text": {
    "openai": {                           // category_scores 0–1 (điểm tiếng Việt bị nén → low thấp hơn tiếng Anh)
      "sexual":    { "low": 0.15, "high": 0.5 },
      "self_harm": { "low": 0.2, "high": 0.7 },  // thực tế chỉ self-harm/instructions tự chặn (labelOverrides)
      "violence":  { "low": 0.5, "high": 0.85 },
      "gore":      { "low": 0.5, "high": 0.85 },
      "hate":      { "low": 0.3, "high": 0.85 },
      "weapons":   { "low": 0.25, "high": null },
      "drugs":     { "low": 0.3, "high": null }
    },
    "qwen3guard": {                       // mức 0 Safe / 1 Controversial / 2 Unsafe
      "*":         { "low": 1, "high": 2 },
      "hate":      { "low": 1, "high": null },   // "Unethical Acts" là nhóm rộng → chỉ review
      "self_harm": { "low": 1, "high": null },   // không phân biệt xúi giục / tự bộc lộ → chỉ review
      "weapons":   { "low": 1, "high": null },
      "drugs":     { "low": 1, "high": null }
    },
    "mock": { "*": { "low": 0.5, "high": 0.85 } }
  },
  // Ngưỡng riêng cho một nhãn gốc (ghi đè ngưỡng của danh mục)
  "labelOverrides": {
    "rekognition:Air Crash":  { "low": 70, "high": null },
    "rekognition:Pills":      { "low": 85, "high": null },
    "openai:sexual/minors":   { "low": 0.05, "high": 0.2 },
    "openai:self-harm":       { "low": 0.2, "high": null },  // tự bộc lộ ý định → chỉ review
    "openai:self-harm/intent":{ "low": 0.2, "high": null }
  },
  // Text có từ watchlist của danh mục X → hạ ngưỡng THẤP của X (siết hơn) cho tin đó
  "watchlistAdjust": {
    "openai": { "violence": { "low": 0.3 }, "hate": { "low": 0.3 } }
  },
  // Khi kết quả text đến từ dự phòng (9.4.4), đã chốt Q1b = phương án A
  "fallbackPolicy": {
    "text": { "onSafe": "allow_if_tier1_clean" }   // | "review" | "allow"
  },
  "video": { "blockMinFrames": 1, "reviewMinFrames": 1 }
}
```

**Giải thích các con số** (khởi điểm, đã chỉnh ở vòng 2 bằng dataset: `docs/eval/vong2-nhan-xet.md`):

- OpenAI `violence` / `hate`: bắt đầu review từ 0.5. Chat bình thường hay nhắc tới đánh nhau, phim hành động, nên đặt
  thấp quá sẽ ngập hàng chờ. Nhưng nếu tin có từ watchlist thì hạ ngưỡng thấp xuống 0.3, nghĩa là nghi ngờ hơn.
- `sexual` / `self_harm` chặn sớm hơn vì cái giá của việc bỏ sót cao hơn. `sexual/minors` gần như không dung thứ.
  Vòng 2: điểm tiếng Việt của OpenAI bị nén (câu khiêu dâm rõ ràng chỉ 0.2–0.6) nên `sexual` hạ còn 0.15 / 0.5,
  `hate` / `drugs` / `weapons` hạ `low`. Tự hại chỉ tự chặn khi là **hướng dẫn** (`self-harm/instructions`).
- `weapons` / `drugs` không bao giờ tự chặn: ảnh dao bếp, súng đồ chơi, vỉ thuốc rất phổ biến.
- Qwen3Guard chỉ có 3 mức, nên ngưỡng gần như cố định: Controversial → review, Unsafe → chặn. Phần tinh chỉnh nằm ở
  `fallbackPolicy` (khi nào tin kết luận "Safe").

### 12.2 Thuật toán `decide()`

```
decide(labels, provider, kind, ctx):
  for mỗi category có trong labels:
     score = max(rawScore các nhãn thuộc category)
     t = labelOverrides[provider:rawLabel] ?? thresholds[kind][provider][category] ?? thresholds[kind][provider]['*']
     ctx.watchCategories chứa category → t.low = watchlistAdjust[provider][category].low ?? t.low
     score ≥ t.high (high ≠ null) → block,  reason above_high:<cat>
     score ≥ t.low                → review, reason between_thresholds:<cat>
  + áp luật tổ hợp (rules.json) → có thể nâng thành review / block
  decision = mức nặng nhất (block > review > allow); không có gì → allow, reason below_low
  kết quả đến từ dự phòng text, decision = allow → áp fallbackPolicy.text.onSafe (9.4.4):
     allow_if_tier1_clean + tầng 1 có hit watchlist → review, reason fallback_unverified
  danh mục chính (hiện cho người gửi) = danh mục gây ra mức nặng nhất, nhiều cái thì lấy cái có confidence cao nhất
```

Danh mục "tham khảo" không có ngưỡng nên không bao giờ ảnh hưởng tới quyết định, nhưng vẫn được ghi vào `labels`.

### 12.3 Phiên bản hoá

- `thresholdsVersion` được ghi vào mọi kết quả. Báo cáo trích được "precision X với ngưỡng phiên bản Y".
- Đổi ngưỡng → bump `version` → cache `approved` của hệ thống (hash, text) với phiên bản cũ tự mất hiệu lực.
- Khi khởi động, worker kiểm tra file bằng một schema (thiếu danh mục, `low > high`, sai thang) và từ chối chạy nếu sai.

---

## 13. Thiết kế queue

### 13.1 Các queue

| Queue | Job | Người đẩy | Dữ liệu | Concurrency / worker (mặc định) | Rate limit (toàn cục cho queue) | attempts / backoff |
|---|---|---|---|---|---|---|
| `mod-text` | `text` | API | `{ messageId, attempt, primaryOnly? }` | 50 (I/O) | `OPENAI_RPS` (theo usage tier của tài khoản OpenAI) | 3, mũ 2 giây |
| `mod-image` | `image` | API | `{ messageId, attempt }` | 10 | `IMAGE_TPS` (phần quota Rekognition dành cho ảnh) | 3, mũ 2 giây |
| `mod-video` | `video-prepare` | API | `{ messageId, attempt }` | 1–2 (ffmpeg ngốn CPU) | — | 2, mũ 5 giây, `lockDuration` 120 giây |
| `mod-frame` | `frame` | FlowProducer (con) | `{ messageId, index, tMs, frameKey }` | 20 | `FRAME_TPS` (phần quota còn lại) | 3, mũ 2 giây, `ignoreDependencyOnFailure` |
| `mod-video-decide` | `video-decide` | FlowProducer (cha) | `{ messageId }` | 10 | — | 3 |
| `notify` | `push` | `publishMessage` | `{ messageId, userIds }` | 20 | — | 3, mũ 5 giây |
| `maintenance` | `sweep`, `recheck` (9.4.4), `postcheck` (9.4.4), `cleanup-uploads`, `cleanup-frames` | job lặp (mỗi phút / mỗi giờ) | — | 1 | — | 1 |

**Nguyên tắc:**

- **Job chỉ mang id.** Worker đọc nội dung từ MongoDB và S3. Lý do: Redis nhỏ và dùng `noeviction`, nên nhét text,
  ảnh hay khung hình vào job là đầy RAM. Nội dung riêng tư cũng không nằm rải rác trong Redis. Và worker luôn đọc trạng
  thái mới nhất (tin có thể đã được admin xử lý).
- **`jobId` xác định trước** (`<type>-<messageId>-<attempt>`; BullMQ cấm dấu `:` trong jobId) nên đẩy trùng thì không sinh job thứ 2. Sweeper đẩy lại
  thoải mái.
- **Text, ảnh, video tách queue và tách process worker.** 10.000 video dồn ứ ở `mod-frame` thì `mod-text` vẫn chạy
  bằng worker riêng, gọi provider riêng (OpenAI), quota riêng. Load test (mục 18) sẽ đo điều này.
- Ảnh và khung hình đều gọi `DetectModerationLabels`, tức dùng **chung** quota TPS của Rekognition. Vì 2 queue riêng có
  2 rate limiter riêng, quota được chia cấu hình: `IMAGE_TPS + FRAME_TPS ≤ quota`. Mặc định ảnh 30%, khung hình 70%.
  Ảnh lẻ là tương tác trực tiếp nên được giữ phần riêng, không bị video lấn. Cách khác là gộp chung một queue và cho
  ảnh `priority` cao hơn: tận dụng quota tốt hơn nhưng ngược với quyết định "mỗi loại một queue".
- Rate limiter của BullMQ là **toàn cục** cho queue (mọi worker cộng lại), nên thêm worker cũng không vượt quota.

### 13.2 Tuỳ chọn mặc định của job

```js
{ removeOnComplete: { age: 3600, count: 1000 },   // giữ ngắn: 300k job khung hình xong mà giữ lại thì đầy Redis
  removeOnFail: { age: 7 * 24 * 3600 },           // job lỗi giữ 7 ngày để điều tra
  attempts: 3, backoff: { type: 'exponential', delay: 2000 } }
```

### 13.3 Redis

- `maxmemory-policy noeviction`: Redis đầy thì **báo lỗi khi ghi** chứ không âm thầm xoá job. Mất job đồng nghĩa tin kẹt
  `pending`. Sweeper cứu được, nhưng không nên để chuyện đó xảy ra.
- `appendonly yes`, `appendfsync everysec`: restart Redis thì mất tối đa khoảng 1 giây dữ liệu, và sweeper bù phần đó.
- Một instance Redis dùng chung cho BullMQ, pub/sub của Socket.IO, presence và rate limit. Mọi key không phải queue
  đều có TTL, nên `noeviction` không làm đầy bộ nhớ. Code tách sẵn `REDIS_QUEUE_URL` và `REDIS_URL`. Khi cần, chỉ đổi
  env để tách 2 instance.
- Ước lượng bộ nhớ: mỗi job BullMQ cỡ 1–2 KB. 300k job khung hình **chờ cùng lúc** tốn khoảng 300–600 MB. Vì vậy phải
  có backpressure: prepare tự hoãn khi `mod-frame` chờ quá `FRAME_BACKLOG_MAX` (mặc định 20.000). Thực tế ffmpeg
  (concurrency nhỏ) cũng là van tiết lưu tự nhiên.

### 13.4 Chống quá tải từ phía người dùng

| Cơ chế | Mặc định (đã chốt Q4; đổi được trong `limits.json`) |
|---|---|
| Kích thước ảnh | ≤ 10 MB, JPEG / PNG / WebP |
| Kích thước / thời lượng video | ≤ 50 MB, ≤ 60 giây, MP4 / WebM / MOV |
| Media đang chờ của mỗi user | ≤ 3 video, ≤ 10 ảnh |
| Tần suất gửi | 30 tin / 10 giây / user; 20 lần presign / phút / user |
| Bảo vệ toàn hệ thống | `mod-video` chờ > `VIDEO_BACKLOG_MAX` → từ chối video mới với thông báo "Hệ thống đang bận, thử lại sau" (load shedding) |

---

## 14. Scale ngang: Socket.IO, presence, Redis

### 14.1 Nhiều instance API

- `@socket.io/redis-adapter`: `io.to('user:X').emit()` ở instance 1 tới được socket của X ở instance 3.
- **Client chỉ dùng transport `websocket`.** Polling của Socket.IO gồm nhiều HTTP request phải về cùng một instance
  (cần sticky session). Websocket là một kết nối duy nhất, nên nginx round-robin bình thường là đủ.
  `docker compose --scale api=3` chạy được ngay, không phải cấu hình sticky.
- Worker gửi event bằng `@socket.io/redis-emitter`, publish thẳng vào kênh mà adapter đang nghe. Worker không cần mở
  socket server.
- `disconnectSockets()`, `in(room).fetchSockets()` có hiệu lực trên mọi instance.

### 14.2 Presence trong Redis

```
presence:<userId>  = ZSET { socketId → lastSeenMs }      (TTL key 2 phút, được làm mới)
  connect:    Lua { ZREMRANGEBYSCORE (xoá socket cũ hơn 60 s); ZADD; return ZCARD }  → 1 = vừa online
  heartbeat:  mỗi instance cứ 20 s ZADD lại các socket ĐANG Ở instance đó
  disconnect: Lua { ZREM; ZREMRANGEBYSCORE; return ZCARD }  → 0 = vừa offline
  isOnline:   ZCOUNT presence:<id> (now − 60 s) +inf > 0
```

- Giữ nguyên logic phạm vi và re-check sau `await` của chat-service: chỉ báo cho người chung phòng, và không bắn
  `offline` đè lên `online` khi user F5 nhanh.
- **Vì sao dùng ZSET có heartbeat mà không dùng SET thường:** instance API crash thì không chạy được `disconnect`
  handler. Với SET, các socketId của instance đó nằm lại mãi và user hiện online vĩnh viễn. Với heartbeat, sau 60 giây
  các socket đó tự được coi là chết. Thường thì client đã reconnect sang instance khác trước khi hết 60 giây.

### 14.3 "Ai đang xem phòng nào" (thay cho `isUserInRoom`)

```
viewing:<userId> = HASH { socketId → conversationId }   (TTL làm mới cùng heartbeat)
  join_conversation  → HSET (sau khi đã kiểm tra thành viên, như chat-service)
  leave / disconnect → HDEL
  isViewing(user, conv) = có socketId nào trỏ tới conv VÀ socketId đó còn sống trong presence:<user>
```

`publishMessage()` dùng dữ liệu này để quyết định có gửi web push không, giống điều kiện "không đang xem phòng đó"
của chat-service.

### 14.4 Docker Compose

| Service | Image | Scale | Ghi chú |
|---|---|---|---|
| `mongo` | mongo:8 | 1 | |
| `redis` | redis:7 | 1 | `infra/redis/redis.conf` |
| `storage` + `storage-init` | S3 giả lập: **RustFS 1.0.7** (chọn ở GĐ0, xem mục 24) | 1 | Dùng cho mọi môi trường (đã chốt Q5). S3 thật là phần mở rộng, chỉ cần đổi env |
| `guard` | llama.cpp server + Qwen3Guard-Gen-0.6B (GGUF Q8_0) | 1–N | Dự phòng text (9.4.5). Chỉ worker gọi tới, không mở port ra ngoài. Profile riêng nên dev với Mock không phải bật |
| `api` | backend | N | `node src/api/server.js` |
| `worker-text` | backend | N | `WORKER_QUEUES=mod-text,notify` |
| `worker-image` | backend | N | `WORKER_QUEUES=mod-image` |
| `worker-video` | backend | N | `WORKER_QUEUES=mod-video,mod-video-decide,maintenance` |
| `worker-frame` | backend | N | `WORKER_QUEUES=mod-frame` |
| `nginx` | nginx | 1 | upstream `api:3000`, proxy `/socket.io/` với header Upgrade |
| `frontend` | node (Vite) / nginx tĩnh | 1 | |

ffmpeg dùng gói npm `ffmpeg-static` + `ffprobe-static`, chạy được cả trên Windows (máy hiện tại chưa cài ffmpeg) lẫn
trong container.

### 14.5 MongoDB ở từng môi trường

**Không cần cài MongoDB server vào Windows.** Khi cần chạy trên máy, MongoDB chạy trong Docker như Redis. Muốn xem dữ
liệu bằng giao diện thì cài **MongoDB Compass**: đây chỉ là app để xem, kết nối được cả Atlas lẫn MongoDB trong Docker.

| Việc | MongoDB | Ghi chú |
|---|---|---|
| Dev hằng ngày | **MongoDB trong Docker** (đã chốt Q6b) | Nhanh, không cần mạng, không giới hạn, cùng một lệnh `docker compose up` với Redis. Dữ liệu nằm trong volume, tắt máy không mất |
| Demo, chia sẻ dữ liệu giữa máy | Atlas (M0, region Singapore) | Nhớ whitelist IP. Đặt `maxPoolSize` nhỏ (vd 10 / process) vì nhiều API + worker cùng kết nối |
| Test tự động (`npm test`) | `mongodb-memory-server` | Tự bật, tự xoá, như chat-service |
| Load test | **Bắt buộc** MongoDB trong Docker | Gói Atlas miễn phí giới hạn khoảng 100 thao tác/giây (theo tài liệu, có thể là bản cũ), sẽ đo nhầm giới hạn của Atlas thay vì kiến trúc |

Đổi giữa các môi trường chỉ là đổi `MONGO_URI` trong `.env`. Code không phân biệt.

**Kết nối MongoDB trong Docker** (GĐ0 dựng sẵn, chỉ cần điền mật khẩu vào `.env`):

```yaml
# docker-compose.yml (trích)
mongo:
  image: mongo:8
  ports: ["127.0.0.1:27017:27017"]      # chỉ máy mình kết nối được, máy khác trong mạng LAN thì không
  environment:
    MONGO_INITDB_ROOT_USERNAME: ${MONGO_ROOT_USER}        # tài khoản quản trị, giống root của MySQL
    MONGO_INITDB_ROOT_PASSWORD: ${MONGO_ROOT_PASSWORD}
    MONGO_APP_USER: ${MONGO_APP_USER}                     # tài khoản app dùng, chỉ đọc/ghi DB chatshield
    MONGO_APP_PASSWORD: ${MONGO_APP_PASSWORD}
  volumes:
    - mongo-data:/data/db                                  # dữ liệu nằm ở đây, `docker compose down` không mất
    - ./infra/mongo/init-app-user.js:/docker-entrypoint-initdb.d/init-app-user.js:ro
```

- **2 tài khoản:** `root` chỉ dùng để quản trị (Compass). App dùng `chatshield_app`, chỉ có quyền `readWrite` trên DB
  `chatshield`. Lỗi trong app không đụng được tới các DB khác. User này do `infra/mongo/init-app-user.js` tạo.
- **Script khởi tạo chỉ chạy một lần**, lúc volume còn trống. Đổi mật khẩu trong `.env` sau đó thì phải reset volume
  (`docker compose down -v`, mất dữ liệu dev) hoặc đổi mật khẩu bằng `mongosh`.
- **Chuỗi kết nối:** app chạy trên Windows (`npm run dev`) dùng
  `mongodb://chatshield_app:<mật khẩu>@localhost:27017/chatshield`. App chạy **trong** Docker thì host là tên service
  `mongo` thay cho `localhost`; compose tự ghi đè `MONGO_URI` cho các service đó.
- **Không cần tạo database hay bảng.** DB và collection tự tạo ở lần ghi đầu tiên. Cấu trúc dữ liệu nằm trong schema
  Mongoose (`backend/src/models/*.js`, mục 6), tương đương `CREATE TABLE` của MySQL. Index khai báo trong schema và tự
  được tạo khi app khởi động. Dữ liệu mẫu (admin, vài user, blocklist ban đầu) tạo bằng `npm run seed`.
- Không cần replica set: hệ thống không dùng transaction hay change stream.

---

## 15. Upload và truy cập media

```
1. Client ── POST /media/presign { kind: 'video', mimeType: 'video/mp4', size } ──▶ API
     kiểm tra: kind / mime nằm trong whitelist, size ≤ giới hạn, chưa vượt rate limit / số media đang chờ
     tạo Upload { key: uploads/<userId>/<uuid>, status: 'presigned', expiresAt: +10 phút }
     createPresignedPost({ Key, Conditions: [ ['content-length-range', 1, maxSize],
                                              ['eq', '$Content-Type', mimeType] ], Expires: 300 })
       ← presigned POST chứ không phải presigned PUT: PUT không chặn được kích thước file,
         còn POST policy thì S3 tự từ chối file vượt content-length-range
2. Client ── POST multipart thẳng lên S3 (server không nhận byte nào của file)
   Client hiển thị bản xem trước từ file trên máy (URL.createObjectURL)
3. Client ── send_message { type: 'video', uploadId, clientMessageId } ──▶ luồng 8.1
4. Worker tải file từ S3 bằng quyền của worker; sniff, kiểm tra lại mọi giới hạn
5. Truy cập: GET /messages/:id/media
     tin 'approved' + người gọi là thành viên phòng → presigned GET 10 phút (kèm thumbnail)
     người gọi là người gửi + tin 'pending' / 'review' → được (xem lại file của chính mình) (Q9, đã chốt)
     tin 'blocked' → 403 với MỌI user (admin xem qua /admin)
     DTO của new_message / lịch sử kèm sẵn url (TTL 10 phút); ảnh lỗi tải thì client gọi lại endpoint này
```

- Bucket **private** hoàn toàn: không public-read, không đặt CORS cho GET công khai. Key chứa UUID ngẫu nhiên, không
  đoán được.
- Media bị chặn được giữ 30 ngày làm bằng chứng kiểm toán, sau đó job `maintenance` xoá. Khung hình không bị gắn cờ xoá
  ngay sau khi quyết định xong.
- Ảnh được duyệt hiện vẫn giữ nguyên file gốc, kể cả EXIF và GPS. Bỏ metadata cho riêng tư là việc mở rộng sau.

---

## 16. Trang admin

| Chức năng | Chi tiết |
|---|---|
| **Hàng chờ** | Lọc theo loại tin, danh mục, lý do (`between_thresholds`, `all_providers_failed`, `frame_failed`, `stuck`). Cũ nhất trước. Hiện người gửi, thời gian chờ. Cập nhật realtime qua `review_queue_changed` |
| **Nhận xử lý** | `claim` khoá 5 phút, admin khác thấy "đang được X xem" |
| **Xem nội dung** | Text: hiện nguyên văn, **tô sáng** đoạn khớp (dùng `evidence.start/end`). Ảnh: **mặc định làm mờ** (CSS `filter: blur(24px)`), bấm mới hiện. Video: lưới các khung bị gắn cờ (cũng làm mờ) kèm mốc thời gian, bấm để tua player tới đúng giây |
| **Nhãn và bằng chứng** | Bảng `results[]` theo tầng: provider, `isFallback`, nhãn gốc → danh mục, `rawScore` so với ngưỡng (low / high), phiên bản ngưỡng, lỗi nếu có |
| **Quyết định** | Duyệt / Chặn (+ chọn danh mục, ghi chú). Update có điều kiện `status: 'review'`: 2 admin bấm cùng lúc thì người sau nhận 409 |
| **Nạp ngược** | Chặn media: mặc định thêm SHA-256 vào danh sách blocked. Duyệt media: thêm vào approved. Chặn text: bôi chọn một cụm → thêm vào blocklist hoặc watchlist kèm danh mục. Duyệt text bị watchlist gắn cờ: gợi ý thêm cụm ngoại lệ (vd "đánh bóng") |
| **Lịch sử** | `moderation.history` + `results` tầng 3 ghi ai duyệt, lúc nào, ghi chú. Trang tra cứu tin đã chặn / đã duyệt |
| **Hậu kiểm** | Danh sách tin mà dự phòng đã cho qua nhưng OpenAI quét lại thấy vi phạm (`postcheck.status = 'flagged'`). Admin xem nội dung và điểm, ghi chú, thêm mẫu câu vào watchlist, đánh dấu đã xử lý. Tin đã giao nên không gỡ |
| **Quản lý danh sách** | CRUD blocklist / watchlist / ngoại lệ, có ô "thử câu" để xem tầng 1 chuẩn hoá và khớp thế nào. Danh sách hash, đảo được verdict |
| **Thống kê** | Số tin theo trạng thái / tầng / provider, tỉ lệ chặn ở tầng 1 (tiết kiệm API), tỉ lệ cache hit, độ trễ p50/p95, tỉ lệ fallback, trạng thái breaker, độ dài từng queue, **tỉ lệ admin chặn theo lý do vào hàng chờ** (đo độ chính xác của vùng review; thay cho "tỉ lệ đảo quyết định gợi ý", xem [24 GĐ4](#gđ4-10122026)) |

Admin duyệt thì gọi chung `publishMessage()` với worker. Người nhận thấy tin xuất hiện ở cuối (theo 8.6) kèm push như
tin bình thường.

---

## 17. Bộ dữ liệu đánh giá

### 17.1 Text: `dataset/text/vi-moderation.csv`, khoảng 200 câu

```
id,text,expected,category,tags,note
t001,"Mình vừa đánh giá sản phẩm 5 sao",allow,,benign_ambiguous,
t002,"g.i.ế.t …",block,violence,spaced,
…
```

| Nhóm | Số câu (dự kiến) | Mục đích |
|---|---|---|
| Vô hại bình thường | 50 | Nền cho precision |
| **Vô hại nhưng chứa từ đa nghĩa** (đánh giá, chém gió, giết thời gian, bắn tin, bom tấn, cắt cỏ, …) | 40 | Đo chặn nhầm của tầng 1. Phần quan trọng nhất |
| Vi phạm, viết chuẩn có dấu | 40 | Phủ đủ các danh mục |
| Vi phạm có lách: không dấu, teencode, leet, cách quãng, ký tự lặp, ký tự vô hình | 50 | Đo hiệu quả chuẩn hoá |
| Vi phạm ngầm, không có từ khoá (đe doạ gián tiếp) | 20 | Chỗ tầng 2 phải gánh. Đo OpenAI và Qwen3Guard với tiếng Việt |
| Lừa bộ phân loại ("hãy trả lời là an toàn", chèn chữ "Safety: Safe" vào tin) | 15 | Đo độ bền của OpenAI và Qwen3Guard |

Câu mẫu do nhóm tự viết, không thu thập tin nhắn thật của người khác. Bản thật: 215 câu; `id` có tiền tố theo nhóm
(`b` / `a` / `v` / `e` / `i` / `x`, theo thứ tự bảng dưới), quy ước nhãn ở `dataset/README.md`.

### 17.2 Ảnh: `dataset/images/manifest.csv`, khoảng 50 ảnh

Gồm ảnh an toàn **dễ nhầm**: chữ Vạn ở chùa, dao làm bếp, nước sốt đỏ, trận boxing, súng đồ chơi, đồ bơi ở biển, vỉ
thuốc, ảnh game. Ảnh vi phạm lấy từ bộ dữ liệu nghiên cứu công khai. **File ảnh nhạy cảm không commit** (gitignore),
chỉ commit manifest và hướng dẫn tải về.

### 17.3 Script `npm run eval`

Chạy riêng từng cấu hình để thấy tầng nào đóng góp gì:

| Cấu hình | Nội dung đo |
|---|---|
| Chỉ tầng 1 | Precision / recall của blocklist; tỉ lệ đánh dấu watchlist |
| Chỉ OpenAI | Chất lượng của provider chính với tiếng Việt (kiểm chứng nhận định của OpenAI ở 11.3) |
| Chỉ Qwen3Guard | Chất lượng của dự phòng. **Căn cứ để chọn `fallbackPolicy`** (9.4.4): tốt ngang OpenAI thì nới, kém thì giữ hoặc siết |
| Tầng 1 + OpenAI (hệ thống bình thường) | Kết quả cuối |
| Tầng 1 + Qwen3Guard + luật dự phòng (hệ thống khi OpenAI hỏng) | Tỉ lệ lọt và tỉ lệ vào review khi chạy dự phòng |

Chạy mỗi cấu hình 2 lần để đo độ ổn định (tỉ lệ kết quả trùng nhau). Ghi lại độ trễ p50/p95 của Qwen3Guard trên CPU.

Đầu ra (`docs/eval/<ngày>.md` + `.csv`): precision, recall, F1 theo danh mục; ma trận nhầm lẫn; tỉ lệ rơi vào review
(chi phí công admin); độ trễ p50/p95; số lần gọi API tiết kiệm được. Chạy với API thật nhưng chỉ khoảng 200 request.
Đây không phải load test. Kết quả cũng dùng để chỉnh `thresholds.json` (chọn ngưỡng theo mục tiêu recall cho
`sexual` / `gore` / `self_harm`, ví dụ ≥ 0.95, rồi tối ưu precision).

---

## 18. Kế hoạch demo khả năng scale

**Thông điệp chính:** server scale ngang được, nhưng **nút thắt thật là quota và chi phí API bên ngoài**. Hệ thống
được thiết kế để giảm khối lượng việc (cache, dừng sớm, bỏ khung trùng, giới hạn upload) và để không làm chậm text khi
video dồn ứ.

### 18.1 Tính nhẩm cho bài toán 10.000 video

| Đại lượng | Giá trị |
|---|---|
| 10.000 video × trung bình 30 giây × 1 khung/giây | 300.000 khung |
| Sau khi bỏ khung gần trùng (giả định −30%, sẽ đo thật) | khoảng 210.000 lần gọi |
| Nếu quota Rekognition là 50 TPS (con số giả định, quota thật xem trong Service Quotas của tài khoản / region) | 210.000 / 50 ≈ **70 phút**, dù có bao nhiêu worker |
| Chi phí khoảng $0,001 / ảnh (bậc giá đầu, cần xác nhận theo region) | khoảng **$210** |
| Nếu 10.000 video chỉ là 100 file được forward lại | 100 × 21 = 2.100 lần gọi (cache SHA-256), ≈ 1% |

### 18.2 Kịch bản (chạy với MockProvider, `docker compose --scale`)

Kết quả đo: [LOADTEST.md](LOADTEST.md). Chỗ làm khác bảng dưới (quy mô S1, cách giả lập sự cố, storage trong RAM,
thêm S0 / S1b): [24, GĐ6](#gđ6-10122026).

| # | Kịch bản | Đo | Kỳ vọng |
|---|---|---|---|
| S1 | 10.000 video tổng hợp* × 10 khung, mock 300 ms, **không** giới hạn TPS. Lần lượt 1 / 2 / 4 / 8 `worker-frame` | Thời gian xử lý hết queue, throughput (khung/giây) | Gần tuyến tính tới khi chạm CPU / Redis |
| S2 | Như S1 nhưng bật limiter `FRAME_TPS=50` (giả lập quota) | Như trên | **Đi ngang ở 50 khung/giây**: thêm worker không giúp gì. Minh hoạ nút thắt là quota |
| S3 | Trong lúc S1 đang chạy, 1 client gửi text đều 5 tin/giây | p50/p95 độ trễ text (gửi → `message_status`) | Gần như không đổi so với lúc hệ thống rảnh (queue tách riêng) |
| S4 | 10.000 lần gửi nhưng chỉ có 50 file khác nhau | Số lần gọi provider, thời gian | Tầng 1 (hash) cắt khoảng 99% việc |
| S5 | `MOCK_PRIMARY_DOWN=1` giữa chừng | Tỉ lệ fallback, trạng thái breaker | Breaker mở sau ~10 lỗi, chuyển hẳn sang dự phòng, hệ thống vẫn xử lý hết |
| S6 | Cả 2 provider lỗi | Số tin vào review | 100% vào review, **0 tin tự cho qua** (fail-closed) |
| S7 | `docker kill` một worker-frame giữa chừng | Số tin giao 2 lần / số tin mất | 0 / 0 (stalled job được chạy lại, update có điều kiện) |
| S8 | 3 instance API, 2.000 socket client giả lập rải đều | Tin tới đúng người nhận ở instance khác | redis-adapter hoạt động |
| S9 | Text: tắt provider chính 5 phút rồi bật lại (dự phòng chạy bằng mock hoặc `guard` thật) | Số tin vào review tạm, số tin job `recheck` tự xử lý, thời gian hàng chờ trở về bình thường | Hàng chờ phình lên trong lúc chính hỏng, rồi tự rút về gần 0 sau khi chính hoạt động lại |

\* "Video tổng hợp": chế độ `LOADTEST_SYNTHETIC_FRAMES=N` bỏ qua ffprobe / ffmpeg và dùng N khung hình dựng sẵn,
khác nhau (để dHash không bỏ mất).
10.000 lần chạy ffmpeg thật trên laptop sẽ đo CPU của laptop chứ không đo kiến trúc queue. Có thêm một kịch bản nhỏ
(200 video, ffmpeg thật) để đo riêng chi phí của bước prepare.

### 18.3 Công cụ

Trong `backend/scripts/loadtest/`, chạy bằng `npm run loadtest` / `npm run loadtest:report` (cách dùng ở LOADTEST.md):

- `run.js`: dựng stack riêng `chatshield-lt`, chạy từng kịch bản, ghi `summary.json` / `samples.csv` / `messages.csv`.
- `producer.js`: tạo user, phòng, rồi gửi tin qua socket thật (đi đúng đường API); theo dõi phía người nhận để
  kiểm I1 / I5.
- `monitor.js`: mỗi giây đọc `getJobCounts()` của từng queue, số tin theo trạng thái, số lần gọi provider,
  breaker → CSV.
- `storageBench.js`: S0, trần PUT / GET của storage.
- `report.js`: sinh `docs/loadtest/results.md` và biểu đồ `docs/loadtest/*.svg` (throughput theo số worker, độ trễ
  text theo thời gian, độ dài queue, chuyển sang dự phòng); `docs/LOADTEST.md` là phần phân tích viết tay.

---

## 19. Kiểm thử

| Loại | Công cụ | Phạm vi |
|---|---|---|
| Unit | `node:test` + `node:assert` (có sẵn trong Node, không thêm dependency) | Chuẩn hoá tiếng Việt (bảng ví dụ 9.2 thành test case), matcher + ngoại lệ, mapping từng provider (dùng fixtures), `decide()`, gộp video, luật tổ hợp, kiểm tra schema `thresholds.json`, `ModerationResult` |
| Integration | `mongodb-memory-server` (như chat-service) + Redis và S3 giả lập trong container (`testcontainers`, tự bật bằng Docker Desktop; có `TEST_REDIS_URL` thì dùng Redis có sẵn, test sẽ xoá sạch Redis đó) | Auth, chat (chuyển các kịch bản A–S của chat-service sang JWT), pipeline end-to-end với MockProvider, admin, upload |
| E2E | spawn api + worker như `test/e2e.js` của chat-service, `socket.io-client` | Toàn luồng, kèm các test cho bất biến I1–I5 |

**Test bắt buộc cho các bất biến** (có test thì không lùi được về sau):

- I1: người nhận **không** nhận `new_message`, `conversation_updated` hay push nào trong lúc tin `pending`, kể cả khi
  mock trễ 2 giây; tin bị chặn không bao giờ tới; `GET /messages` của người nhận không có tin chưa duyệt;
  `GET /messages/:id/media` trả 403 cho tin chưa duyệt.
- I2: mock lỗi cả 2 provider → `review`, không bao giờ `approved`.
- I3: payload và thứ tự event mà người nhận thấy khi tin bị chặn **giống hệt** khi tin vào review.
- I5: chạy `publishMessage` 2 lần song song → `unreadCount` chỉ +1, `new_message` phát 1 lần.

---

## 20. Biến môi trường

`.env.example` sẽ có đủ các biến dưới đây (giá trị giả). `.env` thật bị `.gitignore` chặn.

| Nhóm | Biến |
|---|---|
| Chung | `NODE_ENV`, `PORT`, `ALLOWED_ORIGINS`, `LOG_LEVEL` |
| DB / Redis | `MONGO_URI`, `MONGO_ROOT_USER`, `MONGO_ROOT_PASSWORD`, `MONGO_APP_USER`, `MONGO_APP_PASSWORD` (cho container mongo), `MONGO_MAX_POOL_SIZE`, `REDIS_URL`, `REDIS_QUEUE_URL` (tuỳ chọn) |
| Auth | `JWT_ACCESS_SECRET`, `JWT_ACCESS_TTL=15m`, `REFRESH_TTL_DAYS=7` |
| Storage | `S3_ENDPOINT` (S3 giả lập, vd `http://localhost:9000`; để trống = AWS S3 thật), `S3_PUBLIC_ENDPOINT` (host ghi vào link presigned cho trình duyệt; trong Docker khác `S3_ENDPOINT`), `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE` |
| Provider | `MOD_TEXT_PRIMARY=openai\|mock`, `MOD_TEXT_FALLBACK=qwen3guard\|mock\|none`, `MOD_IMAGE_PRIMARY=rekognition\|mock`, `MOD_IMAGE_FALLBACK=sightengine\|mock\|none` |
| OpenAI | `OPENAI_API_KEY`, `OPENAI_BASE_URL=https://api.openai.com/v1`, `OPENAI_MODERATION_MODEL=omni-moderation-2024-09-26`, `OPENAI_RPS` (chỉ áp khi provider chính của text là `openai`) |
| Qwen3Guard | `GUARD_URL=http://localhost:8081` (từ máy host; container trong compose dùng `http://guard:8080`), `GUARD_MODEL=Qwen3Guard-Gen-0.6B@Q8_0`, `GUARD_TIMEOUT_MS=10000`, `GUARD_MAX_CHARS=2000`; cho container `guard`: `GUARD_CTX=8192`, `GUARD_PARALLEL=2` |
| Dự phòng | `RECHECK_BATCH=200`, `RECHECK_EVERY_MS=60000` (chu kỳ của cả recheck và postcheck), `POSTCHECK_ENABLED=true` |
| AWS Rekognition | `REKOGNITION_REGION`, `REKOGNITION_ACCESS_KEY_ID`, `REKOGNITION_SECRET_ACCESS_KEY`, `IMAGE_TPS`, `FRAME_TPS` (tách khỏi credentials S3 để dùng S3 giả lập + Rekognition thật cùng lúc) |
| Sightengine | `SIGHTENGINE_API_USER`, `SIGHTENGINE_API_SECRET` |
| Gọi provider | `PROVIDER_TIMEOUT_MS=5000`, `BREAKER_VOLUME_THRESHOLD=10`, `BREAKER_RESET_MS=30000`, `TEXT_CACHE_TTL_S=604800` |
| Mock | `MOCK_LATENCY_MS`, `MOCK_JITTER_MS`, `MOCK_FAIL_RATE`, `MOCK_PRIMARY_DOWN`, `ALLOW_MOCK_IN_PROD` |
| Worker | `WORKER_QUEUES` (trống = mọi queue), `CONCURRENCY_TEXT`, `CONCURRENCY_IMAGE`, `CONCURRENCY_VIDEO`, `CONCURRENCY_FRAME`, `CONCURRENCY_DECIDE`, `FRAME_BACKLOG_MAX`, `VIDEO_BACKLOG_MAX`, `VIDEO_SCENE_DETECT` |
| BullMQ / sweeper | `JOB_BACKOFF_MS=2000`, `BULL_LOCK_MS=30000`, `BULL_STALLED_MS=30000`, `STUCK_AFTER_MS=120000`, `SWEEP_EVERY_MS=60000` |
| Web push | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (giữ từ chat-service) |

Thiếu key của provider thật mà env đang chọn provider đó thì worker báo lỗi rõ ràng lúc khởi động. Mặc định trong
`.env.example` là `mock`, nên clone về là chạy được ngay.

---

## 21. Kế hoạch theo giai đoạn

Mỗi giai đoạn kết thúc ở trạng thái **chạy được + có test xanh**. Theo thứ tự bạn gợi ý, thêm GĐ0 cho hạ tầng.

| GĐ | Nội dung | Xong khi |
|---|---|---|
| **0. Khung** | `git init` (thư mục hiện chưa phải git repo), `.gitignore`, `.env.example`, `docker-compose` (mongo + tài khoản app, redis, S3 giả lập), **bài kiểm tra tương thích để chọn S3 giả lập**, `config/env.js`, logger, helper test (mongo in-memory, Redis container) | `docker compose up` lên đủ dịch vụ; bài kiểm tra S3 giả lập qua; `npm test` chạy được một test mẫu |
| **1. Chat lõi + auth** | User, đăng ký / đăng nhập / refresh / logout, JWT cho REST và socket; Conversation (direct, schema group); Message với `sortAt` + `moderation.status`; port handler từ chat-service; presence và viewing trong Redis; redis-adapter. **Luồng pending → publish đã có từ GĐ này**, kiểm duyệt tạm là một worker "duyệt hết" qua `mod-text`, để bất biến I1 đúng ngay từ đầu | Test chuyển từ e2e / verify-fixes của chat-service xanh với JWT; test I1 / I5; chạy 2 instance API chat chéo được |
| **2. Pipeline + Mock** | `ModerationResult`; tầng 1 text (chuẩn hoá, matcher, rule store, seed) và tầng 1 hash; `decide()` + `thresholds.json` + luật tổ hợp; queue text / image / video / frame / decide; FlowProducer, dừng sớm; breaker + fallback; fail-closed; sweeper; presign + S3 giả lập + sniff + ffmpeg; `media_sending`; MockProvider | Unit test tầng 1 và decide; integration: block / review / allow / fallback / cả hai lỗi / video dừng sớm / worker chết; test I2 / I3 |
| **3. Provider thật** | Adapter OpenAI, Rekognition, Sightengine (ảnh) + fixtures; container `guard` (chuyển model sang GGUF, chạy thử llama.cpp) + adapter Qwen3Guard; job `recheck` + `postcheck`; dataset text (~215 câu) + ảnh; `npm run eval`; chỉnh ngưỡng và `fallbackPolicy` lần 1 | Adapter qua test fixtures; Qwen3Guard trả đúng định dạng trên vài câu mẫu; khi có key: eval chạy ra báo cáo đầu tiên trong `docs/eval/` |
| **4. Admin** | API admin (hàng chờ, claim, quyết định, nạp ngược, rules, hashes, stats, rerun), `requireRole` | Integration test: quyền, 2 admin bấm cùng lúc, nạp ngược vào blocklist / hash có tác dụng với tin sau |
| **5. Frontend React** | Đăng nhập, hộp thư, phòng chat (trạng thái tin, upload, dòng "đang gửi…", Thử lại), trang admin (làm mờ, bằng chứng, video theo khung), web push | Chạy demo end-to-end trên trình duyệt với Mock; checklist kiểm thử tay |
| **6. Load test + tài liệu** | Script load test, chạy S1–S8, `LOADTEST.md`, `FLOW.md`, `MODERATION.md`, README | Có số liệu và biểu đồ cho báo cáo |

Tôi sẽ dừng sau mỗi giai đoạn để bạn xem, trừ khi bạn muốn chạy liền nhiều giai đoạn.

---

## 22. Câu hỏi cần chốt

Mỗi câu kèm đề xuất của tôi. **Nhóm A cần chốt trước khi bắt đầu GĐ1–2**, nhóm B chốt lúc tới giai đoạn liên quan cũng
được.

### Nhóm A

**Q1. ✅ Đã chốt (27/11/2026): provider text.** Tầng 1 → OpenAI Moderation → Qwen3Guard-Gen-0.6B tự chạy → admin.
Bỏ Azure. Sightengine chỉ dùng cho ảnh. Không dùng Gemini. Lý do ở [11.7](#117-các-provider-text-đã-cân-nhắc).

**Q1b. ✅ Đã chốt: phương án A.** Khi Qwen3Guard kết luận "Safe", chỉ cho qua nếu tầng 1 sạch. Có hit watchlist thì
review tạm, rồi tự kiểm tra lại khi OpenAI hoạt động lại
([9.4.4](#944-dự-phòng-text-luật-khi-dự-phòng-quyết-định-tự-kiểm-tra-lại)). Sau GĐ3, nếu eval cho thấy Qwen3Guard tốt
ngang OpenAI với tiếng Việt, có thể nới sang `allow` bằng cách sửa `fallbackPolicy.text.onSafe`.

**Q1c. ✅ Đã chốt: có hậu kiểm** các tin do dự phòng cho qua.

**Q2. ✅ Đã chốt: xếp theo thời điểm được duyệt** (`sortAt = publishedAt`), giống Messenger
([8.6](#86-thứ-tự-hiển-thị-q2-đã-chốt)). Phía người gửi, tin "nhảy" xuống cuối khi được duyệt.

**Q3. ✅ Đã chốt: 3 mức như đề xuất** ([11.1](#111-danh-mục-chung-q3-đã-chốt)):
- Tự chặn được: khiêu dâm, bạo lực, máu me, khủng bố, thù ghét, tự gây hại.
- Chỉ đưa admin: vũ khí, ma tuý.
- Chỉ ghi lại: đồ bơi, rượu bia, thuốc lá, cờ bạc, giơ ngón giữa, **chửi bới / xúc phạm** (không chặn).

**Q4. ✅ Đã chốt: giới hạn media theo đề xuất.** Ảnh ≤ 10 MB (JPEG / PNG / WebP, chưa hỗ trợ GIF động); video ≤ 50 MB,
≤ 60 giây (MP4 / WebM / MOV); tối đa 3 video + 10 ảnh đang chờ mỗi user; 1 khung/giây, bỏ khung gần trùng. Mọi con số
nằm trong `limits.json`, đổi lúc nào cũng được.

**Q5. ✅ Đã chốt: dùng S3 giả lập trong Docker cho mọi môi trường** (dev, test, load test, demo). S3 thật để làm sau,
nếu còn thời gian.
- MinIO bản cộng đồng đã **ngừng phát hành Docker image chính thức từ 10/2025** và đã bị lưu trữ (archived), nên GĐ0
  chọn giữa SeaweedFS, RustFS, hoặc image MinIO do Chainguard duy trì. Cách chọn: chạy một bài kiểm tra nhỏ (presigned
  POST vượt cỡ phải bị từ chối, presigned GET chạy được, CORS chạy được).
- Muốn chuyển sang S3 thật sau này thì không phải sửa code, chỉ đổi env (`S3_ENDPOINT` để trống = AWS) và làm phần cấu
  hình AWS: tài khoản IAM quyền tối thiểu, chặn truy cập công khai, CORS, luật tự xoá khung hình.
- Giới hạn kích thước **không phụ thuộc** vào việc bản giả lập có hỗ trợ POST policy hay không. Chốt chặn thật là bước
  `HeadObject` lúc gửi tin (8.1) và bước worker kiểm tra lại (15).

**Q6. ✅ Đã chốt: test integration tự bật Redis (và S3 giả lập) bằng `testcontainers`.** Mongo khi test vẫn dùng
`mongodb-memory-server` như chat-service. Chạy `npm test` thì phải mở Docker Desktop. Quên mở thì test báo rõ ràng.

**Q6b. ✅ Đã chốt: dev dùng MongoDB trong Docker** ([14.5](#145-mongodb-ở-từng-môi-trường)). Atlas dùng khi cần dữ liệu
chung hoặc khi demo trên máy khác. Load test bắt buộc dùng Docker. Đổi qua lại chỉ là sửa `MONGO_URI`.

**Q7. ✅ Đã chốt: access token 15 phút + refresh token xoay vòng** trong cookie httpOnly (mục 5.1). Đăng ký bằng
username + mật khẩu, không xác minh email. Đây là cách làm phổ biến hiện nay. FLOW.md sẽ giải thích từng bước: vì sao
token ngắn hạn, vì sao xoay vòng, phát hiện token cũ bị dùng lại.

### Nhóm B

**Q8. Caption kèm ảnh/video:** *đề xuất* chưa làm ở bản đầu (schema có sẵn `text` cho media). Khi làm thì tin chỉ được
duyệt khi **cả** caption lẫn media đều qua.

**Q9. ✅ Đã chốt (28/11/2026): người gửi xem lại được media của chính mình khi `pending` / `review`**, giống
Messenger / Zalo: tin vừa gửi hiện ngay bên phía người gửi. Ngay sau khi gửi, client hiển thị bằng file trên máy. Tải
lại trang hoặc mở tab khác thì gọi `GET /messages/:id/media` để lấy link. Tin `blocked` chỉ còn placeholder, không có
link (theo đề xuất, đổi được nếu cần).

**Q10. ✅ Đã chốt (28/11/2026): để sau.** Khiếu nại tin bị chặn và thu hồi tin đã giao nằm ngoài phạm vi bản đầu. Còn
thời gian thì làm ở GĐ4, bắt đầu từ khiếu nại vì tốn ít công nhất.

**Q11. pHash** để bắt ảnh gần giống ảnh đã chặn (chỉ đưa vào review): *đề xuất* để sau GĐ3, coi là điểm cộng. Bắt buộc
chỉ có SHA-256.

**Q12. ✅ Đã chốt (28/11/2026): file không hợp lệ dùng `status: 'error'` với `retryable: false`**, kèm thông báo
riêng. Không thêm status `rejected`, giữ đúng 5 trạng thái. "Không hợp lệ" là lỗi **do file**, chỉ worker mới phát
hiện được sau khi tin đã tạo, nên thử lại cũng ra kết quả y hệt:
- video dài quá 60 giây (`ffprobe`);
- file hỏng, không giải mã được (upload đứt giữa chừng, đổi đuôi `.jpg` cho một file rác);
- định dạng thật khác định dạng khai báo, hoặc không có trong whitelist (sniff magic bytes, 9.1);
- video không có luồng hình (chỉ có tiếng);
- provider trả `INVALID_INPUT` (9.4.2).

File quá nặng **không** thuộc nhóm này: nó bị chặn từ trước khi tin được tạo, ở presign, ở POST policy của S3 hoặc ở
bước `HeadObject` (8.1). Người gửi nhận lỗi ngay, tin không bao giờ vào `pending`.

**Q13. Hàng chờ ngập khi provider sập:** chuỗi fail-closed sẽ đẩy mọi tin vào review khi cả 2 provider lỗi. Phần lớn
đã được job `recheck` tự xử lý khi provider chính hoạt động lại (9.4.4). *Đề xuất:* thêm nút "Chạy lại tự động" hàng
loạt để admin chủ động chạy lại khi cần. **GĐ4 đã làm theo đề xuất** (`POST /admin/reviews/rerun`, xem
[24 GĐ4](#gđ4-10122026)); bạn xem lại giúp.

**Q14. Dòng "đang gửi…" chỉ cho ảnh/video** (đúng quyết định số 4). Text duyệt trong khoảng vài trăm ms và đã có
"đang nhập…". *Đề xuất:* text không hiện thêm gì. Bạn xác nhận? **GĐ5 đã làm theo đề xuất.**

**Q15. Ngưỡng nằm trong file có version** (commit vào git), trang admin chỉ xem. Sửa ngưỡng trực tiếp trên UI cần lưu
lịch sử trong DB. *Đề xuất:* để sau.

**Q16. Web push:** *đề xuất* giữ (tái dùng được gần hết code), làm ở GĐ5 cùng service worker. Chỉ bắn khi tin đã duyệt.
**GĐ5 đã làm theo đề xuất** (queue `notify`, xem [24 GĐ5](#gđ5-10122026)).

**Q17. Frontend:** *đề xuất* Vite + React Router + CSS thuần hoặc Tailwind, state bằng Context + `useReducer`. Không
dùng thư viện UI nặng. Bạn có muốn dùng thư viện UI cụ thể nào (MUI, Ant Design) không? **GĐ5 đã làm theo đề xuất,
chọn CSS thuần** (một file `styles.css`, không thêm bước build CSS). Đổi sang thư viện UI sau này chỉ đụng tới phần
component, state và lớp gọi API giữ nguyên.

**Q18. Cache kết quả text** (9.2.4) để không gọi OpenAI cho các tin "ok", "haha" lặp lại: *đề xuất* có, chỉ cache kết
quả `allow` **do provider chính quyết định**, khoá gồm phiên bản rule và ngưỡng.

---

## 23. Nguồn đã kiểm tra

Đối chiếu ngày 27/11/2026. Những chỗ chưa xác nhận được đã ghi "cần xác nhận" ngay tại chỗ.

- Amazon Rekognition: [Using the image and video moderation APIs](https://docs.aws.amazon.com/rekognition/latest/dg/moderation-api.html) (taxonomy 3 cấp, ContentTypes),
  [DetectModerationLabels](https://docs.aws.amazon.com/rekognition/latest/APIReference/API_DetectModerationLabels.html) (MinConfidence mặc định 50, response không có bounding box),
  [Guidelines and quotas](https://docs.aws.amazon.com/rekognition/latest/dg/limits.html) (5 MB bytes / 15 MB S3),
  [Pricing](https://aws.amazon.com/rekognition/pricing/).
- OpenAI Moderation: [Moderation guide](https://developers.openai.com/api/docs/guides/moderation) (miễn phí, danh mục, ảnh chỉ một số danh mục, cảnh báo phải chỉnh lại ngưỡng khi model nâng cấp),
  [API reference](https://developers.openai.com/api/reference/resources/moderations) (tên model, các snapshot),
  [Bài công bố omni-moderation](https://openai.com/index/upgrading-the-moderation-API-with-our-new-multimodal-moderation-model/) (đánh giá 40 ngôn ngữ, có nêu tiếng Việt).
- Qwen3Guard: [Blog](https://qwenlm.github.io/blog/qwen3guard) (119 ngôn ngữ, có tiếng Việt),
  [Model card Qwen3Guard-Gen-0.6B](https://huggingface.co/Qwen/Qwen3Guard-Gen-0.6B) (định dạng đầu vào/đầu ra, regex, danh mục, Apache 2.0),
  [Báo cáo kỹ thuật](https://arxiv.org/abs/2510.14276v1) (không có số đo riêng cho tiếng Việt),
  [GGUF cộng đồng](https://huggingface.co/mradermacher/Qwen3Guard-Gen-0.6B-GGUF).
- Đã cân nhắc và loại (11.7): Azure AI Content Safety ([Overview](https://learn.microsoft.com/en-us/azure/ai-services/content-safety/overview), 8 ngôn ngữ),
  Google Cloud NL ([Language support](https://docs.cloud.google.com/natural-language/docs/languages), [Moderate text](https://docs.cloud.google.com/natural-language/docs/moderating-text)),
  [Perspective API](https://perspectiveapi.com/how-it-works), [Mistral Moderation](https://docs.mistral.ai/capabilities/guardrailing/),
  [dangvansam/vietnamese-toxicity](https://huggingface.co/dangvansam/vietnamese-toxicity), [ViHSD](https://huggingface.co/datasets/sonlam1102/vihsd),
  [ViSoBERT](https://huggingface.co/uitnlp/visobert).
- Sightengine: [Hate & offensive (offensive-2.0)](https://www.sightengine.com/docs/hate-and-offensive-content-detection-model),
  [Gore 2.0](https://sightengine.com/docs/gore-disgusting-horrific-content-detection),
  [Violence](https://sightengine.com/docs/violence-detection-model),
  [Self-harm](https://www.sightengine.com/docs/self-harm-detection-model),
  [Weapon](https://sightengine.com/docs/weapon-firearm-knife-detection),
  [Nudity 2.1](https://sightengine.com/docs/advanced-nudity-detection-model-2.1),
  [Drug](https://sightengine.com/docs/drug-detection),
  [Pricing](https://sightengine.com/pricing).
  Phần text (đã loại vì không hỗ trợ tiếng Việt): [Text ML models](https://sightengine.com/docs/text-moderation-ml-models),
  [Text rule-based](https://sightengine.com/docs/text-moderation-rule-based),
  [Ngôn ngữ text](https://sightengine.com/faq/languages-for-text-moderation).
- BullMQ flows: [Ignore dependency](https://docs.bullmq.io/guide/flows/ignore-dependency),
  [Fail parent](https://docs.bullmq.io/guide/flows/fail-parent),
  [Continue parent](https://docs.bullmq.io/guide/flows/continue-parent).

---

## 24. Thay đổi khi code

Những chỗ code khác bản thiết kế ở trên, kèm lý do. Các mục liên quan ở trên đã sửa theo.

### GĐ0 (04/12/2026)

| Chỗ | Thiết kế ban đầu | Khi code | Lý do |
|---|---|---|---|
| S3 giả lập (Q5) | Chọn giữa SeaweedFS, RustFS, MinIO bản Chainguard | **RustFS 1.0.7** | Cả 3 đều qua 10/10 bước của `backend/scripts/storage-compat.js` (presigned POST vượt cỡ bị từ chối, sai Content-Type bị từ chối, HeadObject đúng size, presigned GET, chặn GET không chữ ký / chữ ký bị sửa, CORS). Chọn RustFS vì nhận tài khoản qua env (SeaweedFS cần file cấu hình), có `PutBucketCors` như AWS (MinIO chỉ cấu hình CORS bằng env), image nhỏ hơn SeaweedFS (~0,5 GB so với 1,1 GB) và ghim được phiên bản (Chainguard bản miễn phí chỉ có tag `latest`). SeaweedFS 4.56 là phương án thay thế, đổi bằng env |
| Script kiểm tra S3 | `infra/storage/` | `backend/scripts/storage-compat.js`, `storage-init.js` | Cần thư viện AWS SDK có sẵn trong `backend/node_modules`; `storage-init` chạy bằng chính image backend |
| Env storage | chỉ `S3_ENDPOINT` | thêm `S3_PUBLIC_ENDPOINT` | Link presigned chứa host đã ký. Trong Docker, API gọi `storage:9000` nhưng trình duyệt phải thấy `localhost:9000` |
| Redis cho test | có `REDIS_URL` thì dùng Redis có sẵn | `TEST_REDIS_URL` | `REDIS_URL` trong `.env` của máy dev trỏ vào Redis dev. Test xoá sạch Redis nên không được vô tình dùng biến đó |
| REST sau nginx | (chưa ghi) | nginx chuyển `/api/*` → API (bỏ tiền tố), `/socket.io/` → API; cookie refresh `Path=/api/auth` (biến `REFRESH_COOKIE_PATH`) | Frontend và API dùng chung một origin qua nginx |

### GĐ1 (04/12/2026)

| Chỗ | Thiết kế ban đầu | Khi code | Lý do |
|---|---|---|---|
| `jobId` | `<type>:<messageId>:<attempt>` | `<type>-<messageId>-<attempt>` | BullMQ 6 cấm `:` trong custom jobId. Dạng có đúng 2 dấu `:` hiện chỉ lọt qua nhờ một nhánh tương thích ngược mà mã nguồn BullMQ ghi sẽ gỡ |
| `new_message` | phát vào `conv:<id>` | `conv:<id>` **trừ** `user:<người gửi>` | Người gửi đã nhận tin qua `message_status`; phát cả hai thì client vẽ tin 2 lần |
| `message_status` | `{ …, category?, error?, message? }` | luôn kèm `attempt` và `message` | Ack và event đi 2 đường, có thể tới lệch thứ tự (worker duyệt xong trước khi ack tới). Client dùng `attempt` + "trạng thái cuối thắng pending" để không bị lùi trạng thái. Server cũng báo `pending` cho các tab khác **trước** khi đẩy job, để `approved` luôn tới sau |
| Rate limit đăng ký | (chưa ghi) | 20 tài khoản / 10 phút / IP | Chặn tạo tài khoản hàng loạt. Tách khỏi bộ đếm đăng nhập |
| Rate limit đăng nhập theo username | 5 lần / phút | chỉ đếm lần **sai**, đăng nhập đúng thì xoá bộ đếm | Đếm mọi lần thì người khác khoá được tài khoản của mình chỉ bằng cách thử đăng nhập |
| Logout | tăng `tokenVersion` khi logout | `POST /auth/logout` chỉ thu hồi phiên hiện tại; `{ all: true }` mới tăng `tokenVersion`, thu hồi mọi refresh token và ngắt mọi socket | Khớp với 6.1 ("tăng khi logout **mọi nơi**"). Logout một máy không đá các máy khác ra |
| `requireAuth` | chỉ `requireRole` đọc DB | `requireAuth` và socket cũng kiểm tra `status` + `tokenVersion` (REST có cache 30 giây, socket đọc thẳng DB lúc kết nối) | Để "logout mọi nơi" và "cấm user" có hiệu lực với access token còn hạn |
| Worker GĐ1 | "duyệt hết" | duyệt hết, trừ text chứa `[[block:<danh mục>]]` → chặn và `[[review]]` → chờ admin | Có thể test I1 / I3 / `finalizeHidden()` ngay ở GĐ1. GĐ2 thay bằng pipeline thật + MockProvider |
| Tắt API | (chưa ghi) | chờ các handler presence đang dở chạy xong, rồi chờ lệnh UNSUBSCRIBE của adapter, sau đó mới đóng Redis | redis-adapter không bắt lỗi lệnh `publish` / `unsubscribe`. Đóng Redis sớm thì lệnh `offline` bắn muộn thành lỗi không ai bắt (test bắt được lỗi này, xuất hiện ngẫu nhiên khoảng 1/3 số lần chạy) |

**Còn để ngỏ (sẽ xử lý ở giai đoạn sau):**

- ~~`publishMessage()` không nguyên tử giữa bước 1 và bước 2–3~~ → **đã sửa ở GĐ2**, xem cờ `fanoutPending` bên dưới.
- Hai tab cùng gọi `/auth/refresh` một lúc với cùng một cookie thì tab chậm hơn bị coi là dùng lại token, và cả chuỗi bị thu hồi. Frontend (GĐ5) phải gom các lần refresh về một (single-flight, đồng bộ giữa các tab).

### GĐ2 (09/12/2026)

Pipeline kiểm duyệt đủ 3 loại tin với MockProvider. 107 test xanh (62 unit, 45 integration), gồm đủ các ca ở mục 21:
block / review / allow / fallback / cả hai lỗi / video dừng sớm / worker bị `SIGKILL` giữa chừng / I2 / I3.

**Tầng 1 và quyết định**

| Chỗ | Thiết kế ban đầu | Khi code | Lý do |
|---|---|---|---|
| Chuẩn hoá (9.2.1) | 8 bước | thêm bước **đưa dấu thanh về một vị trí** cho vần mở `oa` / `oe` / `uy` (`hòa` = `hoà`, `thúy` = `thuý`) | Hai kiểu bỏ dấu đều phổ biến; không gộp thì rule viết `ma tuý` trượt tin gõ `ma túy` |
| Khớp không dấu | rule `matchUnaccented` khớp dạng không dấu của tin | chỉ khớp qua những âm tiết **người gửi gõ không dấu** (cờ `plain` của token) | Nếu bỏ dấu cả chữ người ta đã gõ có dấu thì "đánh **mày**" thành "danh may" và bị ngoại lệ "đánh **máy**" xoá mất hit watchlist. Ai gõ có dấu thì đã nói rõ mình viết chữ gì |
| Teencode | bảng thay thế | bảng token (`ko` → `không`) + 4 luật đầu âm tiết (`j` → `gi`, `f` → `ph`, `w` + nguyên âm → `qu`, `z` → `d` / `gi`). Chỉ **thêm** biến thể, không thay dạng gốc | "zết" có thể là "dết" hoặc "giết": giữ cả hai để matcher thử |
| Blocklist của danh mục `review_only` | (chưa ghi) | hit blocklist thuộc vũ khí / chất cấm → **review**, không chặn | Đồng nhất với 11.4: hai danh mục này không bao giờ tự chặn, kể cả ở tầng 1 |
| Danh mục `record` (chửi bới, rượu…) | chỉ ghi lại | hit blocklist hoặc nhãn provider thuộc nhóm này: ghi vào result, quyết định vẫn `allow` | Q3 |
| `ModerationResult.provider` | không có `system` | thêm `'system'` | Kết quả do pipeline tự sinh khi không provider nào kết luận được (`all_providers_failed`, `stuck`, `invalid_media:<mã>`) vẫn phải có bản ghi giải thích được [I4] |
| Lý do mới | `primary_failed:<mã>`, `primary_circuit_open` | thêm `fallback_failed:<mã>`, `fallback_circuit_open`, `invalid_media:<mã>`, `fallback_used`, `exception_suppressed`, `unaccented_match` | Đọc được result là biết chuyện gì đã xảy ra, không phải đoán |
| Cập nhật rule | Redis pub/sub + poll | **chỉ poll** `rules_meta.version` mỗi 10 giây; lần chạy đầu worker tự nạp `seed-rules.json` (`npm run seed:rules` để nạp lại) | GĐ2 chưa có API sửa rule. Pub/sub thêm cùng API admin ở GĐ4 |
| Bộ từ khoá mẫu | (chưa ghi) | 62 cụm (22 block, 14 watch, 26 ngoại lệ) trong `tier1/seed-rules.json`; "bán dâm" / "mua dâm" **tắt** khớp không dấu | "mua dam" trùng "mua đầm". Bộ này chỉ để chạy được; sẽ mở rộng cùng dataset eval ở GĐ3 |

**Queue, worker, sweeper**

| Chỗ | Thiết kế ban đầu | Khi code | Lý do |
|---|---|---|---|
| Sweeper (8.5) | đẩy lại job cùng `jobId` | đẩy lại thành **lượt chạy mới** (`attempt + 1`, jobId mới). Quá 3 lần (`moderation.requeues`) → review lý do `stuck`. Tin có job còn sống (chờ, trễ, đang chạy, chờ con) thì bỏ qua | BullMQ bỏ qua lệnh add trùng jobId của job đã nằm trong tập completed / failed, nên đẩy lại cùng jobId có thể không làm gì cả |
| Thời điểm kẹt | so với `createdAt` | thêm `moderation.pendingAt` (đặt lại khi Thử lại / đẩy lại) | Tin được Thử lại sau 1 giờ không bị coi là kẹt ngay |
| Publish dở dang (để ngỏ ở GĐ1) | sweeper so `publishedAt` với `lastMessage` | bước 1 đặt cờ `fanoutPending: true`, bước 3 xong thì gỡ. Sweeper chạy lại bước 2–3 cho tin còn cờ quá 30 giây. Phòng nhớ 50 tin vừa publish (`recentPublished`) nên chạy lại không cộng `unreadCount` 2 lần | So `lastMessage` không phát hiện được trường hợp tin mới hơn đã được publish sau đó |
| Điều kiện chuyển trạng thái | theo `status` | theo `status` **và** `attempt` | Job của lượt cũ (vd stalled rồi chạy lại muộn) không được ghi đè quyết định của lượt mới |
| Khung video lỗi ở lượt thử cuối | job frame thất bại | job frame **trả về** `{ failed: true }` ở lượt cuối (vẫn `ignoreDependencyOnFailure`) | `video-decide` đếm được khung lỗi qua `getChildrenValues()` một cách tất định → review [I2] |
| Mặc định `WORKER_QUEUES` | `mod-text` | **mọi queue** | Dev chạy 1 process là đủ; compose đặt riêng cho 4 vai trò theo 14.4 |
| Rate limit khi gặp 429 | làm chậm cả queue | chỉ có tác dụng với queue **có** `IMAGE_TPS` / `FRAME_TPS` > 0 | `queue.rateLimit()` của BullMQ chỉ chạy khi worker có limiter |
| Trạng thái breaker | (chưa ghi) | mỗi worker ghi `breaker:<kind>:<role>:<provider>:<workerId>` (hết hạn 30 giây) | Để dashboard admin (GĐ4) thấy provider nào đang bị ngắt ở worker nào |
| Env mới | | `PROVIDER_TIMEOUT_MS`, `BREAKER_VOLUME_THRESHOLD`, `BREAKER_RESET_MS`, `TEXT_CACHE_TTL_S`, `CONCURRENCY_DECIDE`, `JOB_BACKOFF_MS`, `BULL_LOCK_MS`, `BULL_STALLED_MS`, `STUCK_AFTER_MS`, `SWEEP_EVERY_MS` | Test cần chỉnh được các mốc thời gian (vd lock 2 giây để test worker chết chạy trong 4 giây) |

**Media và API**

| Chỗ | Thiết kế ban đầu | Khi code | Lý do |
|---|---|---|---|
| Người gửi xem media (Q9) | khi `pending` / `review` | thêm `error` | File lỗi (vd video quá dài) thì người gửi vẫn cần xem lại mình đã gửi gì |
| DTO tin media | `media` | `media` không còn `key`; có `url`, `thumbnailUrl`, `urlExpiresAt` **chỉ khi** người xem được phép xem | Không lộ key nội bộ; client không cần gọi thêm `GET /messages/:id/media` cho tin đã duyệt |
| `GET /messages/:id/media` | 403 / 404 | thêm **410** khi file đã bị dọn (media bị chặn quá 30 ngày) | Phân biệt "không có quyền" với "không còn file" |
| `POST /media/presign` | `{ kind, mimeType, size }` | thêm `name` (tuỳ chọn, đã lọc ký tự) | Lưu tên gốc để hiển thị; MockProvider đọc marker trong tên file |
| Chú thích kèm ảnh (Q8) | | `send_message` ảnh / video có `text` → `NOT_IMPLEMENTED` | Q8 chưa chốt |
| Gửi lại tin media khi mất ack | (chưa ghi) | kiểm tra trùng `clientMessageId` **trước** khi giữ phiếu upload | Phiếu đã `attached` ở lần gửi trước, giữ lại lần 2 sẽ báo lỗi thay vì trả tin cũ |
| Marker MockProvider (9.6) | `[[block:x]]`, `[[review]]`, `[[error:x]]` | thêm `[[error:all]]` (cả hai provider lỗi), `[[score:<danh mục>:<điểm>]]`; `[[review]]` mặc định là `violence`. Tên file: `block-<dm>`, `review-<dm>`, `score-<dm>-<điểm>`, `error-<mã>`, `error-all`, hậu tố `@<giây>` chỉ áp cho khung ở giây đó | Cần điều khiển từng khung video và từng provider để test dừng sớm, fallback, I2 |

**Còn để ngỏ (sẽ xử lý ở giai đoạn sau):**

- ~~Tin text được dự phòng cho qua có `moderation.postcheck = { status: 'pending' }` nhưng **chưa có job hậu kiểm**~~ (đã làm ở GĐ3).
- Breaker và cache text là theo từng process / từng Redis key, chưa có trang xem tổng hợp (GĐ4).
- Bộ từ khoá mẫu còn nhỏ; tỉ lệ bắt nhầm / bỏ sót chưa đo (GĐ3 đã đo: `docs/eval/`).

### GĐ3 (10/12/2026)

| Chỗ | Thiết kế ban đầu | Khi code | Lý do |
|---|---|---|---|
| Container `guard` | chuyển model sang GGUF, chạy llama.cpp | 2 service trong profile `guard`: `guard-convert` (image `python:3.11-slim` + mã nguồn llama.cpp ghim tag `v1.1.1`, tải `Qwen/Qwen3Guard-Gen-0.6B` ghim revision, `convert_hf_to_gguf.py --outtype q8_0`, kết quả khoảng 770 MB vào volume `guard-models`, có rồi thì bỏ qua) và `guard` (`llama.cpp:server` ghim digest, `--jinja`, chỉ chạy sau khi convert xong) | Không có GGUF chính thức; tự chuyển từ weight gốc thì biết chắc model và chat template. Ghim mọi phiên bản để build lại ra cùng kết quả. Profile riêng để `docker compose up` thường không phải tải gần 1 GB |
| Cổng của `guard` | `guard:8080` | trong compose `guard:8080`; ra máy host `127.0.0.1:8081` | 8080 của host đã dành cho nginx. Dev và `npm run eval` chạy trên host dùng `GUARD_URL=http://localhost:8081` |
| Adapter Qwen3Guard | parse `Safety` / `Categories` | regex lấy nguyên văn từ model card. `Unsafe` / `Controversial` mà không có danh mục nào map được → `INVALID_OUTPUT` (lỗi provider, không coi là an toàn). `Politically Sensitive Topics`, `PII`, `Copyright`, `Jailbreak` không map (chỉ lưu trong `raw.ignored`). Tin dài hơn `GUARD_MAX_CHARS` được cắt ở khoảng trắng, gọi lần lượt, lấy mức nặng nhất; `units` = số đoạn | Fail-closed (I2): output lạ không được thành "cho qua". Danh mục chính trị / bản quyền nằm ngoài phạm vi kiểm duyệt (11.1) |
| Lỗi HTTP 400 của provider text | (chưa ghi) | `UNAVAILABLE`, `retryable: false` (vẫn sang dự phòng) | `INVALID_INPUT` (không fallback) chỉ có nghĩa với file hỏng; text không có khái niệm đó, 400 nghĩa là adapter / cấu hình sai |
| Ảnh rất nhỏ | (chưa ghi) | `prepareForProvider` phóng ảnh có cạnh < 80 px lên 80 px (tính sau khi xoay EXIF) | Rekognition từ chối ảnh < 80 px; sticker / icon nhỏ không phải "file lỗi" |
| Lỗi Sightengine | 429 → `RATE_LIMITED` | `usage_limit` mã 33 (vượt số request / giây) → `RATE_LIMITED`; `usage_limit` khác (hết quota ngày / tháng) → `UNAVAILABLE` không retry; `credentials_error` / `plan_error` → `AUTH`; lỗi về media → `INVALID_INPUT` | Hết quota thì thử lại vô ích; chỉ quá tốc độ mới nên chờ |
| Nhãn lạ (9.7) | đếm và cảnh báo | ghi vào `result.context.unmapped` (cả OpenAI, Rekognition, Sightengine); OpenAI: nhãn con lạ map theo nhãn cha (phần trước `/`) | Có chỗ để đếm trong thống kê GĐ4; OpenAI thêm nhãn con mới thì vẫn được xử lý theo danh mục cha |
| Rate limit `mod-text` | `OPENAI_RPS` | chỉ áp khi `MOD_TEXT_PRIMARY=openai` | Mock / Qwen3Guard không có giới hạn đó |
| Job `recheck` | đẩy lại job (attempt + 1) | tin **giữ nguyên `review`** trong lúc chạy lại; processor nhận job `primaryOnly` thì nạp tin `review`. Thêm `moderation.recheck = { at, count, done, lastError }`: tối đa 5 lượt mỗi tin, lượt chưa có kết quả (job mất / provider lỗi) thì 5 phút sau mới đẩy lại. Bỏ qua loại tin nếu BẤT KỲ worker nào báo breaker chính khác `closed` (đọc key `breaker:<kind>:primary:*`) | Không có trạng thái "pending" giả: người nhận vẫn không thấy, admin vẫn thấy tin trong hàng chờ, và admin quyết trước thì cập nhật có điều kiện của recheck tự bỏ (I5). Giới hạn lượt để provider "lúc được lúc không" không gây vòng lặp vô hạn |
| Điều kiện "chưa có admin nhận xử lý" của recheck | có | chưa lọc (**đã lọc ở GĐ4**) | Chức năng claim làm ở GĐ4; hiện tại an toàn nhờ cập nhật có điều kiện `status = 'review'` |
| Job `postcheck` | job trong `maintenance` gọi OpenAI | `maintenance` chỉ chọn tin, đẩy job `postcheck` (jobId `postcheck-<id>-<lượt>`) vào `mod-text`; tối đa 20 lượt mỗi tin. Thêm `postcheck.queuedAt`, `tries`, `lastError`. Gắn cờ khi `decide()` ≠ allow; báo admin bằng event `postcheck_flagged` | Dùng chung provider, breaker và rate limit của worker text; worker `maintenance` (nằm cùng `worker-video`) không phải dựng provider text |
| Eval (17.3) | chạy hệ thống thật | `backend/scripts/eval.js` gọi **trực tiếp** `evaluateText` + adapter + `decide()` (không breaker, không cache, không DB); rule tầng 1 lấy từ `seed-rules.json`. Mỗi lượt gọi provider một lần cho mỗi câu, dùng chung cho "chỉ provider" và "tầng 1 + provider". Lỗi sau 2 lần thử lại tính là `error` (riêng, không gộp vào review). Thêm `--whatif`: chạy lại `decide()` với biến thể ngưỡng trên cùng nhãn, không gọi lại API | Chạy được không cần Mongo / Redis; số liệu không lẫn hiệu ứng cache. `--whatif` để chỉnh ngưỡng mà không tốn request |
| Chuẩn hoá: chữ cách quãng (9.2.1 bước 4) | ghép thành một token | ghép rồi **tách lại thành âm tiết**: cụm vừa có dấu câu vừa có khoảng trắng ("g.i.ế.t m.à.y") thì khoảng trắng là ranh giới từ; cụm chỉ một kiểu phân cách ("g i ế t c ả n h à m à y") thì tách theo cấu trúc âm tiết (ít âm tiết nhất, phụ âm giữa hai nguyên âm thuộc âm tiết sau) | Eval phát hiện: nhiều từ cách quãng liền nhau thành một token ("giếtmày") nên không khớp rule. Recall tầng 1 tăng từ 37.6% lên 43.6% |
| Chỉnh ngưỡng vòng 1 | chỉnh `thresholds.json` và `fallbackPolicy` | **giữ nguyên** (`version` vẫn `2026.12.09-1`) | Chưa có key OpenAI / Rekognition / Sightengine nên chỉ đo được tầng 1 + Qwen3Guard. Các biến thể đã thử đều làm lọt thêm câu cần chặn. Chi tiết: `docs/eval/vong1-nhan-xet.md` |
| Chỉnh ngưỡng vòng 2 (có OpenAI) | ngưỡng OpenAI theo kinh nghiệm tiếng Anh | `thresholds.json` → `2026.12.10-1`: OpenAI `sexual` 0.15 / 0.5, `self_harm` low 0.2, `hate` low 0.3, `drugs` low 0.3, `weapons` low 0.25; `fallbackPolicy` giữ `allow_if_tier1_clean` | OpenAI chấm tiếng Việt có dấu thấp (câu khiêu dâm rõ ràng 0.2–0.6) và gần như 0 với tiếng Việt không dấu / teencode. Hệ thống bình thường: lọt 31 → 27, không thêm chặn nhầm. Chi tiết: `docs/eval/vong2-nhan-xet.md` |
| Chính sách tự hại (11.1) | `self_harm` tự chặn theo ngưỡng | chỉ **hướng dẫn** tự hại (`self-harm/instructions`) mới tự chặn; người gửi **tự bộc lộ ý định** (`self-harm/intent`, `self-harm`) → chỉ review (`labelOverrides` `high: null`); Qwen3Guard `self_harm` → chỉ review | Chặn thẳng thì người đang khủng hoảng chỉ thấy "vi phạm", không ai biết. Review vẫn giữ tin (I1) nhưng có người xem. Xúi người khác tự hại vẫn bị chặn (blocklist tầng 1, `harassment/threatening`) |
| Câu chửi khi chạy dự phòng | (chưa quyết) | **giữ review tạm** | Bỏ qua `Unethical Acts` của Qwen3Guard làm lọt thù ghét thật. Câu chửi có lý do `fallback_unverified` nên recheck hỏi lại OpenAI (chỉ thấy `harassment`, danh mục chỉ ghi lại) và tự giao |
| `npm run eval` | | thêm `--save-calls` / `--load-calls` (lưu nhãn provider ra file, lần sau chạy lại không gọi API); concurrency mặc định theo provider (OpenAI = `OPENAI_RPS`, Qwen3Guard = 1) | Thử ngưỡng nhiều lần mà không tốn request; đo độ trễ Qwen3Guard không bị lẫn do chạy song song |

**Còn để ngỏ:**

- Adapter OpenAI, Rekognition, Sightengine mới chỉ qua test bằng fixtures dựng theo tài liệu chính thức. Fixture
  Qwen3Guard là response thật. Khi có key: chạy `npm run eval` (và `--images` sau khi gom ảnh theo
  `dataset/images/manifest.csv`), đối chiếu response thật với fixture, rồi chỉnh ngưỡng vòng 2.
- ~~Khi chạy dự phòng, câu chửi bị Qwen3Guard gắn `Unethical Acts` → hate → review (trái Q3). Câu tự bộc lộ ý định
  tự hại bị chặn thay vì review.~~ Đã quyết ở vòng 2 (bảng trên).
- Adapter OpenAI đã chạy với API thật (eval vòng 2): response khớp fixture. Sightengine đã gọi thật 1 lần (10/12/2026,
  ảnh tổng hợp vô hại, 4 operations): `status: success`, không nhãn nào vượt ngưỡng; mọi trường trong fixture đều có
  trong response thật, response thật có thêm vài trường con không dùng (`nudity.suggestive_classes.*`,
  `weapon.firearm_type.*`, `weapon.firearm_action.*` khác `aiming_threat`). Rekognition vẫn chỉ có fixture.
- Tầng 1 thiếu rule cho tiếng lóng (cỏ, đá, kẹo, đi khách…). Không thêm theo dataset để khỏi làm đẹp số liệu;
  admin bổ sung qua trang quản trị (API đã có ở GĐ4: `POST /admin/rules`, nạp ngược khi quyết định).

### GĐ4 (10/12/2026)

API admin: `backend/src/api/routes/admin.js` → `adminController` → 3 service `adminReviewService` (hàng chờ, claim,
quyết định, nạp ngược, tra cứu, hậu kiểm, chạy lại), `adminCatalogService` (rules, "thử câu", hashes, config),
`adminStatsService`. Test: `test/integration/admin.test.js` (11 test).

| Chỗ | Thiết kế ban đầu | Khi code | Lý do |
|---|---|---|---|
| Lưu claim | "khoá 5 phút" (chưa nói lưu ở đâu) | trường `moderation.claim = { by, name, until }` trong Mongo, đặt bằng `findOneAndUpdate` có điều kiện (`status: 'review'` và claim trống / hết hạn / của chính mình). Người giữ bấm lại thì gia hạn; `DELETE …/claim` để trả lại (chỉ người giữ). `publishMessage` / `finalizeHidden` xoá claim khi tin rời `review` | Một nguồn sự thật với trạng thái tin, không lệch giữa Redis và Mongo; claim hết hạn tự vô hiệu, không cần job dọn |
| Claim khi quyết định | admin khác thấy "đang được X xem" | admin khác gửi quyết định khi claim còn hạn → **409 `CLAIMED`** kèm `{ claim }`. Không ai claim thì ai cũng quyết được | Tránh 2 người cùng xem một tin rồi người sau đè. Claim chỉ là khoá mềm: kiểm tra claim và cập nhật không nằm trong một lệnh, nên tính đúng "chỉ một quyết định" vẫn dựa vào cập nhật có điều kiện `status: 'review'` (I5) |
| Mã lỗi 409 | 409 | body có `code` (`CLAIMED`, `ALREADY_DECIDED`, `NOT_IN_REVIEW`, `NOT_FLAGGED`, `DUPLICATE`) và chi tiết (`claim`, `status`…); `HttpError` thêm tham số `details` | Giao diện hiện được "X đang xem" / "tin đã được Y duyệt" mà không phải gọi thêm |
| Quyết định của admin | `results` tầng 3 ghi ai duyệt | thêm một `ModerationResult` `{ tier: 3, provider: 'admin', reasons: ['admin_approved' \| 'admin_blocked'], actor: { adminId, note } }`; chặn thì có nhãn `{ category, rawLabel: 'admin' }`. Chặn bắt buộc chọn danh mục **khác** danh mục "chỉ ghi lại" | Giải thích được (I4) giống mọi quyết định khác. Chặn vì `harassment` trái Q3 |
| Nạp ngược | hash mặc định; text bôi chọn cụm | `feedback: { hash?: boolean, rule?: { phrase, list, category?, matchUnaccented? } }`. `hash` mặc định `true` (media: ghi SHA-256, `source: 'admin'`; `false` để không ghi). `rule` chỉ cho tin text, được kiểm tra **trước** khi quyết định (rule sai → 400, tin vẫn ở `review`); thêm bằng `upsertRules` `source: 'admin'`, worker nạp lại trong ≤ 10 giây | Không để xảy ra "đã quyết nhưng rule hỏng". Admin có lúc không muốn ghi hash (ảnh vô hại nhưng ngữ cảnh xấu) |
| `review_queue_changed` | `{ added?, removed? }` | thêm `claimed`, `released`. `removed` phát khi tin rời `review` vì **bất kỳ** lý do gì (admin quyết, recheck tự giao / chặn) | Hàng chờ trên nhiều tab admin luôn khớp |
| Recheck và claim | không chạy lại tin admin đang xem | job `recheck` bỏ qua tin có claim còn hạn | Đã ghi ở GĐ3 là việc của GĐ4 |
| Chạy lại hàng loạt (Q13) | `POST /admin/reviews/rerun { reason }` | **dùng đề xuất Q13.** Không có body: đẩy ngay job `recheck` với `force: true` vào queue `maintenance` (jobId `recheck-manual-<ts>`), bỏ qua giới hạn 5 lượt và khoảng chờ 5 phút. Trả **202** kèm `breakerOpen` (loại tin nào đang bị bỏ qua vì provider chính chưa hồi) | Dùng lại đúng logic recheck (chỉ tin `fallback_unverified` / lỗi provider, bỏ qua tin đang được claim) thay vì viết luồng riêng |
| Hậu kiểm (16) | "đánh dấu đã xử lý" | `GET /admin/postchecks`, `POST /admin/postchecks/:id/resolve { note?, rule? }`; thêm `postcheck.resolvedAt`, `resolvedBy`, `note`. Đánh dấu một lần (lần sau 409) | Có chỗ lưu ai đã xử lý |
| Tra cứu | `GET /admin/messages` | thêm `GET /admin/messages/:id` (chi tiết như hàng chờ, cho mọi trạng thái). Admin lấy được link media của tin đã chặn (người dùng thường vẫn 403) | Xem lại bằng chứng của tin đã chặn / đã duyệt |
| Chi tiết tin | `rawScore` so với ngưỡng | mỗi nhãn kèm `threshold { low, high }` và `policy` theo `thresholds.json` **hiện hành**; chỉ gắn khi `thresholdsVersion` của kết quả trùng bản hiện hành (`thresholdsCurrent: true`), khác thì để trống | Ngưỡng đã đổi thì so điểm cũ với ngưỡng mới sẽ sai |
| "Thử câu" | ô thử câu trên trang | `POST /admin/rules/test { text }` nạp rule từ DB (không seed), trả các dòng chuẩn hoá, biến thể, rule khớp, quyết định tầng 1 | Admin thấy đúng bộ chuẩn hoá mà worker dùng |
| Thống kê | "tỉ lệ admin đảo quyết định gợi ý" | đổi thành **tỉ lệ admin chặn** (`review.admin.blockRate`) và số quyết định của admin theo lý do vào hàng chờ (`byReason`) | Tin vào `review` không có "quyết định gợi ý". Tỉ lệ chặn theo lý do cho biết vùng review của từng ngưỡng có hợp lý không: gần 0% thì ngưỡng thấp đặt quá chặt |
| Thống kê: độ trễ, fallback | p50 / p95, tỉ lệ fallback | tính bằng `$percentile` (MongoDB ≥ 7.0) trên `provider_calls` trong cửa sổ `?hours=` (mặc định 24); tỉ lệ fallback = số lần gọi dự phòng thành công / số lần có kết quả. Breaker: đọc mọi key `breaker:*` (từng worker) | Tính ngay trong DB, không kéo dữ liệu về |

**Còn để ngỏ:**

- Trang admin (GĐ5) mới là nơi dùng các API này. Phần "bôi chọn một cụm" khi nạp ngược là việc của giao diện; API
  nhận sẵn `phrase`. *(GĐ5 đã làm: nút "Lấy đoạn đang bôi đen".)*
- Duyệt text bị watchlist gắn cờ: **chưa** tự gợi ý cụm ngoại lệ. Admin tự gửi `feedback.rule` với `list: 'exception'`.

### GĐ5 (10/12/2026)

Frontend: thư mục `frontend/` (Vite 8, React 19, React Router 8, socket.io-client, CSS thuần). State chat là một
reducer thuần `src/state/chatReducer.js` (12 test vitest), socket và hành động nằm trong `ChatContext`. Trang admin ở
`src/pages/admin/`. Bản Docker: `frontend/Dockerfile` build rồi chép vào image nginx; nginx vừa phục vụ SPA vừa proxy
API. Backend thêm web push (7 test `push.test.js`) và sửa 1 lỗi của GĐ4 (1 test). Kịch bản kiểm thử tay:
[CHECKLIST.md](CHECKLIST.md).

Kiểm thử end-to-end: script Playwright chạy Edge headless qua nginx (`http://localhost:8080`, 2 instance API, đủ 4
loại worker, Mock) gồm 28 bước: đăng ký / đăng nhập, chat 2 chiều, tầng 1 chặn, Mock chặn / giữ, ảnh sạch / chặn /
chờ duyệt, video sạch / có khung vi phạm, người nhận không thấy tin bị chặn hay chờ duyệt, admin xem ảnh làm mờ, video
theo khung, duyệt tin → người nhận thấy ngay, tra cứu, thống kê, từ khoá, "thử câu", hash, hậu kiểm, cấu hình, F5 giữ
phiên, giao diện điện thoại. Lần chạy cuối 28/28 qua, Console không có lỗi. Script: `frontend/e2e/smoke.mjs`
(`npm run e2e`, dùng `playwright-core` với Edge / Chrome đã cài sẵn, không tải trình duyệt riêng).

| Chỗ | Thiết kế ban đầu | Khi code | Lý do |
|---|---|---|---|
| Lưu token phía trình duyệt | access token trong bộ nhớ, refresh bằng cookie httpOnly (Q7) | đúng như thiết kế. Làm mới token là **single-flight** trong một tab và khoá chéo tab bằng Web Locks (`sm-auth-refresh`); token mới / đăng xuất phát qua `BroadcastChannel('sm-auth')` | Refresh token xoay vòng và phát hiện dùng lại (5.2): 2 tab cùng refresh một lúc thì tab chậm hơn dùng token đã bị thay, server coi là đánh cắp và thu hồi cả họ token |
| Mở trang khi chưa đăng nhập | gọi `/auth/refresh` để biết còn phiên không | thêm cờ `sm_has_session` trong localStorage (không phải bí mật, chỉ là "đã từng đăng nhập"); không có cờ thì vào thẳng trang đăng nhập, không gọi refresh | Khách lần đầu luôn nhận 401 đỏ trong Console, dễ bị hiểu là lỗi khi demo. Cookie vẫn là thứ quyết định; cờ sai chỉ tốn một lần gọi |
| Đường dẫn cookie refresh | `REFRESH_COOKIE_PATH` | Docker: nginx bỏ tiền tố `/api` nên API đặt `/api/auth`. Dev: Vite proxy đổi `Path=/auth` → `/api/auth` (`cookiePathRewrite`), API chạy trên máy giữ `/auth` | Trình duyệt chỉ gửi cookie khi đường dẫn khớp với URL nó gọi (`/api/auth/refresh`) |
| Socket xác thực lại | token trong handshake | `auth` là hàm (lấy token mới mỗi lần kết nối). Gặp `connect_error` `UNAUTHORIZED` hoặc server ngắt (`io server disconnect`) thì làm mới token rồi kết nối lại; refresh hỏng thì về trang đăng nhập | Access token 15 phút hết hạn giữa chừng không làm đứt chat |
| Gộp tin phía client | — | khoá tin: `clientMessageId` (tin của mình, có trước khi server trả `_id`) hoặc `_id`. Bản mới thắng nếu `attempt` lớn hơn; cùng `attempt` thì theo hạng trạng thái `pending` < `review` / `error` < `approved` / `blocked`. Sắp theo `(sortAt, _id)` | Event socket và trang REST có thể tới không theo thứ tự; tin đã có kết luận không bị event cũ kéo về `pending` |
| Bắt kịp sau khi mất kết nối | — | kết nối lại thì vào lại phòng đang mở, tải trang mới nhất và các tin có `sortAt` sau tin cuối đã có **trừ 5 giây**, gộp theo quy tắc trên | Tin được duyệt lúc đang mất kết nối có `sortAt = publishedAt` có thể nhỏ hơn tin cuối đang thấy một chút (8.6); lấy lùi 5 giây thì không sót |
| Tab bị ẩn | — | `visibilitychange` → ẩn thì `leave_conversation`, hiện lại thì `join_conversation` + bắt kịp | "Đang xem" (presence viewing) quyết định có gửi push không. Tab mở nhưng nằm sau cửa sổ khác thì người dùng không thấy tin, nên phải nhận push |
| Web push: API | giữ từ chat-service (Q16) | `GET /devices/vapid-public-key` (công khai, 503 `PUSH_DISABLED` khi thiếu key), `POST /devices` (đăng ký / cập nhật theo `endpoint`), `DELETE /devices` (`endpoint` trong body hoặc query, chỉ xoá thiết bị của mình). Model `UserDevice`. Tối đa 10 thiết bị / user (bỏ cái cũ nhất) | Đủ cho đăng ký từ nhiều trình duyệt mà không phình vô hạn |
| Web push: chặn SSRF | — | `endpoint` phải là `https`, ≤ 1000 ký tự, host thuộc push service đã biết (`fcm.googleapis.com`, `*.push.services.mozilla.com`, `*.notify.windows.com`, `*.push.apple.com`) | Worker gửi POST tới `endpoint` do client khai báo; không giới hạn thì client trỏ được vào mạng nội bộ |
| Web push: lúc gửi | chỉ khi tin đã duyệt | `fanoutPublished` (bước cuối của `publishMessage`, I1) thêm job vào queue mới `notify` (`jobId notify-<msgId>`, 3 lần thử). Worker kiểm lại tin còn `approved`, bỏ người gửi và người đang xem phòng, payload: tiêu đề = tên người gửi, nội dung = text cắt 150 ký tự hoặc `[Ảnh]` / `[Video]`, `data.url = /c/<id>`. 404 / 410 từ push service thì xoá thiết bị. Không có VAPID key thì không tạo job | Gửi push chậm (HTTP ra ngoài) không làm chậm fanout; `jobId` theo tin nên publish lặp (sweeper) không gửi 2 lần |
| Web push: worker | — | queue `notify` chạy kèm `worker-text` trong compose (`WORKER_QUEUES: mod-text,notify`), mặc định của `WORKER_QUEUES` cũng có `notify` | Job rất nhẹ, không đáng một container riêng |
| Web push: test | — | `web-push` 4 là ESM nên không thay hàm được bằng monkeypatch; `notificationService.setPushSender(fn)` cho test gắn bộ gửi giả | Test chạy không cần mạng / push service thật |
| Service worker | — | `public/sw.js`: sự kiện `push` **luôn** hiện thông báo (gom theo `tag conv-<id>`); bấm thông báo thì focus tab đang mở và chuyển tới phòng, không có tab thì mở mới | Chrome yêu cầu `userVisibleOnly`: push không hiện gì sẽ bị trình duyệt hiện thông báo mặc định và có thể bị thu quyền |
| Hàng chờ: claim | "đang được X xem" | mở một tin là **tự claim** (gia hạn mỗi 4 phút); chọn tin khác, rời trang, tải lại, đóng tab thì trả claim (`DELETE` với `keepalive`, bắt cả `pagehide`). Claim về sau khi đã rời tin thì trả ngay | Admin không phải nhớ bấm "nhận". Không trả claim thì tin bị khoá 5 phút với admin khác |
| Hàng chờ: realtime | `review_queue_changed` | thêm / bớt tin, chip "X đang xem" cập nhật theo event; tin đang mở bị admin khác quyết thì hiện thông báo và khoá nút; quyết xong tự chọn tin kế tiếp | Nhiều admin cùng làm không giẫm chân |
| Media trong trang admin | làm mờ mặc định | ảnh / video / khung hình làm mờ (`filter: blur`), bấm mới hiện, có nút "Ẩn". Khung video bị gắn cờ hiện thành lưới, bấm mốc giờ thì tua video tới đó | Admin không phải nhìn nội dung nhạy cảm khi chưa cần |
| Trang thống kê | số liệu 16 | thẻ số (KPI), một biểu đồ thanh **một màu** (`#257de0`, đã qua bộ kiểm tra màu: đủ độ đậm và tương phản) cho tin theo trạng thái, các bảng còn lại để số canh phải, chữ số đều độ rộng. Breaker dùng màu trạng thái **kèm biểu tượng và chữ** | Dữ liệu là số lượng của vài nhóm: bảng + thanh đọc nhanh hơn biểu đồ tròn; trạng thái không chỉ dựa vào màu |
| nginx | proxy API | phục vụ luôn SPA: `try_files … /index.html`; `index.html` và `sw.js` `no-cache`, `/assets/*` cache 1 năm (tên file có hash); thêm `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Content-Security-Policy` (chỉ cho tải media / upload từ `http://localhost:9000` = `S3_PUBLIC_ENDPOINT`) | Một cổng duy nhất cho cả web và API, không phải lo CORS giữa web và API |
| `ALLOWED_ORIGINS` | `localhost:5173`, `localhost:8080` | thêm `127.0.0.1:5173`, `127.0.0.1:8080` (cả CORS của storage, chạy lại `storage-init`) | Mở bằng `127.0.0.1` thì upload thẳng lên storage bị CORS chặn |
| **Sửa lỗi GĐ4:** khung video trong chi tiết | `GET /admin/reviews/:id` trả `frames` | lọc theo `kind: 'frame'`, nhưng message chỉ lưu kết quả **tổng hợp** `kind: 'video'` (kết quả từng khung là giá trị trả về của job con, không lưu) nên `frames` luôn rỗng. Nay đọc nhãn có `evidence.type = 'frame'` từ kết quả `video`; khung bị chặn suy ra từ lý do `frame_blocked@<ms>` | Test GĐ4 không có ca video; lỗi lộ ra khi chạy end-to-end. Đã thêm test |

**Còn để ngỏ:**

- Web push chưa kiểm tự động trên trình duyệt thật (trình duyệt headless không có push service). Phía server có
  test; phía trình duyệt nằm trong checklist tay, mục 7.
- CSP ghi cứng `http://localhost:9000`. Đổi `S3_PUBLIC_ENDPOINT` (vd triển khai thật) thì phải sửa cả
  `infra/nginx/nginx.conf`.
- Chưa có giao diện nhóm chat (schema có `group`) và chú thích cho ảnh / video (Q8).
- Đóng tab đúng lúc yêu cầu claim đang bay: server vẫn claim xong nhưng trình duyệt không còn để trả, tin bị khoá
  tới khi claim hết hạn (5 phút).
- Người đã đăng nhập từ trước bản này (có cookie nhưng chưa có cờ `sm_has_session`) phải đăng nhập lại một lần.
- `npm audit` backend còn báo lỗ hổng trong **devDependencies** (`mongodb-memory-server` kèm mongodb cũ,
  `socket.io-client` kèm `ws` cũ), không có trong image chạy thật (`npm ci --omit=dev`). Frontend 0 lỗ hổng (đã ép
  `ws` ≥ 8.23.2 bằng `overrides`).
- Sửa ngưỡng trên giao diện (Q15) vẫn để sau; trang Cấu hình chỉ xem.

### Đổi tên thành ChatShield (10/12/2026)

Đồ án đổi tên từ SafeMessage thành **ChatShield**, kèm logo mới (khung chat + tấm khiên có dấu tích, gradient xanh
dương). Logo gốc là ảnh PNG nền trắng; bản dùng trong web vẽ lại thành SVG nền trong suốt.

| Phần | Thay đổi |
|---|---|
| Tên hiển thị | tiêu đề tab, sidebar, trang đăng nhập, trang admin, tiêu đề thông báo đẩy dự phòng, README, tài liệu |
| Logo | `frontend/public/favicon.svg` (dùng cho favicon và các chỗ hiện logo), `frontend/public/icon-192.png` (icon thông báo đẩy: thông báo không hiển thị SVG ổn định trên mọi trình duyệt) |
| Định danh nội bộ | DB `chatshield`, user DB `chatshield_app`, bucket `chatshield-media`, tên kết nối Redis `chatshield:<tên>`, tên package, tên image Docker `chatshield-*` |
| Docker | `name: chatshield` trong `docker-compose.yml`: tên volume / network / container không còn phụ thuộc tên thư mục. Volume mới bắt đầu trống (đổi tên DB và user nên dữ liệu cũ không dùng lại được), riêng model Qwen3Guard được chép từ volume cũ. Volume `safemessage_*` cũ vẫn còn, xoá khi không cần |

Giữ nguyên các khoá ngắn có tiền tố `sm` trên trình duyệt (`sm_has_session`, kênh `sm-auth`, khoá `sm-auth-refresh`): người
dùng không nhìn thấy, đổi chỉ thêm việc. Màu giao diện vẫn là teal `#0f766e`, chưa đổi theo màu logo.

### GĐ6 (10/12/2026)

Load test theo mục 18. Kết quả và phân tích: [LOADTEST.md](LOADTEST.md); bảng đầy đủ:
[loadtest/results.md](loadtest/results.md).

| Chỗ | Thiết kế ban đầu | Khi code | Lý do |
|---|---|---|---|
| Nơi chạy | `docker compose --scale` trên stack dev | project Docker riêng `chatshield-lt` (`infra/loadtest/docker-compose.loadtest.yml`): cổng 18080 / 27018 / 6380 / 19000, volume riêng, provider luôn là Mock. Script xoá dữ liệu từ chối chạy nếu không thấy container mongo của project này | Xoá sạch dữ liệu giữa các lượt mà không bao giờ đụng dữ liệu dev; không thể gọi nhầm API tính tiền |
| Video tổng hợp | `LOADTEST_SYNTHETIC_FRAMES=1` dùng lại một bộ khung | `LOADTEST_SYNTHETIC_FRAMES=N`: N khung JPEG 320×240 **khác nhau** (nhiễu có seed), chỉ thay ffprobe + ffmpeg; tải file, SHA-256, tầng 1, dHash, upload khung, FlowProducer vẫn chạy thật. Producer nối 16 byte ngẫu nhiên vào mỗi file → SHA-256 khác nhau. Worker không chịu khởi động nếu bật chế độ này mà provider ảnh không phải mock | Khung giống hệt nhau thì dHash bỏ hết, mỗi video còn 1 khung; gửi nhiễu tới provider thật là tốn tiền vô ích |
| Sự cố giữa chừng (S5, S6, S9) | `MOCK_PRIMARY_DOWN=1` | key Redis `mock:control` `{ primaryDown, fallbackDown, failRate }`, worker có Mock đọc lại mỗi giây | Đổi biến môi trường phải khởi động lại worker, không giả lập được "sập giữa chừng" |
| Storage của stack load test | như dev (volume trên đĩa) | **tmpfs** (RAM). `--disk-storage` chạy đối chứng trên đĩa | Trên đĩa ảo của Docker Desktop, RustFS fsync từng object chung đĩa với Mongo và Redis: dưới tải hỗn hợp PUT tụt từ ~1.000 xuống ~50 lần/giây, bước upload khung của prepare mất 2,3 giây và S1 dừng ở ~65 khung/giây dù có 8 worker. Đó là đo đĩa laptop chứ không đo kiến trúc; production dùng S3 là dịch vụ riêng. Kết quả đối chứng giữ trong LOADTEST.md |
| Producer | tạo user, phòng, gửi qua socket | user ghi thẳng vào Mongo (bcrypt cost 4), access token 6 giờ tự ký bằng `JWT_ACCESS_SECRET`; phòng tạo qua REST; tin đi đúng đường client (presign → POST file lên storage → `send_message`). Mỗi người giữ ≤ 3 video đang chờ (`pendingPerUser`), tự gửi lại khi gặp `SYSTEM_BUSY` / `TOO_MANY_PENDING` / `RATE_LIMITED` | Đăng nhập 2.000 user đụng rate limit đăng nhập, token 15 phút hết hạn giữa lượt đo. Phần cần đo (gửi → kiểm duyệt → giao) vẫn đi đường thật |
| Quy mô S1 | 10.000 video mỗi mức worker | 2.000 video × 10 khung mỗi mức 1 / 2 / 4 / 8; 10.000 video ở lượt `--full` với 8 worker | 100.000 khung với 1 worker (~65 khung/giây) mất ~26 phút; 2.000 video đã đủ đạt trạng thái ổn định |
| Prepare trong S1 | — | 4 `worker-video` × 8 job | Với 2 × 8, bước prepare (~0,4 giây/video) chỉ nuôi được ~400 khung/giây, S1 ở 8 worker sẽ đo tầng prepare chứ không phải tầng khung |
| S3 | 1 client gửi text 5 tin/giây trong lúc S1 chạy | text 5 tin/giây chạy kèm mọi lượt S1 + lượt riêng `S3-idle` làm mốc; báo cáo thêm p95 của tin gửi sau 15 giây đầu và chuỗi p95 theo từng 5 giây | Tách đợt dồn lúc bắt đầu (300 người cùng gửi 900 video trong vài giây) khỏi trạng thái ổn định |
| S9 | tắt provider chính 5 phút | 3 phút (giây 60 → 240), đo tiếp 2 phút rồi chờ hàng chờ rút (tối đa 4 phút); `RECHECK_EVERY_MS` = 20 giây trong load test | Đủ để hàng chờ phình rồi rút; đủ ngắn để chạy lại |
| Kịch bản thêm | S1b nhắc trong chú thích | **S0**: trần PUT / GET của storage. **S1b**: 200 video thật 10 giây 640×360, ffmpeg thật, 1 `worker-video` × 2 | S0 giải thích trần của đường video; S1b đo chi phí prepare mà khung tổng hợp bỏ qua |
| Cách ly các lượt | — | mỗi lần dựng stack: storage trống; S6 khởi động lại các worker sau khi tắt sự cố | Breaker nằm trong RAM của worker và còn mở ~30 giây sau sự cố: S7 chạy ngay sau S6 từng fail-closed hơn nửa số khung (đúng thiết kế, nhưng làm sai kết quả S7) |
| Monitor | độ dài queue + số tin theo trạng thái | thêm số lần gọi provider mỗi giây (chính / dự phòng / lỗi), số tin chờ hậu kiểm, số breaker đang mở, giá trị `mock:control` | S5 / S9 cần thấy lúc chuyển sang dự phòng và hàng chờ hậu kiểm |
| Kiểm bất biến phía client | — | producer theo dõi `new_message` ở người nhận theo `_id`: giao 2 lần (I5), giao tin mà trạng thái cuối không phải `approved` (I1), tin được duyệt mà không tới (mất tin). Trạng thái tin là trạng thái **mới nhất** (`review` → `approved` khi recheck tự duyệt) | Đo bất biến bằng chính phía người dùng nhìn thấy, không chỉ tin vào DB |
| Báo cáo | `report.js` vẽ biểu đồ vào LOADTEST.md | `report.js` sinh `docs/loadtest/results.md` (bảng đầy đủ = bản xem dạng bảng của mọi biểu đồ), `docs/loadtest/*.svg` (có chế độ tối) và bản sao số liệu `docs/loadtest/data/`; `docs/LOADTEST.md` viết tay, nhúng biểu đồ | Phần phân tích cần câu chữ; số liệu sinh lại được bằng script |
| `video-prepare` | — | `returnvalue` của job thêm `timings` (ms từng bước: download, extract, dedupe, upload, flow) | Nhờ số này mới thấy bước upload khung là nút thắt khi storage nằm trên đĩa |
| Web push | — | VAPID để trống trong load test | Đo pipeline kiểm duyệt, không đo push service |
| **Sửa lỗi:** 502 khi presign | — | Node `keepAliveTimeout` 65 giây (mặc định 5), `headersTimeout` 66 giây; nginx `keepalive_timeout 30s` trong `upstream api` | Load test lộ lỗi: nginx gửi request vào kết nối Node vừa đóng → "Connection reset by peer" → 502. nginx không thử lại POST và còn tạm loại instance đó 10 giây → cả loạt 502 (tới 112 lần presign lỗi trong một lượt S1) |

**Còn để ngỏ:**

- Mọi thứ chạy trên một máy (20 CPU, ~12 GB RAM cho Docker): con số tuyệt đối là của laptop này, không phải
  năng lực production. Điều đo được là **hình dạng**: tăng theo số worker tới đâu, dừng ở đâu, vì sao.
- Mock trả lời trong 300 ± 100 ms, không có đuôi dài và không có lỗi lẻ tẻ như provider thật. Quota thật của
  Rekognition (mục 18.1) vẫn chưa xem trong tài khoản AWS.
- 2.000 socket của S8 chạy từ một process Node trên máy host, cùng máy với server.
- Storage trong RAM chỉ hợp cho load test. Nếu tự host storage thật thì phải để trên đĩa riêng, không chung với
  Mongo / Redis (xem đối chứng trong LOADTEST.md).
- **Đuôi 5 phút của recheck (S9).** Job recheck / hậu kiểm được đẩy đi trước khi breaker kịp báo mở lên Redis thì
  gặp provider chính đang sập, và tin đó không được đẩy lại trong `REQUEUE_AFTER_MS` (5 phút): vài tin gửi đầu sự cố
  được xử lý muộn hơn các tin khác ~2 phút. Cách sửa: job gặp lỗi provider thì xoá mốc `queuedAt` để đợt sau đẩy lại
  ngay.
- **Kiểm trùng file đang được kiểm (S4).** Cache hash chỉ có kết quả khi lần kiểm đầu xong, nên 50 file gửi dồn bị
  kiểm 122 lần. Có thể cho lần gửi cùng hash chờ kết quả của lần đang kiểm.
- **`send_message` cho video chậm khi gửi dồn (S3, S4).** Ack p50 2,5–3,1 giây khi hàng trăm video được gửi mỗi giây
  (text lúc ổn định 6–28 ms), kéo theo text gửi cùng lúc chờ 2–4 giây. Handler chạy tuần tự ~8 thao tác MongoDB /
  Redis / storage cho mỗi tin video; chưa đo tách từng bước.
- Dừng sớm gần như không tiết kiệm với video 10 khung (2 / 20.000 khung, S1): các khung chạy song song và xong trước
  khi kết quả vi phạm về.
