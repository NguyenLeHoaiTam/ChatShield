# Checklist kiểm thử tay (GĐ5)

Chạy với provider giả lập (Mock), không cần API key. Mỗi dòng: làm gì → thấy gì. Đánh `[x]` khi qua.
Phần lớn mục 1–6 và 8 có kịch bản tự động tương đương (28 bước, Edge headless):
`cd frontend && E2E_ADMIN_USER=… E2E_ADMIN_PASS=… npm run e2e`, đã qua ngày 10/12/2026. Push (mục 7), mất kết nối
(mục 5) và thao tác nhiều admin chỉ kiểm được bằng tay.

## 0. Chuẩn bị

```bash
cp .env.example .env                 # nếu chưa có; giữ MOD_*_PRIMARY / FALLBACK = mock
npx web-push generate-vapid-keys     # (trong backend/) chép 2 key vào VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY
docker compose up -d --build
docker compose exec api node scripts/seed-admin.js admin <mật khẩu ≥ 8 ký tự> "Quản trị viên"
```

Mở **http://localhost:8080**. Dùng 2 cửa sổ khác phiên (1 cửa sổ thường + 1 cửa sổ InPrivate / ẩn danh, hoặc
2 trình duyệt) cho 2 người dùng A và B, cửa sổ thứ 3 cho admin.

Marker của Mock (chi tiết ở README, mục "Thử nhanh"):

| Gửi | Kết quả |
|---|---|
| `[[block:violence]]`, `[[block:hate]]`, `[[block:sexual]]` … | chặn (`harassment` là "chỉ ghi lại" nên **không** chặn, đúng Q3) |
| `[[review]]` | chờ admin duyệt |
| `[[error:500]]` | provider chính lỗi, dự phòng quyết |
| `[[error:all]]` | cả hai lỗi → chờ duyệt (fail-closed) |
| ảnh tên `block-sexual.png`, `review-violence.png` | như trên, marker trong **tên file** |
| video tên `clip-review-violence@2.mp4` | khung ở giây 2 bị gắn cờ → chờ duyệt |

Video thử: video bất kỳ ≤ 60 giây, ≤ 50 MB (mp4 / webm / mov), đổi tên theo marker. Video quay màn hình tĩnh có
thể bị bỏ khung gần trùng (dHash), nên dùng video có hình thay đổi mỗi giây.

## 1. Tài khoản

- [ ] Vào `/` khi chưa đăng nhập → chuyển sang `/login`, DevTools Console **không** có lỗi 401 đỏ
- [ ] Đăng ký A (tên đăng nhập 3–32 ký tự không dấu) → vào thẳng hộp thư
- [ ] Đăng ký trùng tên → báo lỗi, không vào được
- [ ] Mật khẩu nhập lại sai → báo "không khớp" ngay, không gửi lên server
- [ ] Đăng nhập B ở cửa sổ khác phiên
- [ ] F5 khi đang ở `/c/<id>` → vẫn đăng nhập, mở đúng cuộc trò chuyện
- [ ] Mở thêm tab thứ 2 của A rồi đăng xuất ở tab 1 → tab 2 cũng về trang đăng nhập
- [ ] Menu tài khoản → "Đăng xuất mọi thiết bị" → các phiên khác của cùng tài khoản bị đăng xuất khi gọi API tiếp

## 2. Chat cơ bản

- [ ] A gõ tên B vào ô tìm → bấm → mở cuộc trò chuyện `/c/<id>`
- [ ] A gửi "xin chào" → bong bóng của A hiện ngay, dưới có "Đang kiểm tra an toàn…" rồi đổi thành giờ gửi
- [ ] B thấy cuộc trò chuyện xuất hiện trong hộp thư (có badge chưa đọc), mở ra thấy tin
- [ ] B đang mở phòng → A thấy "Đã xem" dưới tin cuối của mình
- [ ] B gõ → A thấy "B đang nhập…", ngừng gõ 3 giây thì mất
- [ ] Enter gửi, Shift+Enter xuống dòng; tin dài hơn 5000 ký tự không gửi được
- [ ] Chấm xanh "Đang hoạt động" ở header tắt khi B đóng hết tab
- [ ] Cuộn lên đầu → tải tin cũ hơn, vị trí đang đọc không bị nhảy
- [ ] Tiêu đề tab hiện số tin chưa đọc khi có tin mới ở phòng khác / tab đang ẩn

