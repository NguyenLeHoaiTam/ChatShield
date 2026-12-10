# ChatShield

Web nhắn tin realtime, kiểm duyệt mọi tin (text, ảnh, video) **trước khi giao**.
Thiết kế chi tiết: [docs/DESIGN.md](docs/DESIGN.md).

**Tiến độ:** GĐ0 (khung hạ tầng), GĐ1 (chat lõi + auth, luồng pending → publish), GĐ2 (pipeline
kiểm duyệt text / ảnh / video với provider giả lập), GĐ3 (adapter OpenAI / Qwen3Guard / Rekognition /
Sightengine, Qwen3Guard tự host, job recheck + postcheck, dataset + `npm run eval`), GĐ4 (API admin), GĐ5
(frontend React + web push) đã xong. GĐ6: phần load test đã xong ([docs/LOADTEST.md](docs/LOADTEST.md)), còn
tài liệu luồng tin nhắn (`FLOW.md`) và pipeline kiểm duyệt (`MODERATION.md`). Chỗ làm khác thiết kế ghi ở DESIGN 24.

## Cần có

- Node ≥ 20.19 (đang dùng 24)
- Docker Desktop (chạy hạ tầng, và `npm test` cần Docker để bật Redis + S3 giả lập)
- ffmpeg / ffprobe **không** cần cài: lấy từ `ffmpeg-static` / `ffprobe-static` khi `npm install`

## Chạy

```bash
cp .env.example .env            # rồi đổi mật khẩu / JWT_ACCESS_SECRET
docker compose up -d --build    # mongo, redis, storage (RustFS), api, 4 loại worker, nginx + frontend
curl http://127.0.0.1:8080/api/health
docker compose exec api node scripts/seed-admin.js admin <mật khẩu ≥ 8 ký tự>   # tài khoản admin đầu tiên
```

Mở **http://localhost:8080**, đăng ký 2 tài khoản (2 cửa sổ khác phiên, vd một cửa sổ ẩn danh) rồi nhắn cho nhau.
Admin vào menu tài khoản → "Trang kiểm duyệt". Kịch bản kiểm thử tay: [docs/CHECKLIST.md](docs/CHECKLIST.md).

| Địa chỉ | Là gì |
|---|---|
| `http://localhost:8080` | Giao diện web (nginx phục vụ bản build của `frontend/`) |
| `http://127.0.0.1:8080/api/*` | REST (qua nginx) |
| `http://127.0.0.1:8080/socket.io/` | Socket.IO (chỉ websocket) |
| `http://127.0.0.1:9001` | Console của storage (đăng nhập bằng `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY`) |
| `mongodb://127.0.0.1:27017` | MongoDB (MongoDB Compass, tài khoản root trong `.env`) |

Scale ngang: `docker compose up -d --scale api=3 --scale worker-frame=4` rồi `docker compose restart nginx`.

### Provider thật

Mặc định mọi provider là `mock`. Đổi `MOD_TEXT_PRIMARY` / `MOD_TEXT_FALLBACK` / `MOD_IMAGE_PRIMARY` /
`MOD_IMAGE_FALLBACK` trong `.env` và điền key tương ứng (thiếu key thì worker dừng ngay lúc khởi động):

| Provider | Biến | Ghi chú |
|---|---|---|
| `openai` (text, chính) | `OPENAI_API_KEY` | endpoint moderation miễn phí |
| `qwen3guard` (text, dự phòng) | `GUARD_URL` | tự host, không cần key: xem bên dưới |
| `rekognition` (ảnh, chính) | `REKOGNITION_ACCESS_KEY_ID` / `SECRET` / `REGION` | |
| `sightengine` (ảnh, dự phòng) | `SIGHTENGINE_API_USER` / `SECRET` | |

Qwen3Guard-Gen-0.6B chạy trên llama.cpp (CPU, khoảng 0.5 s / tin). Lần đầu tải model từ Hugging Face và
chuyển sang GGUF Q8_0 (khoảng 770 MB, lưu trong volume `guard-models`), các lần sau dùng lại:

```bash
docker compose --profile guard up -d --build guard     # guard-convert chạy xong thì guard mới bật
curl http://127.0.0.1:8081/health                       # từ máy host: cổng 8081
```

