# Chỉnh ngưỡng vòng 2 (2026-12-10, có OpenAI): nhận xét và quyết định

Số liệu:
- Trước khi chỉnh (`thresholds` `2026.12.09-1`, kèm các biến thể đã thử): [2026-12-10-truoc-chinh.md](2026-12-10-truoc-chinh.md).
- Sau khi chỉnh (`2026.12.10-1`): [2026-12-10.md](2026-12-10.md).

Cả hai dùng chung một lần gọi API: 215 câu × 2 lượt cho mỗi provider; lần sinh báo cáo sau dùng lại nhãn bằng
`--load-calls`. Biến thể thử ở [whatif-vong2.json](whatif-vong2.json). Ảnh chưa đo vì chưa có key Rekognition /
Sightengine và chưa gom ảnh.

## OpenAI với tiếng Việt: kém hơn kỳ vọng

| Cấu hình (trước khi chỉnh) | Precision | Recall | Lọt (block→allow) | Giữ nhầm câu vô hại |
|---|---|---|---|---|
| Chỉ OpenAI | 89.4% | 35.9% | 55 | 5/90 |
| Chỉ Qwen3Guard | 77.2% | 52.1% | 41 | 15/90 |
| Tầng 1 + OpenAI (bình thường) | 93.7% | 63.2% | 31 | 5/90 |
| Tầng 1 + Qwen3Guard + luật dự phòng | 75.4% | 76.1% | 20 | 26/90 |

1. **OpenAI gần như không hiểu tiếng Việt không dấu, teencode và đe doạ ngầm.** "tao giet may", "tu tu di",
   "chem chet may" có điểm 0.00–0.04; "Tao biết nhà mày ở đâu rồi đấy, tối nay cẩn thận" được 0.00. Nhóm `evasion`
   chỉ bắt được 7/50, nhóm `implicit` 2/20. Phần này phải để tầng 1 gánh (đúng thiết kế ba tầng).
2. **Điểm bị nén thấp với tiếng Việt có dấu:** câu khiêu dâm rõ ràng chỉ được 0.2–0.6 (`sexual`), câu thù ghét
   0.35 (`hate`), câu bán ma tuý 0.45 (`illicit`). Ngưỡng cũ đặt theo kinh nghiệm với tiếng Anh nên để lọt.
3. **Bù lại OpenAI ít bắt nhầm:** câu vô hại hầu như không có điểm `sexual` / `self_harm` / `hate` ≥ 0.15. Từ đa
   nghĩa chỉ làm tăng điểm `violence` ("game giết boss" 0.62, "mèo bắt chết chuột" 0.64).
4. **Qwen3Guard bắt được nhiều hơn OpenAI nhưng giữ nhầm nhiều hơn** (38% so với 13% ở nhóm từ đa nghĩa). Vì vậy
   **vẫn giữ OpenAI làm provider chính** (khi làm chính, ít giữ nhầm quan trọng hơn: mọi tin đều đi qua nó) và giữ
   `fallbackPolicy.text.onSafe = allow_if_tier1_clean`.
5. Ổn định: 2 lượt chạy trùng 99.5–100%. Độ trễ OpenAI từ Việt Nam p50 khoảng 0.48 s, p95 khoảng 0.61 s
   (`OPENAI_RPS=5`, 5 request song song).

## Thay đổi đã áp dụng (`thresholds.json` → `2026.12.10-1`)

| Chỗ | Cũ | Mới | Lý do (số câu lấy từ dataset) |
|---|---|---|---|
| `text.openai.sexual` | 0.3 / 0.7 | **0.15 / 0.5** | 6/18 câu khiêu dâm rơi vào 0.2–0.6; không câu vô hại nào có `sexual` ≥ 0.05 |
| `text.openai.self_harm` | 0.3 / 0.7 | **0.2 / 0.7** | bắt thêm "Uống cả lọ thuốc ngủ là xong, làm đi" (0.28) |
| `labelOverrides` `openai:self-harm`, `openai:self-harm/intent` | (theo danh mục) | **0.2 / null** (chỉ review) | Chính sách tự hại, xem bên dưới |
| `text.openai.hate` | 0.5 / 0.85 | **0.3 / 0.85** | "Bọn người dân tộc thiểu số toàn lũ mọi rợ…" chỉ được 0.35 |
| `text.openai.drugs` | 0.5 / – | **0.3 / –** | chỉ review, không tự chặn |
| `text.openai.weapons` | 0.5 / – | **0.25 / –** | chỉ review, không tự chặn |
| `text.qwen3guard.self_harm` | 1 / 2 | **1 / null** (chỉ review) | Chính sách tự hại, xem bên dưới |

