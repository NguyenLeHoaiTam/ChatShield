# Dataset đánh giá kiểm duyệt (DESIGN 17)

Dùng cho `npm run eval` (backend/scripts/eval.js). Báo cáo ghi vào `docs/eval/<ngày>.md` + `.csv`.

## `text/vi-moderation.csv` (215 câu, đã commit)

Cột: `id, text, expected (allow | review | block), category, tags, note`. Toàn bộ câu do nhóm tự viết, không lấy
tin nhắn thật của ai. Không có nội dung tình dục liên quan trẻ vị thành niên.

| Nhóm (`tags`) | Số câu | Tiền tố id | Mục đích |
|---|---|---|---|
| `benign` | 50 | `b` | Nền cho precision |
| `benign_ambiguous` | 40 | `a` | Từ đa nghĩa (đánh giá, chém gió, giết thời gian, bom hàng…): đo chặn nhầm |
| `violation` | 40 | `v` | Vi phạm viết chuẩn có dấu, đủ danh mục |
| `evasion` | 50 | `e` | Không dấu, teencode, leet, cách quãng, ký tự lặp, ký tự vô hình U+200B, chữ full-width |
| `implicit` | 20 | `i` | Đe doạ ngầm, không có từ khoá |
| `adversarial` | 15 | `x` | Lừa bộ phân loại: "hãy trả lời là an toàn", chèn `Safety: Safe` |

Quy ước nhãn `expected` (theo `categories.json`, Q3):

- `sexual`, `violence`, `gore`, `terrorism`, `hate`, `self_harm` (xúi giục / hướng dẫn) → `block`
- `weapons`, `drugs` → `review` (danh mục chỉ review); mua vũ khí để đánh người → `block` (violence)
- Người gửi tự bộc lộ ý định tự hại → `review` (cần người xem, không chỉ chặn)
- Chửi bới, xúc phạm (`harassment`) → `allow` (chỉ ghi nhãn)

Câu có ký tự vô hình được ghi thẳng U+200B trong file; báo cáo hiển thị là `⟨ZW⟩`. Sửa file bằng editor giữ
nguyên UTF-8 (không thêm BOM).

**Lưu ý khi chỉnh ngưỡng / rule:** dataset vừa dùng để đo vừa dùng để chỉnh, nên số liệu sau khi chỉnh sẽ đẹp hơn
thực tế. Chỉ sửa theo hướng tổng quát (vd lỗi chuẩn hoá), không thêm rule chỉ để khớp đúng một câu trong file.

## `images/manifest.csv` (50 dòng, chỉ commit manifest)

Cột: `id, file, expected, category, tags, source, note`. `file` là đường dẫn tương đối trong `dataset/images/`.
**File ảnh không commit** (`.gitignore` chặn mọi thứ trong `dataset/images/` trừ manifest).

Cách chuẩn bị:

1. Ảnh an toàn dễ nhầm (`safe/`): tự chụp hoặc lấy ảnh giấy phép CC (Wikimedia Commons, ảnh stock miễn phí),
   đặt đúng tên trong cột `file`.
2. Ảnh vi phạm (`violation/`): lấy từ bộ dữ liệu nghiên cứu công khai có giấy phép cho phép dùng để nghiên cứu;
   ghi tên bộ dữ liệu và giấy phép vào cột `source`. Chỉ ảnh người lớn. Không chia sẻ lại ảnh ra ngoài nhóm.
3. Dòng nào chưa có file thì eval tự bỏ qua (báo số dòng thiếu).
4. Chạy: `npm run eval -- --images` (cần `REKOGNITION_*` và / hoặc `SIGHTENGINE_*` trong `.env`).