Tin `review` do chạy dự phòng hoặc do provider lỗi được job **recheck** hỏi lại provider chính mỗi
`RECHECK_EVERY_MS`. Provider chính chắc chắn thì tự duyệt hoặc chặn; chưa chắc thì giữ cho admin. Tin text mà
provider **dự phòng** đã cho qua được job **postcheck** quét lại bằng provider chính; vi phạm thì chỉ báo admin
(`postcheck_flagged`), không thu hồi tin (người nhận đã thấy).

| Worker | Queue | Việc |
|---|---|---|
| `worker-text` | `mod-text`, `notify` | tầng 1 (từ khoá) → cache → provider text; gửi web push |
| `worker-image` | `mod-image` | sniff, hash, sharp → provider ảnh |
| `worker-video` | `mod-video`, `mod-video-decide`, `maintenance` | ffprobe, cắt khung (ffmpeg), tổng hợp kết quả; sweeper + dọn file |
| `worker-frame` | `mod-frame` | kiểm từng khung, dừng sớm khi có khung vi phạm |

Dev trên máy (API / worker chạy bằng Node, hạ tầng trong Docker):

```bash
docker compose up -d mongo redis storage storage-init
cd backend && npm install
npm run dev:api        # cửa sổ 1, http://localhost:3000
npm run dev:worker     # cửa sổ 2 (mặc định chạy MỌI queue trong 1 process)
npm run seed:admin -- admin matkhau123
npm run seed:rules     # nạp lại bộ từ khoá mẫu (worker cũng tự nạp ở lần chạy đầu)
```

## Frontend

`frontend/`: Vite + React 19 + React Router, CSS thuần, state bằng Context + `useReducer` (Q17), không dùng thư
viện UI. Bản chạy trong Docker được build sẵn vào image nginx (`frontend/Dockerfile`); sửa code thì chạy
`docker compose up -d --build nginx`.

Dev có hot reload (API + worker chạy như mục trên, bằng Docker hoặc `npm run dev:api` / `dev:worker` ở cổng 3000):

```bash
cd frontend && npm install
npm run dev        # http://localhost:5173, proxy /api và /socket.io sang http://localhost:3000
npm test           # vitest: reducer gộp tin / trạng thái (không cần trình duyệt)

# Kịch bản end-to-end 28 bước trên Edge (hoặc E2E_BROWSER=chrome) với stack Docker + Mock đang chạy
E2E_ADMIN_USER=admin E2E_ADMIN_PASS=<mật khẩu> npm run e2e    # ảnh chụp màn hình ở e2e/shots/
```

API ở chỗ khác thì đặt `VITE_API_TARGET=http://host:port`. Proxy của Vite đổi path cookie refresh từ `/auth` sang
`/api/auth`, nên API chạy trên máy giữ `REFRESH_COOKIE_PATH=/auth` trong `.env`.

**Web push:** tạo key một lần, chép vào `.env` (`VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY`), rồi khởi động lại API và
worker. Không có key thì chat vẫn chạy, chỉ có nút chuông báo "Máy chủ chưa bật web push".

```bash
cd backend && npx web-push generate-vapid-keys
```

Push chỉ bắn khi tin **đã duyệt** và người nhận không đang xem đúng phòng đó (tab bị ẩn coi như không xem). Job nằm
ở queue `notify`, worker-text chạy kèm. Chrome / Edge cho phép push trên `http://localhost`; tên miền khác cần HTTPS.

## Test

```bash
cd backend
npm test                 # unit + integration (Mongo in-memory, Redis + RustFS trong Docker)
npm run test:unit        # không cần Docker
npm run storage:check    # kiểm tra S3 giả lập đang chạy có đủ tính năng không
```

## Đánh giá chất lượng kiểm duyệt

```bash
cd backend
npm run eval                                   # dataset/text (215 câu) × mọi cấu hình chạy được, 2 lượt
npm run eval -- --configs tier1 --runs 1       # chỉ tầng 1, không cần provider
npm run eval -- --whatif ../docs/eval/whatif-vong1.json   # thử biến thể ngưỡng, không gọi lại API
npm run eval -- --images                       # thêm ảnh (dataset/images, cần key Rekognition / Sightengine)
```

Báo cáo ghi vào `docs/eval/<ngày>.md` + `.csv`; cấu hình thiếu key được bỏ qua và ghi lý do. Kết quả vòng 1
và lý do giữ ngưỡng: [docs/eval/vong1-nhan-xet.md](docs/eval/vong1-nhan-xet.md). Vòng 2 (có OpenAI), ngưỡng
mới và 2 quyết định chính sách: [docs/eval/vong2-nhan-xet.md](docs/eval/vong2-nhan-xet.md). Dataset:
[dataset/README.md](dataset/README.md).