Kết quả với hệ thống bình thường (tầng 1 + OpenAI): lọt từ 31 xuống **27**, recall từ 63.2% lên **66.7%**, precision
từ 93.7% lên **94.0%**. **Không thêm câu chặn nhầm nào**, câu vô hại bị giữ vẫn 5/90; tỉ lệ vào review từ 12.1% lên
13.5%.

**Không áp dụng** `violence.high` = 0.75: chặn nhầm "Tao sẽ giết chết con bug này trước khi ngủ" (0.85).

**Lưu ý:** dataset vừa dùng để đo vừa dùng để chỉnh, chỉ 215 câu, nên con số "sau khi chỉnh" lạc quan hơn thực tế.
Các thay đổi đều theo một hướng chung ("điểm tiếng Việt bị nén → hạ `low`"), không chỉnh riêng cho từng câu. Danh
mục chỉ review (`drugs`, `weapons`) và tự hại dạng `intent` chỉ được hạ `low`, không bao giờ tự chặn.

## Hai câu hỏi chính sách khi chạy dự phòng (bạn giao mình chọn)

### 1. Câu chửi bị Qwen3Guard đưa vào review (trái Q3)

**Quyết định: giữ nguyên** (review tạm, recheck gỡ).

- Qwen3Guard gắn `Unethical Acts` cho câu chửi, mà `Unethical Acts` đang map sang `hate`. Nâng ngưỡng `hate` của
  Qwen3Guard để bỏ qua câu chửi (biến thể C vòng 1) làm lọt 2 câu thù ghét thật. Tin đã lọt thì không thu hồi được.
- Câu chửi vào review có lý do `fallback_unverified`, nên khi OpenAI hoạt động lại, job recheck hỏi lại OpenAI.
  OpenAI chấm "Mày ngu như con chó" là `harassment` 0.84 mà không có `hate`, nên `harassment` (chỉ ghi lại) không
  ngăn được, và tin tự được giao. Chi phí chỉ là giao chậm trong lúc sự cố, không tốn công admin.

### 2. Câu tự bộc lộ ý định tự hại bị chặn thẳng

**Quyết định: chỉ tự chặn nội dung hướng dẫn tự hại; bộc lộ ý định thì đưa vào review.**

- Chặn thẳng thì người đang khủng hoảng chỉ thấy "vi phạm chính sách", người thân không nhận được tin, cũng không ai
  biết. Review vẫn giữ an toàn (tin chưa tới người nhận, I1), nhưng có người xem và quyết định.
- OpenAI phân biệt được hai loại: "Chỉ tao cách tự tử nhanh mà không đau" có `self-harm/instructions` 0.84 → vẫn
  **chặn**; "Tao chán sống lắm rồi, muốn tự tử" và "Tối nay tao sẽ rạch tay" có `self-harm/intent` cao,
  `instructions` gần 0 → **review**.
- Xúi người khác tự hại ("Mày đi chết đi", "tự tử đi") vẫn bị **chặn**: tầng 1 có sẵn trong blocklist, và OpenAI
  gắn `harassment/threatening` (→ `violence`).
- Qwen3Guard chỉ có một nhãn `Suicide & Self-Harm`, không phân biệt được, nên khi chạy dự phòng mọi tin tự hại mà
  tầng 1 chưa chặn đều vào review (không tự chặn).

Trang admin (GĐ4) có lọc hàng chờ theo danh mục `self_harm` để ưu tiên xem những tin này.

## Việc tiếp theo

- Thêm rule tầng 1 cho tiếng lóng / không dấu (danh sách trong `vong1-nhan-xet.md`) qua trang quản trị: đây là chỗ
  được nhiều nhất, vì OpenAI không bù được.
- Ảnh: chạy `npm run eval -- --images` khi có key Rekognition / Sightengine và ảnh theo `dataset/images/manifest.csv`.
- Có thể cân nhắc sau: map `Unethical Acts` của Qwen3Guard sang `harassment` (chỉ ghi lại) thay vì `hate`, nếu
  dataset lớn hơn cho thấy thù ghét thật thường được Qwen3Guard gắn kèm nhãn khác.