## 3. Kiểm duyệt phía người dùng

- [ ] A gửi "tao giết mày" → A thấy tin gạch ngang + "Tin nhắn chưa được gửi vì vi phạm chính sách an toàn · Bạo lực"; B **không thấy gì**
- [ ] A gửi "t.a.o g.i.ế.t m.à.y" → cũng bị chặn (tầng 1 chuẩn hoá)
- [ ] A gửi `[[block:hate]] abc` → bị chặn, danh mục "Thù ghét"; B không thấy
- [ ] A gửi `[[review]] abc` → A thấy "Tin nhắn đang chờ kiểm duyệt"; B không thấy
- [ ] A gửi `[[error:all]] abc` → A thấy "Tin nhắn đang chờ kiểm duyệt" (fail-closed: cả hai provider lỗi thì vào hàng chờ, không tự cho qua); B không thấy
- [ ] A gửi `[[error:500]] abc` → vẫn được duyệt (dự phòng quyết), B nhận được
- [ ] Hộp thư của B: dòng xem trước chỉ là tin đã duyệt, không lộ tin bị chặn / chờ duyệt

## 4. Ảnh / video

- [ ] A bấm biểu tượng ảnh, chọn ảnh thường → thanh "%" khi tải lên, rồi "Đang kiểm tra an toàn…"
- [ ] B thấy dòng "A đang gửi ảnh…" trong lúc A tải lên / chờ kiểm tra, rồi thấy ảnh
- [ ] Bấm vào ảnh → xem lớn, Esc / bấm ra ngoài để đóng
- [ ] Dán ảnh (Ctrl+V) và kéo thả ảnh vào khung chat cũng gửi được
- [ ] Ảnh `block-sexual.png` → A thấy ô "Ảnh không hiển thị" + lý do; B không thấy gì
- [ ] Ảnh `review-violence.png` → A thấy chờ kiểm duyệt; B không thấy
- [ ] Gửi lại **đúng file** đã bị chặn (đổi tên thành `anh.png`) → bị chặn ngay ở tầng 1 (hash)
- [ ] File > 10 MB / file `.exe` / video > 60 giây → báo lỗi ngay ở trình duyệt, không tải lên
- [ ] Video thường → trong lúc chờ B thấy dòng "A đang gửi video…", sau đó xem được video (có nút play)
- [ ] Video `clip-review-violence@2.mp4` → chờ duyệt
- [ ] Tắt mạng giữa lúc tải lên (DevTools → Offline) → tin hiện "Không gửi được · **Thử lại** **Huỷ**"; bật mạng, bấm Thử lại → đi tiếp

## 5. Mất kết nối

- [ ] `docker compose restart api` khi đang chat → composer hiện "Đang kết nối lại…", vài giây sau gửi tiếp được
- [ ] Trong lúc A mất kết nối, B gửi 3 tin → A kết nối lại thấy đủ 3 tin, không trùng
- [ ] Để tab A mở > 15 phút (access token hết hạn) → gửi tin vẫn được (tự làm mới token)

## 6. Admin

Đăng nhập admin → menu tài khoản → "Trang kiểm duyệt" (`/admin`).