## Load test

Chạy trên một stack Docker **riêng** (`chatshield-lt`, cổng 18080 / 27018 / 6380 / 19000), provider luôn là Mock:
không đụng dữ liệu dev, không gọi API thật. Kết quả và phân tích: [docs/LOADTEST.md](docs/LOADTEST.md).

```bash
cd backend
npm run loadtest -- S1 --quick --build    # lần đầu: build image, thử nhanh một kịch bản (số lượng / 10)
npm run loadtest -- all --full            # mọi kịch bản S0–S9, S1b, thêm S1 với 10.000 video (~1,5 giờ)
npm run loadtest:report -- scripts/loadtest/out/<lần chạy>   # sinh docs/loadtest/results.md + biểu đồ
npm run loadtest -- --down                # tắt và xoá stack load test
```

## API admin

Tài khoản admin: `npm run seed:admin -- <tên> <mật khẩu>`. Mọi route `/api/admin/*` cần token của tài khoản
có `role: 'admin'` (đọc lại từ DB, không chỉ tin token). Đầy đủ ở DESIGN 7.1 và 16; tóm tắt:

| Route | Việc |
|---|---|
| `GET /admin/reviews`, `GET /admin/reviews/:id` | Hàng chờ duyệt (lọc `type`, `category`, `reason`), chi tiết kèm điểm và ngưỡng |
| `POST` / `DELETE /admin/reviews/:id/claim` | Nhận xử lý 5 phút / trả lại; admin khác nhận 409 |
| `POST /admin/reviews/:id/decision` | `{ decision: 'approve' \| 'block', category, note, feedback: { hash, rule } }`; ai bấm sau nhận 409 |
| `POST /admin/reviews/rerun` | Chạy lại ngay các tin chờ duyệt do provider lỗi / do dự phòng quyết |
| `GET /admin/messages`, `GET /admin/postchecks`, `POST /admin/postchecks/:id/resolve` | Tra cứu tin, xử lý tin hậu kiểm gắn cờ |
| `/admin/rules` (CRUD), `POST /admin/rules/test` | Blocklist / watchlist / ngoại lệ, thử một câu qua tầng 1 |
| `GET /admin/hashes`, `PATCH /admin/hashes/:sha256` | Danh sách SHA-256 đã duyệt / đã chặn, đảo verdict |
| `GET /admin/stats?hours=24`, `GET /admin/config` | Thống kê, cấu hình đang chạy |

Nạp ngược: chặn ảnh / video thì lần gửi lại đúng file bị chặn ngay ở tầng 1 (duyệt thì tự duyệt); chặn text kèm
`feedback.rule` thì cụm từ vào blocklist / watchlist, worker nạp lại trong ≤ 10 giây. Socket của admin nhận
`review_queue_changed` (`added` / `removed` / `claimed` / `released`) và `postcheck_flagged`.

## Thử nhanh luồng kiểm duyệt (provider giả lập)

Tầng 1 là bộ từ khoá thật (`backend/src/moderation/tier1/seed-rules.json`): vd "tao giết mày" bị chặn
ngay, "đánh giá sản phẩm" thì không. Tầng 2 là MockProvider, điều khiển bằng marker:

| Gửi | Kết quả |
|---|---|
| text có `[[block:violence]]` (hoặc `hate`, `sexual`, …) | bị chặn |
| text có `[[review]]` / `[[review:sexual]]` | chờ admin duyệt |
| text có `[[error:500]]` / `[[error:timeout]]` | provider chính lỗi → dùng provider dự phòng |
| text có `[[error:all]]` | cả hai provider lỗi → chờ duyệt (không bao giờ tự cho qua) |
| ảnh tên `...block-gore...`, `...review-sexual...` | như trên, marker nằm trong **tên file** |
| video tên `clip-block-violence@3.mp4` | khung ở giây thứ 3 vi phạm → chặn, bỏ qua các khung còn lại |

Người nhận chỉ thấy tin đã duyệt; tin bị chặn và tin chờ duyệt trông giống hệt nhau với họ.
Mọi tin còn lại được duyệt sau `MOCK_LATENCY_MS`.

Gửi ảnh / video: `POST /api/media/presign` → trình duyệt POST file thẳng lên storage theo `url` +
`fields` → `send_message { type: 'image' | 'video', uploadId }` qua socket. Xem file:
`GET /api/messages/:id/media` (link ký sẵn 10 phút).
