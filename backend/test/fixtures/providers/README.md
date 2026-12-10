# Response mẫu của provider (DESIGN 9.6)

Dùng cho `test/unit/adapters.test.js`: kiểm tra phần map nhãn, đổi thang điểm và xử lý lỗi của từng adapter
mà không gọi API thật.

| File | Nguồn |
|---|---|
| `qwen3guard-*.json` | **Response thật** của container `guard` (llama.cpp server + Qwen3Guard-Gen-0.6B Q8_0 tự chuyển từ trọng số chính thức), ghi ngày 09/12/2026. Chỉ thay `id`, `created`, `system_fingerprint` và bỏ `timings` |
| `openai-*.json` | Dựng theo định dạng response của `POST /v1/moderations` trong tài liệu OpenAI (chưa có API key). Điểm số là giả định |
| `rekognition-*.json` | Dựng theo định dạng output của `DetectModerationLabels` (taxonomy 3 cấp) trong tài liệu AWS. Điểm số là giả định |
| `sightengine-*.json` | Dựng theo định dạng response của `check.json` và trang mã lỗi trong tài liệu Sightengine. Điểm số là giả định |

Khi có key: chạy một request thật, lưu response vào đây (bỏ id / thông tin tài khoản) thay cho bản dựng tay.

Mỗi file có `input` (câu gửi đi, nếu có), `response` (body thành công) hoặc `status` + `headers` + `body`
(response lỗi), và `note` mô tả tình huống.