- [ ] Tab "Hàng chờ duyệt" có badge số tin; tin `[[review]]` và ảnh / video chờ duyệt có trong danh sách
- [ ] Lọc theo loại (text / ảnh / video), danh mục, lý do → danh sách đổi, URL giữ bộ lọc (F5 không mất)
- [ ] Mở ảnh chờ duyệt → ảnh **bị làm mờ**, bấm mới hiện, có nút "Ẩn"
- [ ] Bảng "Kết quả kiểm duyệt": từng tầng, provider, điểm có thanh so với ngưỡng thấp / cao, lý do
- [ ] Mở video chờ duyệt → lưới "Khung hình bị gắn cờ" (làm mờ), bấm "▶ 0:02" → video tua tới giây 2
- [ ] Mở tin text → chip "Bạn đang xem"; mở cùng tin ở cửa sổ admin thứ 2 (admin khác) → thấy "đang được X xem", nút quyết định bị khoá
- [ ] Bấm "Duyệt (giao tin)" → tin biến khỏi hàng chờ ở **mọi** tab admin; B nhận được tin ngay; A thấy tin chuyển sang đã gửi
- [ ] Chặn ảnh chờ duyệt (để tick "Ghi SHA-256") → gửi lại đúng ảnh đó → bị chặn ngay ở tầng 1
- [ ] Chặn tin text, tick "Thêm một cụm từ…", bôi đen một đoạn trong tin → "Lấy đoạn đang bôi đen" → chọn Blocklist → chặn. Gửi lại câu chứa cụm đó (sau ≤ 10 giây) → bị chặn ở tầng 1
- [ ] Bấm chặn mà danh mục là "Chửi bới, xúc phạm" → không có trong danh sách chọn (danh mục chỉ ghi lại)
- [ ] Hai admin cùng bấm quyết định một tin chưa ai nhận → một người thành công, người kia thấy "đã được … xử lý"
- [ ] "Tra cứu tin": lọc Bị chặn → mở tin "tao giết mày" → đoạn khớp được tô màu, thấy rule khớp
- [ ] "Từ khoá": ô "Thử một câu" với `t.a.o g.i.ế.t m.à.y` → "Chặn ngay", thấy dạng sau chuẩn hoá và rule khớp
- [ ] "Từ khoá": thêm / tắt / sửa / xoá một cụm; cụm trùng (sau chuẩn hoá) → báo trùng
- [ ] "Hash media": thấy SHA-256 vừa ghi, đảo verdict (chặn → duyệt) → gửi lại file đó được duyệt
- [ ] "Hậu kiểm": mở được, không lỗi. Với Mock **không** tạo được tin bị gắn cờ từ giao diện (hai vai Mock đọc cùng marker nên dự phòng không thể "cho qua" câu mà provider chính coi là vi phạm); luồng này có test tự động `backend/test/integration/recheck.test.js`. Với provider thật: tin dự phòng cho qua mà OpenAI thấy vi phạm sẽ hiện ở đây, bấm "Đánh dấu đã xử lý"
- [ ] "Thống kê": số liệu khớp với những gì vừa làm; đổi 1 giờ / 24 giờ / 7 ngày; tự cập nhật mỗi 15 giây
- [ ] "Cấu hình": thấy provider đang chạy, danh mục + chính sách, ngưỡng, giới hạn media
- [ ] User thường gõ `/admin` → về trang chat (không có quyền)

## 7. Web push

Cần VAPID key trong `.env` (bước 0). Chrome / Edge trên `localhost` (không cần HTTPS).

- [ ] B bấm biểu tượng chuông → trình duyệt hỏi quyền → Cho phép → chuông đổi màu
- [ ] B chuyển sang tab khác (tab chat bị ẩn) → A gửi "push test" → B nhận thông báo hệ thống: tiêu đề là tên hiển thị của A, nội dung "push test"
- [ ] Bấm thông báo → tab chat được focus và mở đúng cuộc trò chuyện
- [ ] B đang **xem** đúng phòng đó → không có thông báo
- [ ] A gửi tin bị chặn / chờ duyệt → B **không** nhận thông báo
- [ ] B đăng xuất → A gửi tin → B không nhận thông báo nữa

## 8. Giao diện hẹp (điện thoại)

DevTools → Toggle device toolbar → 390 × 844.

- [ ] Hộp thư chiếm cả màn hình; mở một cuộc trò chuyện → chỉ còn phòng chat, có nút "‹" quay lại
- [ ] Composer, nút ảnh, nút gửi bấm được; bong bóng không tràn ngang
- [ ] Trang admin: danh sách hàng chờ ở trên, chi tiết ở dưới; bảng cuộn ngang được
