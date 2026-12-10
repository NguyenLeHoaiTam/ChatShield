# Load test ChatShield (GĐ6)

Kế hoạch ở [DESIGN 18](DESIGN.md#18-kế-hoạch-demo-khả-năng-scale), chỗ làm khác kế hoạch ở
[DESIGN 24, GĐ6](DESIGN.md#gđ6-10122026). Bảng số liệu đầy đủ của từng kịch bản (cũng là bản xem dạng bảng của mọi
biểu đồ dưới đây): [loadtest/results.md](loadtest/results.md). Số liệu gốc: [loadtest/data/](loadtest/data/).

## Tóm tắt

18 lượt đo trên một laptop, provider giả lập (MockProvider 300 ± 100 ms), không gọi API thật nào.

- **Scale gần tuyến tính theo số worker:** 66 → 131 → 261 → 476 khung/giây với 1 → 2 → 4 → 8 worker-frame (89–99%
  lý thuyết). 10.000 video × 10 khung = 100.000 lần gọi provider xong trong 205 giây.
- **Trần thật là quota của provider, không phải số máy:** giới hạn 50 lần gọi/giây thì 1 hay 8 worker đều đúng 50
  khung/giây, việc dồn vào hàng chờ chứ không lỗi.
- **Text không bị video làm chậm** khi hệ thống đã ổn định: p95 400–460 ms trong lúc hàng chờ có gần 9.000 khung,
  bằng lúc rảnh (400 ms). Riêng ~10 giây đầu, khi 300 người cùng gửi video, text chờ 2–4 giây.
- **Tầng 1 bằng hash cắt 95,9% lần gọi provider** khi một video bị gửi lại hàng loạt (3.000 lần gửi, 50 file).
- **Sự cố:** provider chính sập thì chuyển sang dự phòng trong vài giây, không mất khung nào (S5). Cả hai sập thì
  360 / 360 tin vào hàng duyệt, không tin nào lọt (S6, fail-closed). `docker kill` một worker giữa chừng: 0 tin mất,
  0 tin trùng (S7). Provider text sập 3 phút: hàng chờ phình lên rồi tự rút về 0, không cần admin (S9).
- **3 instance API, 2.000 socket:** 3.000 / 3.000 tin tới đúng người, đúng một lần (S8).
- **Trong cả 18 lượt (~38.000 tin được duyệt): 0 tin tới người nhận khi chưa duyệt, 0 tin giao 2 lần, 0 tin mất.**

Load test cũng tìm ra hai vấn đề:

- Lỗi 502 do nginx và Node lệch thời gian giữ kết nối keep-alive. Đã sửa.
- Storage ghi xuống cùng đĩa với MongoDB và Redis làm cả hệ thống chỉ còn 65 khung/giây. Load test vì vậy để storage
  trong RAM.

Còn ba điểm yếu chưa sửa, ghi ở [mục 9](#9-lỗi-và-điểm-yếu-tìm-ra-nhờ-load-test).

## 1. Cách đo

### Môi trường

| | |
|---|---|
| Máy | một laptop Windows 11, Docker Desktop (WSL2) được cấp 20 CPU, ~12 GB RAM |
| Stack | project Docker riêng `chatshield-lt`: nginx, 2–3 instance API, worker theo vai trò (`worker-text`, `worker-image`, `worker-video` × 4, `worker-frame` × 1–8), MongoDB 8, Redis 7, RustFS 1.0.7. Cổng 18080 / 27018 / 6380 / 19000, không đụng stack dev |
| Provider | **MockProvider** cho mọi tầng 2: trả lời sau 300 ± 100 ms, đọc marker trong text / tên file để chặn hoặc đẩy sang duyệt. Không gọi API thật nào |
| Storage | RustFS trên tmpfs (RAM). Lý do ở [mục 4](#4-nút-thắt-tìm-ra-storage-chung-đĩa) |
| Video | "video tổng hợp": file MP4 thật 1 giây (mỗi lần gửi nối 16 byte ngẫu nhiên nên SHA-256 khác nhau), worker thay bước ffprobe / ffmpeg bằng 10 khung JPEG 320×240 dựng sẵn và khác nhau. Mọi bước còn lại của prepare chạy thật: tải file, SHA-256, tầng 1, dHash, upload khung, tạo flow. S1b đo riêng ffmpeg thật |
| Cấu hình mặc định | `CONCURRENCY_FRAME` = 20 job / worker-frame, `CONCURRENCY_VIDEO` = 8 / worker-video, `CONCURRENCY_TEXT` = 50 |

### Producer: gửi như người dùng thật

`backend/scripts/loadtest/producer.js` chạy trên máy host:

1. Tạo user (ghi thẳng vào Mongo) và phòng 1-1 (qua REST), mở một socket cho mỗi user.
2. Text: `send_message` qua socket theo lịch cố định (vd 5 tin/giây).
3. Video: `POST /media/presign` → POST file thẳng lên storage → `send_message`. Mỗi người giữ tối đa 3 video đang
   chờ kiểm duyệt (giới hạn `pendingPerUser` của server), xong cái nào gửi tiếp cái đó. Bị `SYSTEM_BUSY` /
   `TOO_MANY_PENDING` / `RATE_LIMITED` thì chờ rồi gửi lại như client thật.
4. Nghe `message_status` ở người gửi (độ trễ gửi → có kết quả) và `new_message` ở người nhận.

10% video mang marker `block-violence@k` (khung thứ k vi phạm) để có cả tin bị chặn và dừng sớm.

### Bất biến kiểm ở phía người nhận

Mọi kịch bản đều đếm, theo `_id` của tin mà người nhận thấy:

| Kiểm | Bất biến |
|---|---|
| tin tới người nhận mà trạng thái cuối không phải `approved` | I1: người nhận chỉ thấy tin đã duyệt |
| tin tới người nhận 2 lần | I5: không giao trùng |
| tin `approved` mà người nhận không thấy | không mất tin |

### Số liệu phía server

`monitor.js` ghi mỗi giây: độ dài từng queue BullMQ (chờ / đang chạy), số lần gọi provider (chính / dự phòng /
lỗi), số tin theo trạng thái, số tin chờ hậu kiểm, số breaker đang mở. Khi lượt đo xong, `run.js` đọc thêm từ
MongoDB: thời gian từ lúc tạo tin tới lúc có quyết định, thống kê khung của từng video, và từ BullMQ: thời gian
từng bước của prepare.

"Khung / giây ổn định" = số lần gọi provider cho khung, trung bình trên 80% giữa của khoảng thời gian có gọi
(bỏ 10% đầu đang tăng tốc và 10% cuối đang cạn).

## 2. Throughput khung hình theo số worker: S1 và S2

![Số khung hình kiểm duyệt mỗi giây theo số worker-frame, S1 và S2](loadtest/throughput.svg)

**S1** (không giới hạn TPS): mỗi mức 2.000 video × 10 khung = 20.000 lần gọi provider, kèm 5 tin text mỗi giây.
Lượt cuối 10.000 video với 8 worker. Lý thuyết của một worker = 20 job song song / 0,3 giây ≈ 66,7 khung/giây.

| worker-frame | khung/giây ổn định | lý thuyết | đạt | từ tin đầu tới quyết định cuối | video: gửi → kết quả (p50) |
|---:|---:|---:|---:|---:|---:|
| 1 | 65,7 | 66,7 | 99% | 307,7 s | 136,6 s |
| 2 | 131,3 | 133,3 | 98% | 155,4 s | 68,3 s |
| 4 | 260,6 | 266,7 | 98% | 79,6 s | 34,1 s |
| 8 | 476,3 | 533,3 | 89% | 46,6 s | 17,9 s |
| 8, **10.000 video** | 498,9 | 533,3 | 94% | 205,1 s | 18,0 s |

- **Tăng gần tuyến tính tới 8 worker.** Gấp đôi worker thì gần gấp đôi khung/giây và thời gian xử lý giảm một
  nửa. Kiến trúc queue (BullMQ + FlowProducer, mỗi khung là một job) không có điểm nghẽn chung ở quy mô này.
- **10.000 video × 10 khung = 100.000 lần gọi xong trong 205 giây**, không tin nào lỗi, mất hay giao trùng.
- Ở 8 worker, lượt 2.000 video chỉ dài 47 giây nên phần tăng tốc / cạn chiếm tỉ lệ lớn, và bước prepare bắt đầu
  tranh CPU (prepare p50 tăng từ 41 ms ở 1 worker lên 594 ms ở 8 worker, chủ yếu ở bước dHash và upload khung). Hàng
  chờ mod-frame ở lượt này chỉ đỉnh 617 khung, tức worker-frame có lúc phải chờ prepare. Lượt 10.000 video giữ được
  hàng chờ khung đầy (đỉnh 8.357) nên đạt 94%.
- **Dừng sớm gần như không tiết kiệm gì** (2 / 20.000 khung ở lượt 1 worker). 10 khung của một video vào queue cùng
  lúc, nằm liền nhau, và được 20 job song song lấy gần như cùng lúc: khi khung vi phạm trả kết quả thì các khung
  còn lại đã gọi provider xong. Dừng sớm chỉ có ích với video dài (60 khung) hoặc khi khung bị giới hạn TPS và trải
  ra theo thời gian. Muốn tiết kiệm hơn thì phải kiểm vài khung trước rồi mới đẩy phần còn lại (đổi chi phí lấy độ
  trễ), chưa làm.
- Bỏ khung gần trùng (dHash) không bỏ khung nào ở đây vì khung tổng hợp được dựng để khác nhau; S1b dùng video thật.

![Số khung hình đang chờ trong queue mod-frame theo thời gian, S1](loadtest/s1-backlog.svg)

**S2** (như S1 nhưng `FRAME_TPS = 50`, giả lập quota Rekognition): mỗi mức 600 video × 10 khung = 6.000 lần gọi.

| worker-frame | 1 | 2 | 4 | 8 |
|---|---:|---:|---:|---:|
| khung/giây ổn định | 49,9 | 50,2 | 50,2 | 49,8 |
| từ tin đầu tới quyết định cuối | 120,6 s | 119,8 s | 119,6 s | 119,6 s |

- **Đúng như kỳ vọng: đi ngang ở 50 khung/giây, thêm worker không giúp gì.** Limiter của BullMQ là giới hạn chung
  cho cả queue (lưu trong Redis), nên 8 worker cộng lại vẫn chỉ được 50 lần gọi mỗi giây, không vượt quota dù
  scale bao nhiêu.
- Đây là thông điệp chính của mục 18: **nút thắt thật là quota của provider, không phải số máy.** Cùng 10.000 video
  × 10 khung như lượt S1 đầy đủ: không giới hạn thì 205 giây với 8 worker, có quota 50 TPS thì tối thiểu
  100.000 / 50 = 2.000 giây (~33 phút) dù chạy bao nhiêu worker. Với video thật 30 giây (mục 18.1) con số là ~70
  phút. Muốn nhanh hơn chỉ có cách xin tăng quota, hoặc giảm số lần gọi: tầng 1 bằng hash (S4), bỏ khung gần trùng,
  lấy ít khung hơn.
- Khi bị giới hạn, việc dồn vào hàng chờ (đỉnh ~5.500 khung) chứ không lỗi: không tin nào `error`, không khung nào
  bị bỏ, video chỉ chờ lâu hơn (gửi → kết quả p50 ~59 giây).
- Dừng sớm cũng không tiết kiệm được khung nào ở đây: với 50 khung/giây, 10 khung của một video vẫn được lấy trong
  0,2 giây, trước khi khung đầu tiên có kết quả (~0,3 giây).

## 3. Text không bị video làm chậm: S3

DESIGN 18 kỳ vọng độ trễ text "gần như không đổi so với lúc hệ thống rảnh (queue tách riêng)". Text gửi đều 5 tin
mỗi giây trong mọi lượt S1; lượt `S3-idle` gửi 300 tin khi hệ thống không có việc gì khác.

![Độ trễ text p95 theo thời gian: lúc rảnh và lúc đang kiểm video với 8 worker-frame](loadtest/text-latency.svg)

| Lượt | tin | p50 | p95 cả lượt | **p95 sau 15 giây đầu** | max |
|---|---:|---:|---:|---:|---:|
| S3: rảnh | 300 | 312 ms | 398 ms | **400 ms** | 416 ms |
| S1: 1 worker-frame | 1.538 | 313 ms | 406 ms | **401 ms** | 2.284 ms |
| S1: 2 worker-frame | 776 | 316 ms | 480 ms | **401 ms** | 2.042 ms |
| S1: 4 worker-frame | 398 | 323 ms | 1.787 ms | **406 ms** | 2.432 ms |
| S1: 8 worker-frame | 232 | 384 ms | 2.916 ms | **461 ms** | 4.152 ms |
| S1: 8 worker-frame, 10.000 video | 1.025 | 355 ms | 1.423 ms | **448 ms** | 4.025 ms |

- **Ở trạng thái ổn định, kỳ vọng đúng.** Hàng chờ có tới gần 9.000 khung mà p95 của text vẫn 400–460 ms, gần như
  bằng lúc rảnh (400 ms; phần lớn là 300 ± 100 ms của Mock). Text đi queue `mod-text` và worker riêng nên không xếp
  sau video.
- **Nhưng có một đợt dồn lúc bắt đầu.** Trong ~10 giây đầu, 300 người cùng xin presign, upload và gửi 900 video;
  text gửi lúc đó chờ tới 2–4 giây. Phía server (tạo tin → quyết định) cũng thấy: p95 1.775 ms ở lượt 8 worker, nên
  không chỉ do producer bận. Phần chung bị dồn là API (presign, ghi tin), MongoDB và Redis, không phải queue. Lượt
  càng ngắn thì đợt dồn chiếm tỉ lệ càng lớn trong p95 cả lượt, vì vậy p95 cả lượt tăng theo số worker còn p95 sau
  15 giây thì không.
- Hướng giảm nếu cần: rate limit presign theo người dùng thấp hơn khi hệ thống đang bận (hiện 20 lần / phút), hoặc
  tách instance API cho upload khỏi instance phục vụ chat.

## 4. Nút thắt tìm ra: storage chung đĩa

Lần chạy S1 đầu tiên dừng ở ~200 khung/giây dù tăng worker-frame, và tăng `worker-video` lên 4 × 16 job còn làm chậm
hơn (~10 video/giây). Đo thời gian từng bước của prepare cho thấy gần hết thời gian nằm ở bước upload khung lên storage
(p50 2,3 giây cho 10 khung 12 KB). Vì vậy runner có thêm S0 (đo riêng storage) và một lượt S1 đối chứng với storage
ghi xuống đĩa.

![Khung hình kiểm duyệt mỗi giây với 8 worker-frame: storage trong RAM và trên đĩa](loadtest/s1-storage.svg)

| S1, 8 worker-frame, 2.000 video | storage trong RAM | storage trên đĩa |
|---|---:|---:|
| khung/giây ổn định | **476,3** | **65,5** |
| từ tin đầu tới quyết định cuối | 46,6 s | 270,4 s |
| prepare p50 | 594 ms | 4.770 ms |
| trong đó upload 10 khung, p50 | 160 ms | 4.713 ms |
| video: gửi → kết quả p50 | 17,9 s | 110,4 s |
| text: p95 sau 15 giây đầu | 461 ms | 404 ms |

S0 gọi thẳng storage, 600 thao tác mỗi mức, object 12 KB, khi không có gì khác chạy:

| yêu cầu song song | PUT/giây, RAM | PUT/giây, đĩa | GET/giây, RAM | GET/giây, đĩa |
|---:|---:|---:|---:|---:|
| 1 | 273 | 143 | 382 | 323 |
| 8 | 1.040 | 622 | 904 | 1.008 |
| 32 | 988 | 1.043 | 1.066 | 1.007 |
| 128 | 1.064 | 857 | 1.103 | 932 |

- **Lúc rảnh, đĩa không chậm.** S0 trên đĩa vẫn được 600–1.000 PUT/giây, và 20.000 PUT liên tục một mình vẫn giữ
  ~1.000–1.200 PUT/giây.
- **Khi chạy chung với cả hệ thống thì sụp.** Cùng phép đo PUT chạy trong lúc S1 đang chạy chỉ còn ~50 PUT/giây. Lượt
  S1 trên đĩa được 150–180 khung/giây trong ~30 giây đầu rồi rơi xuống ~65 và nằm đó tới hết lượt (65 khung/giây ≈ 6,5
  video × 12 PUT ≈ 80 PUT/giây).
- Nguyên nhân: RustFS fsync từng object, và nó dùng chung một đĩa ảo WSL2 với journal của MongoDB và AOF của Redis.
  Mỗi khung 12 KB là một lần fsync, tranh nhau với mọi lần ghi khác. Việc tốc độ rơi sau ~30 giây giống bộ đệm ghi của
  đĩa ảo bị đầy; điểm này chưa xác minh.
- Text gần như không đổi (p95 404 ms), vì text không đi qua storage.

Load test vì vậy để storage trên **tmpfs** (trong RAM), để đo đúng phần cần đo: queue, worker, provider. Lượt đĩa
được giữ lại làm đối chứng (`--disk-storage`). Storage trong RAM chỉ dùng cho load test, vì dữ liệu mất khi container
dừng.

Với triển khai thật, storage là một tầng phải tính riêng. Ở 8 worker-frame, kể cả khi storage trong RAM, mỗi giây cần
~48 video × (12 PUT + 11 GET) ≈ 1.100 thao tác. Con số này đã cùng bậc với trần S0 (~1.000 PUT hoặc GET mỗi giây; S0 đo
PUT và GET riêng), và upload khung p50 đã lên 160 ms. Trên máy này, thêm worker-frame nữa thì storage sẽ là nút thắt kế
tiếp. Hai hướng:

- Dùng Amazon S3: AWS công bố tối thiểu 3.500 PUT và 5.500 GET mỗi giây cho mỗi prefix.
- Tự host storage trên đĩa riêng, nhiều node.

## 5. Tầng 1 bằng hash cắt việc: S4

3.000 lần gửi video nhưng chỉ có 50 file khác nhau (mỗi file 10 khung), từ 150 cặp người dùng, 4 worker-frame. Kịch
bản này giả lập một video bị chuyển tiếp hàng loạt.

| | |
|---|---:|
| kết cục | 3.000 approved, 0 lỗi |
| video kiểm đầy đủ (prepare + gọi provider) | 122 |
| tin trúng hash tầng 1 (dùng lại kết quả cũ, không gọi provider) | 2.878 |
| lần gọi provider cho khung | **1.220**, thay vì 30.000: **−95,9%** |
| server: tạo tin → quyết định, p50 / p95 | 814 ms / 2.283 ms |
| client: gửi → kết quả, p50 / p95 | 2.734 ms / 4.335 ms |

- **Kiểm 122 lần chứ không phải 50.** Nếu lần gửi thứ hai của một file tới lúc lần đầu còn đang kiểm, cache chưa có
  kết quả để dùng, nên file bị kiểm lại từ đầu. 3.000 lần gửi dồn trong ~16 giây, nên trung bình mỗi file bị kiểm 2,4
  lần.
  - Cách bỏ phần thừa này: cho các lần gửi cùng hash chờ kết quả của lần đang kiểm. Chưa làm.
  - Lợi ích chỉ đáng kể khi một file bị gửi rất dồn trong vài giây.
- Cache khớp theo SHA-256 của cả file, nên chỉ bắt được file giống hệt từng byte. Cùng một video bị cắt, nén lại hay
  đổi định dạng là một file khác với tầng 1.
- **Độ trễ phía client cao hơn phía server ~1,9 giây.** Phần chênh nằm trước khi tin được tạo, tức trong handler
  `send_message` của API, chứ không nằm trong pipeline kiểm duyệt. Ack của server về chậm hơn cả kết quả kiểm duyệt
  (p50 3,1 giây). Xem [mục 9](#9-lỗi-và-điểm-yếu-tìm-ra-nhờ-load-test).

## 6. Khi provider gặp sự cố: S5, S6, S7, S9

### S5: provider chính sập giữa chừng

2.500 video × 10 khung với 4 worker-frame, kèm text 5 tin/giây. Provider chính (cả ảnh và text) sập từ giây 20 tới
giây 80 (`mock:control`), provider dự phòng vẫn sống.

![Số lần gọi provider thành công mỗi giây, chính và dự phòng, S5](loadtest/s5-fallback.svg)

| Lần gọi | chính, thành công | dự phòng, thành công | chính, lỗi |
|---|---:|---:|---:|
| khung | 8.371 | 16.629 | 839 |
| text | 384 | 330 | 28 |

- **Chuyển sang dự phòng trong vài giây, không mất khung nào.** Đủ 25.000 khung được kiểm, 0 khung lỗi, 0 tin
  `error`; 2.250 video được duyệt, 250 bị chặn (đúng 10% có marker). Throughput giữ ~250 khung/giây suốt lượt.
- Lỗi của provider chính chỉ tập trung ở ~5 giây đầu sự cố (839 lần, mỗi lần đó khung được gọi lại ngay bằng dự
  phòng trong cùng job). Sau đó breaker mở (cần tối thiểu 10 lần gọi, 50% lỗi) và mọi lần gọi đi thẳng sang dự
  phòng, không phải chờ provider chính trả lỗi nữa.
- **Quay về provider chính chậm hơn lúc sự cố kết thúc tối đa 30 giây** (`BREAKER_RESET_MS`): breaker chỉ thử lại
  provider chính sau 30 giây mở. Lần thử ở giây ~55 vẫn lỗi nên mở tiếp; lần thử ở giây ~85 thành công nên đóng. Với
  provider thật, 30 giây này là chi phí gọi dự phòng thêm, đổi lại không dội liên tục vào provider đang hỏng.
- Text vẫn nhanh: p95 sau 15 giây đầu là 650 ms (lúc thường ~400 ms; phần tăng là các lần provider chính trả lỗi
  trước khi breaker mở). 330 tin text do dự phòng cho qua được giao ngay và vào hàng **hậu kiểm** (Q1c), rút về sau
  khi provider chính sống lại (xem S9).
- Với Mock, dự phòng nhanh như provider chính nên throughput không đổi. Thực tế Sightengine có quota riêng, nên
  khi sập lâu thì throughput là quota của dự phòng.

### S6: cả hai provider sập (fail-closed)

300 tin text và 60 video (600 khung) gửi trong lúc cả provider chính lẫn dự phòng đều sập.

| | |
|---|---:|
| kết cục | **360 / 360 vào `review`**, 0 approved, 0 tới người nhận |
| lần gọi provider, đều lỗi | khung 114, text 38 |
| khung lỗi | 600 / 600 |
| gửi → kết quả p50, text / video | 6,1 s / 7,1 s |

- **Đúng bất biến I2 (fail-closed).** Không kiểm được thì không giao: tin chờ admin duyệt, hoặc chờ đợt recheck khi
  provider sống lại. Không tin nào tới người nhận.
- **Breaker cắt gần hết các lần gọi vô ích.**
  - Không có breaker, mỗi job thử 3 lượt, mỗi lượt gọi cả hai provider: 600 khung × 3 × 2 = 3.600 lần gọi khung, và
    300 × 3 × 2 = 1.800 lần gọi text.
  - Thực tế chỉ có 114 và 38, vì sau khoảng 10 lần lỗi (ngưỡng breaker) mỗi worker ngừng gọi provider đó.
- **~6 giây là thời gian của 3 lượt thử với backoff mũ** (chờ 2 s rồi 4 s, `JOB_BACKOFF_MS` = 2.000). Tin chỉ vào
  `review` sau lượt cuối.
  - Cái giá: người gửi thấy "đang chờ duyệt" sau ~6 giây.
  - Cái được: một trục trặc vài giây của provider không đẩy tin nào vào hàng duyệt.

### S7: một worker-frame chết giữa chừng

2.000 video với 4 worker-frame; ở giây 25, `docker kill` một container worker-frame (chết đột ngột, không kịp trả
job), container không được khởi động lại.

| | |
|---|---:|
| khung được kiểm | 19.998 (+ 2 bỏ qua nhờ dừng sớm) / 20.000 |
| khung lỗi | 0 |
| tin giao 2 lần / tin được duyệt mà không tới / tin tới khi chưa duyệt | **0 / 0 / 0** |
| khung/giây trước → sau khi kill | ~260 → ~200 |
| video: gửi → kết quả p95 / chậm nhất | 45,3 s / 82,4 s |

- **0 tin mất, 0 tin giao trùng, đúng kỳ vọng.** 20 job khung mà worker chết đang giữ nằm lại trong trạng thái
  `active` cho tới khi khoá hết hạn (`BULL_LOCK_MS` 30 giây) và lượt quét job treo kế tiếp (`BULL_STALLED_MS` 30
  giây) trả chúng về hàng chờ cho worker khác làm. Vì vậy video chậm nhất mất 82 giây, gần gấp đôi p95: đó là các
  video có khung nằm trong tay worker đã chết.
- Kết quả của một khung có ghi hai lần cũng không giao tin hai lần: quyết định cuối của video là cập nhật có điều
  kiện (`moderation.status: 'pending'` + đúng `attempt`), và việc giao tin đi sau quyết định đó.
- 3 worker còn lại tiếp tục bình thường; throughput giảm khoảng một phần tư, đúng phần của worker đã chết.

### S9: provider text chính sập 3 phút rồi sống lại

Text đều 5 tin/giây trong 6 phút; provider text chính sập từ giây 60 tới giây 240. 30% số tin có từ trong
watchlist ("tối qua tao **bắn** rank cả đêm", "mai **đánh** cầu lông không mày"…): với những tin này, dự phòng nói
"an toàn" chưa đủ, phải chờ provider chính (DESIGN 9.4.4). `RECHECK_EVERY_MS` = 20 giây.

![Số tin chờ duyệt và chờ hậu kiểm khi provider text chính sập, S9](loadtest/s9-review.svg)

| | |
|---|---:|
| tin gửi | 1.801 |
| kết cục | **1.801 approved**, 0 blocked, 0 error |
| tin có từ watchlist vào `review` rồi được tự duyệt (review → approved) | 171 |
| tin thường do dự phòng cho qua, giao ngay rồi hậu kiểm | 742 (hậu kiểm: 742 sạch, 0 gắn cờ) |
| người gửi có kết quả: p95 | 409 ms |
| hàng chờ rút hết (review = 0, chờ hậu kiểm = 0) | giây 391, tức 151 giây sau khi provider sống lại |

- **Đúng kỳ vọng: hàng chờ phình lên trong lúc sự cố rồi tự rút về 0, không cần admin.** Tin thường không bị chặn
  lại: dự phòng cho qua, người nhận thấy ngay, provider chính kiểm lại sau. Tin có từ nhạy cảm thì chờ, và được tự
  duyệt khi provider chính trả lời.
- Người gửi luôn có kết quả nhanh (p95 409 ms) vì `review` cũng là một kết quả; nhưng với 171 tin watchlist, người
  nhận phải chờ tới khi provider chính sống lại (gửi → người nhận p95 111 giây, lâu nhất 327 giây).
- Rút theo từng đợt: ~10 giây sau khi provider sống lại breaker đóng; đợt recheck kế tiếp (giây ~268) duyệt 165 /
  171 tin review; hậu kiểm mỗi đợt 200 tin (`RECHECK_BATCH`), 20 giây một đợt: 742 → 542 → 342 → 142 → 30.
- **Một đuôi dài 2 phút đáng sửa:** 6 tin review và 30 tin hậu kiểm gửi trong ~10 giây đầu sự cố chỉ được xử lý ở
  giây 389–391. Chúng được đẩy đi kiểm lại *trước khi* breaker kịp báo mở lên Redis, job đó gặp provider chính đang
  sập, và tin bị khoá không đẩy lại trong `REQUEUE_AFTER_MS` = 5 phút. Cách sửa: job recheck / hậu kiểm gặp lỗi
  provider thì xoá mốc `queuedAt` để đợt sau đẩy lại ngay. Chưa sửa (ghi ở DESIGN 24, GĐ6).

## 7. Nhiều instance API, nhiều socket: S8

3 instance API sau nginx (round-robin, không sticky), 1.000 cặp người dùng = **2.000 socket** rải đều trên 3 instance.
Mỗi người gửi "đang nhập…" một lần, rồi 3.000 tin text với tốc độ 100 tin/giây.

| | |
|---|---:|
| tin tới đúng người nhận | **3.000 / 3.000**, 0 giao trùng, 0 mất |
| "đang nhập…" tới người nhận | 1.000 / 1.000 |
| gửi → người nhận: p50 / p95 / max | 314 / 402 / 429 ms |

- Người gửi và người nhận thường nằm ở hai instance khác nhau; tin vẫn tới đúng người, đúng một lần, nhờ
  redis-adapter (API) và redis-emitter (worker phát `new_message` thẳng vào phòng của người nhận).
- 100 tin/giây không làm tăng độ trễ (p95 402 ms ≈ lúc rảnh): `CONCURRENCY_TEXT` = 50 job / 0,3 giây ≈ 166 tin/giây
  cho một worker-text, còn dư.

## 8. Chi phí thật của bước prepare: S1b

200 video **thật**, 10 giây, 640×360, H.264 (mỗi file ~180 KB, sinh bằng ffmpeg: mỗi giây một ảnh nhiễu khác nhau,
10 hình/giây), ffmpeg chạy thật;
1 `worker-video` × 2 job, 4 worker-frame.

| | |
|---|---:|
| prepare p50 / p95 | 145 / 196 ms |
| trong đó cắt khung (ffmpeg) p50 | 83 ms |
| khung cắt ra / bỏ do gần trùng / gọi provider | 2.200 / 200 / 2.000 |
| khung/giây | 135,3 |

- Một `worker-video` với 2 job nuôi được ~135 khung/giây, tức ~2 worker-frame. Ở lượt này prepare là nút thắt (hàng
  chờ mod-video đỉnh 190, hàng chờ khung luôn 0), ngược với S1.
- Mỗi video cắt 11 khung (1 khung/giây + khung cuối); dHash bỏ 200 khung, đúng bằng khung cuối trùng khung giây
  thứ 10. Mỗi giây của video mẫu là một ảnh khác hẳn nên không có cảnh tĩnh để bỏ; video thật quay cảnh ít thay đổi
  sẽ bỏ nhiều hơn (mục 18.1 giả định 30%).
- **Video mẫu dễ giải mã hơn video thật:** 9 / 10 hình mỗi giây giống hệt hình trước, preset `ultrafast`, bitrate thấp. Video quay bằng điện thoại 1080p sẽ tốn hơn
  nhiều; khi đó số `worker-video` phải tính theo CPU, và `FRAME_BACKLOG_MAX` (hoãn prepare khi hàng chờ khung quá dài)
  giữ cho tầng khung không bị dồn.

## 9. Lỗi và điểm yếu tìm ra nhờ load test

| | Hiện tượng | Nguyên nhân | Xử lý |
|---|---|---|---|
| **Lỗi 502 khi xin presign** | 1–112 lần `POST /media/presign` lỗi 502 mỗi lượt S1, thành từng loạt | Node đóng kết nối keep-alive rảnh sau 5 giây (mặc định), nginx giữ 60 giây. nginx gửi request vào đúng kết nối Node vừa đóng → "Connection reset by peer"; nginx không thử lại POST và còn tạm loại instance đó 10 giây | **Đã sửa:** Node `keepAliveTimeout` 65 giây, nginx `keepalive_timeout 30s` (nginx luôn đóng trước). Lượt chạy lại S4 sau khi sửa: 0 lỗi |
| **Storage chung đĩa** | S1 dừng ở ~65 khung/giây dù 8 worker | RustFS fsync từng object trên cùng đĩa ảo với MongoDB và Redis (mục 4) | Load test để storage trong RAM. Triển khai thật: S3, hoặc storage tự host trên đĩa riêng |
| **Đuôi 5 phút của recheck** | tin vào review ở những giây đầu sự cố được xử lý muộn hơn các tin khác ~2 phút (S9) | job recheck / hậu kiểm gặp provider chính đang sập; tin bị khoá đẩy lại 5 phút | Chưa sửa. Cách sửa ở S9 |
| **Đợt dồn lúc nhiều người cùng gửi video** | text gửi trong ~10 giây đầu chờ 2–4 giây (S3); ack của `send_message` cho video p50 2,5 giây ở đầu lượt S1 8 worker, 3,1 giây suốt S4 (~190 lần gửi/giây), trong khi text lúc ổn định chỉ 6–28 ms | Mỗi tin video, handler chạy tuần tự ~8 thao tác MongoDB / Redis / storage (kiểm phòng, tìm tin trùng, đọc phiếu, HEAD file, đếm media đang chờ, đếm hàng chờ video, giữ phiếu, ghi tin + đẩy job), cùng lúc với presign và upload. Một phần có thể do chính producer bận (chung máy). Chưa đo tách từng bước | Chưa xử lý. Bước đầu: đo từng bước của handler như đã làm với prepare. Hướng giảm ở mục 3 |
| **Kiểm trùng file đang được kiểm** | 50 file khác nhau bị kiểm 122 lần (S4) | cache hash chỉ có kết quả khi lần kiểm đầu xong | Chưa làm: cho lần gửi cùng hash chờ kết quả của lần đang kiểm |
| **Dừng sớm ít tác dụng với video ngắn** | 2 / 20.000 khung được bỏ qua (S1) | 10 khung của một video chạy song song, xong trước khi kết quả vi phạm về | Ghi nhận; chỉ đáng làm khác nếu video dài hoặc quota rất chặt |

Thêm một điểm về **cách đo**: breaker nằm trong RAM của từng worker và còn mở ~30 giây sau sự cố. Lần chạy đầu, S7
chạy ngay sau S6 (cả hai provider sập) nên hơn nửa số khung bị fail-closed sang review dù provider đã sống lại.
Đó là hành vi đúng của hệ thống, nhưng làm sai kết quả S7; runner nay khởi động lại worker sau S6.

## 10. Giới hạn của phép đo

- **Một máy.** Worker, API, MongoDB, Redis, storage và cả producer dùng chung 20 CPU. Con số tuyệt đối là của
  laptop này, không phải năng lực production. Điều đo được là **hình dạng**: tăng theo số worker tới đâu, dừng ở
  đâu, vì sao.
- **Mock không giống provider thật hoàn toàn.** Độ trễ 300 ± 100 ms đều đặn; provider thật có đuôi dài, lỗi lẻ tẻ,
  rate limit riêng. Quota thật của Rekognition chưa xem trong tài khoản AWS, 50 TPS ở S2 là con số giả định.
- **Video tổng hợp** bỏ qua ffmpeg. S1b cho thấy chi phí thật của bước này; với video thật, số `worker-video` phải
  tính theo CPU chứ không theo I/O.
- **Storage trong RAM** chỉ hợp cho load test (mục 4).
- **Producer chung máy.** Đợt dồn đầu lượt (300 người cùng gửi 900 video) có phần do chính process producer bận;
  độ trễ server (tạo tin → quyết định) trong results.md tách được phần này.

## 11. Chạy lại

```bash
cd backend
npm run loadtest -- S1 --quick --build      # lần đầu: build image backend, thử nhanh (số lượng / 10)
npm run loadtest -- all --full              # S0, S3, S1 (+ 10.000 video), S2, S4–S9, S1b: khoảng 1,5 giờ
npm run loadtest -- S0 S1 --steps=8 --disk-storage   # đối chứng storage trên đĩa
npm run loadtest:report -- scripts/loadtest/out/<lần chạy> [<lần chạy khác> …]
npm run loadtest -- --down                  # tắt và xoá stack load test (kể cả volume)
```

Mỗi lần chạy ghi `scripts/loadtest/out/<thời điểm>/<kịch bản>/` (`summary.json`, `samples.csv`, `messages.csv`);
thư mục này không đưa lên git. `loadtest:report` chép `summary.json` + `samples.csv` sang `docs/loadtest/data/`, sinh
lại `docs/loadtest/results.md` và các biểu đồ.
