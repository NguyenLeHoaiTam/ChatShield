# Kết quả load test (sinh tự động)

Sinh bởi `npm run loadtest:report` (backend/scripts/loadtest/report.js) ngày 2026-12-10. Không sửa tay: chạy lại script để cập nhật. Phân tích và cách chạy: [../LOADTEST.md](../LOADTEST.md). Số liệu gốc: [data/](data/).

Cột "Phía client" đếm trạng thái cuối mà người gửi nhận qua `message_status`; `send_error` = server từ chối tin, `timeout` = không có kết quả trong 10 phút (tin mất / kẹt). "Giao 2 lần" và "tới người nhận khi chưa duyệt" đếm `new_message` phía người nhận theo `_id` (bất biến I5, I1).

### S0: trần của object storage (RustFS một node, dữ liệu trong RAM)

Thời điểm: 2026-12-10 13:38:06 UTC · đối tượng 12 KB (cỡ một khung tổng hợp) · 600 thao tác mỗi mức · gọi thẳng cổng 19000 của stack load test

| Số yêu cầu song song | PUT / giây | PUT p50 | PUT p95 | GET / giây | GET p50 | GET p95 |
|---|---:|---:|---:|---:|---:|---:|
| 1 | 273 | 3 ms | 6 ms | 382 | 2 ms | 5 ms |
| 8 | 1.040 | 7 ms | 10 ms | 904 | 8 ms | 12 ms |
| 32 | 988 | 29 ms | 60 ms | 1.066 | 29 ms | 41 ms |
| 128 | 1.064 | 124 ms | 154 ms | 1.103 | 120 ms | 149 ms |

- Mỗi video tổng hợp ở S1 tốn 12 PUT (file gốc, thumbnail, 10 khung) và 11 GET (file gốc, 10 khung).

### S0 (đối chứng): trần của object storage ghi xuống đĩa

Thời điểm: 2026-12-10 14:15:29 UTC · đối tượng 12 KB (cỡ một khung tổng hợp) · 600 thao tác mỗi mức · gọi thẳng cổng 19000 của stack load test

| Số yêu cầu song song | PUT / giây | PUT p50 | PUT p95 | GET / giây | GET p50 | GET p95 |
|---|---:|---:|---:|---:|---:|---:|
| 1 | 143 | 6 ms | 11 ms | 323 | 3 ms | 6 ms |
| 8 | 622 | 12 ms | 18 ms | 1.008 | 8 ms | 10 ms |
| 32 | 1.043 | 30 ms | 37 ms | 1.007 | 30 ms | 51 ms |
| 128 | 857 | 137 ms | 203 ms | 932 | 145 ms | 165 ms |

- Mỗi video tổng hợp ở S1 tốn 12 PUT (file gốc, thumbnail, 10 khung) và 11 GET (file gốc, 10 khung).

### S1: 1 worker-frame, không giới hạn TPS

Thời điểm: 2026-12-10 13:39:24 UTC · thời gian đo 311,6 s · 310 socket · cấu hình `{"frameWorkers":1,"videoWorkers":4,"concurrencyVideo":8,"videos":2000,"frames":10,"blockRatio":0.1,"textRate":5,"frameTps":0,"storage":"tmpfs"}`

| Phía client | approved | blocked | review | error | send_error | timeout | gửi lại |
|---|---:|---:|---:|---:|---:|---:|---:|
| 3.538 tin | 3.338 | 200 | 0 | 0 | 0 | 0 | 0 |

| Độ trễ (client) | gửi → kết quả p50 | p95 | max | p95 sau 15 s đầu | gửi → người nhận p50 | p95 |
|---|---:|---:|---:|---:|---:|---:|
| text | 313 ms | 406 ms | 2.284 ms | 401 ms | 313 ms | 406 ms |
| video | 136,6 s | 137,4 s | 139,1 s | 137,5 s | 136,6 s | 137,4 s |

| Giao tin | được duyệt | đã tới người nhận | thiếu | giao 2 lần | tới người nhận khi chưa duyệt |
|---|---:|---:|---:|---:|---:|
|  | 3.338 | 3.338 | 0 | 0 | 0 |

| Gọi provider (server) | chính, thành công | dự phòng, thành công | lỗi |
|---|---:|---:|---:|
| frame | 19.998 | 0 | 0 |
| text | 1.538 | 0 | 0 |

| Video (server) | kết quả tổng | khung cắt ra | bỏ do gần trùng | đã kiểm | bỏ qua nhờ dừng sớm | khung lỗi | tin trúng hash tầng 1 |
|---|---:|---:|---:|---:|---:|---:|---:|
|  | 2.000 | 20.000 | 0 | 19.998 | 2 | 0 | 0 |

- khung/giây ổn định **65,7** (trung bình cả lượt 65,8, 19.998 lần gọi trong 304 s)
- từ tin đầu tới quyết định cuối 307,7 s
- bước prepare p50 41 ms, p95 49 ms (1.000 job)
- trong đó (p50 / p95): tải file + SHA-256 + tầng 1 3 ms / 4 ms, cắt khung 1 ms / 1 ms, dHash bỏ khung trùng 19 ms / 23 ms, upload khung 11 ms / 15 ms, tạo job (FlowProducer) 3 ms / 4 ms
- đỉnh hàng chờ: mod-frame 8.989, mod-video 547, mod-text 0, review 0, hậu kiểm 0
- server text: tạo tin → quyết định p50 305 ms, p95 396 ms
- server video: tạo tin → quyết định p50 136,6 s, p95 137,4 s

### S1: 2 worker-frame, không giới hạn TPS

Thời điểm: 2026-12-10 13:44:43 UTC · thời gian đo 158,8 s · 310 socket · cấu hình `{"frameWorkers":2,"videoWorkers":4,"concurrencyVideo":8,"videos":2000,"frames":10,"blockRatio":0.1,"textRate":5,"frameTps":0,"storage":"tmpfs"}`

| Phía client | approved | blocked | review | error | send_error | timeout | gửi lại |
|---|---:|---:|---:|---:|---:|---:|---:|
| 2.776 tin | 2.576 | 200 | 0 | 0 | 0 | 0 | 0 |

| Độ trễ (client) | gửi → kết quả p50 | p95 | max | p95 sau 15 s đầu | gửi → người nhận p50 | p95 |
|---|---:|---:|---:|---:|---:|---:|
| text | 316 ms | 480 ms | 2.042 ms | 401 ms | 315 ms | 414 ms |
| video | 68,3 s | 68,6 s | 68,9 s | 68,6 s | 68,4 s | 68,6 s |

| Giao tin | được duyệt | đã tới người nhận | thiếu | giao 2 lần | tới người nhận khi chưa duyệt |
|---|---:|---:|---:|---:|---:|
|  | 2.576 | 2.576 | 0 | 0 | 0 |

| Gọi provider (server) | chính, thành công | dự phòng, thành công | lỗi |
|---|---:|---:|---:|
| frame | 20.000 | 0 | 0 |
| text | 776 | 0 | 0 |

| Video (server) | kết quả tổng | khung cắt ra | bỏ do gần trùng | đã kiểm | bỏ qua nhờ dừng sớm | khung lỗi | tin trúng hash tầng 1 |
|---|---:|---:|---:|---:|---:|---:|---:|
|  | 2.000 | 20.000 | 0 | 20.000 | 0 | 0 | 0 |

- khung/giây ổn định **131,3** (trung bình cả lượt 131,8, 20.000 lần gọi trong 152 s)
- từ tin đầu tới quyết định cuối 155,4 s
- bước prepare p50 43 ms, p95 454 ms (1.000 job)
- trong đó (p50 / p95): tải file + SHA-256 + tầng 1 3 ms / 25 ms, cắt khung 1 ms / 9 ms, dHash bỏ khung trùng 21 ms / 252 ms, upload khung 11 ms / 88 ms, tạo job (FlowProducer) 3 ms / 9 ms
- đỉnh hàng chờ: mod-frame 8.954, mod-video 571, mod-text 0, review 0, hậu kiểm 0
- server text: tạo tin → quyết định p50 305 ms, p95 401 ms
- server video: tạo tin → quyết định p50 68,3 s, p95 68,6 s

### S1: 4 worker-frame, không giới hạn TPS

Thời điểm: 2026-12-10 13:47:29 UTC · thời gian đo 82,7 s · 310 socket · cấu hình `{"frameWorkers":4,"videoWorkers":4,"concurrencyVideo":8,"videos":2000,"frames":10,"blockRatio":0.1,"textRate":5,"frameTps":0,"storage":"tmpfs"}`

| Phía client | approved | blocked | review | error | send_error | timeout | gửi lại |
|---|---:|---:|---:|---:|---:|---:|---:|
| 2.398 tin | 2.198 | 200 | 0 | 0 | 0 | 0 | 0 |

| Độ trễ (client) | gửi → kết quả p50 | p95 | max | p95 sau 15 s đầu | gửi → người nhận p50 | p95 |
|---|---:|---:|---:|---:|---:|---:|
| text | 323 ms | 1.787 ms | 2.432 ms | 406 ms | 325 ms | 1.828 ms |
| video | 34,1 s | 34,7 s | 35,3 s | 34,7 s | 34,1 s | 34,7 s |

| Giao tin | được duyệt | đã tới người nhận | thiếu | giao 2 lần | tới người nhận khi chưa duyệt |
|---|---:|---:|---:|---:|---:|
|  | 2.198 | 2.198 | 0 | 0 | 0 |

| Gọi provider (server) | chính, thành công | dự phòng, thành công | lỗi |
|---|---:|---:|---:|
| frame | 20.000 | 0 | 0 |
| text | 398 | 0 | 0 |

| Video (server) | kết quả tổng | khung cắt ra | bỏ do gần trùng | đã kiểm | bỏ qua nhờ dừng sớm | khung lỗi | tin trúng hash tầng 1 |
|---|---:|---:|---:|---:|---:|---:|---:|
|  | 2.000 | 20.000 | 0 | 20.000 | 0 | 0 | 0 |

- khung/giây ổn định **260,6** (trung bình cả lượt 261,8, 20.000 lần gọi trong 76 s)
- từ tin đầu tới quyết định cuối 79,6 s
- bước prepare p50 474 ms, p95 609 ms (1.000 job)
- trong đó (p50 / p95): tải file + SHA-256 + tầng 1 20 ms / 61 ms, cắt khung 5 ms / 40 ms, dHash bỏ khung trùng 229 ms / 320 ms, upload khung 95 ms / 170 ms, tạo job (FlowProducer) 9 ms / 37 ms
- đỉnh hàng chờ: mod-frame 8.880, mod-video 602, mod-text 0, review 0, hậu kiểm 0
- server text: tạo tin → quyết định p50 307 ms, p95 1.087 ms
- server video: tạo tin → quyết định p50 32,2 s, p95 34,7 s

### S1: 8 worker-frame, không giới hạn TPS

Thời điểm: 2026-12-10 13:48:59 UTC · thời gian đo 49,8 s · 310 socket · cấu hình `{"frameWorkers":8,"videoWorkers":4,"concurrencyVideo":8,"videos":2000,"frames":10,"blockRatio":0.1,"textRate":5,"frameTps":0,"storage":"tmpfs"}`

| Phía client | approved | blocked | review | error | send_error | timeout | gửi lại |
|---|---:|---:|---:|---:|---:|---:|---:|
| 2.232 tin | 2.032 | 200 | 0 | 0 | 0 | 0 | 0 |

| Độ trễ (client) | gửi → kết quả p50 | p95 | max | p95 sau 15 s đầu | gửi → người nhận p50 | p95 |
|---|---:|---:|---:|---:|---:|---:|
| text | 384 ms | 2.916 ms | 4.152 ms | 461 ms | 386 ms | 2.930 ms |
| video | 17,9 s | 20 s | 21,1 s | 18,7 s | 17,9 s | 20 s |

| Giao tin | được duyệt | đã tới người nhận | thiếu | giao 2 lần | tới người nhận khi chưa duyệt |
|---|---:|---:|---:|---:|---:|
|  | 2.032 | 2.032 | 0 | 0 | 0 |

| Gọi provider (server) | chính, thành công | dự phòng, thành công | lỗi |
|---|---:|---:|---:|
| text | 232 | 0 | 0 |
| frame | 20.000 | 0 | 0 |

| Video (server) | kết quả tổng | khung cắt ra | bỏ do gần trùng | đã kiểm | bỏ qua nhờ dừng sớm | khung lỗi | tin trúng hash tầng 1 |
|---|---:|---:|---:|---:|---:|---:|---:|
|  | 2.000 | 20.000 | 0 | 20.000 | 0 | 0 | 0 |

- khung/giây ổn định **476,3** (trung bình cả lượt 464, 20.000 lần gọi trong 43 s)
- từ tin đầu tới quyết định cuối 46,6 s
- bước prepare p50 594 ms, p95 722 ms (1.000 job)
- trong đó (p50 / p95): tải file + SHA-256 + tầng 1 47 ms / 96 ms, cắt khung 16 ms / 49 ms, dHash bỏ khung trùng 277 ms / 337 ms, upload khung 160 ms / 237 ms, tạo job (FlowProducer) 22 ms / 47 ms
- đỉnh hàng chờ: mod-frame 617, mod-video 847, mod-text 0, review 0, hậu kiểm 0
- server text: tạo tin → quyết định p50 354 ms, p95 1.775 ms
- server video: tạo tin → quyết định p50 16,2 s, p95 18,5 s

### S1 (đầy đủ): 10.000 video, 8 worker-frame

Thời điểm: 2026-12-10 13:49:56 UTC · thời gian đo 208,8 s · 310 socket · cấu hình `{"frameWorkers":8,"videoWorkers":4,"concurrencyVideo":8,"videos":10000,"frames":10,"blockRatio":0.1,"textRate":5,"frameTps":0,"storage":"tmpfs"}`

| Phía client | approved | blocked | review | error | send_error | timeout | gửi lại |
|---|---:|---:|---:|---:|---:|---:|---:|
| 11.025 tin | 10.025 | 1.000 | 0 | 0 | 0 | 0 | 0 |

| Độ trễ (client) | gửi → kết quả p50 | p95 | max | p95 sau 15 s đầu | gửi → người nhận p50 | p95 |
|---|---:|---:|---:|---:|---:|---:|
| text | 355 ms | 1.423 ms | 4.025 ms | 448 ms | 355 ms | 1.461 ms |
| video | 18 s | 18,3 s | 19,6 s | 18,2 s | 18 s | 18,3 s |

| Giao tin | được duyệt | đã tới người nhận | thiếu | giao 2 lần | tới người nhận khi chưa duyệt |
|---|---:|---:|---:|---:|---:|
|  | 10.025 | 10.025 | 0 | 0 | 0 |

| Gọi provider (server) | chính, thành công | dự phòng, thành công | lỗi |
|---|---:|---:|---:|
| text | 1.025 | 0 | 0 |
| frame | 100.000 | 0 | 0 |

| Video (server) | kết quả tổng | khung cắt ra | bỏ do gần trùng | đã kiểm | bỏ qua nhờ dừng sớm | khung lỗi | tin trúng hash tầng 1 |
|---|---:|---:|---:|---:|---:|---:|---:|
|  | 10.000 | 100.000 | 0 | 100.000 | 0 | 0 | 0 |

- khung/giây ổn định **498,9** (trung bình cả lượt 498,7, 99.995 lần gọi trong 201 s)
- từ tin đầu tới quyết định cuối 205,1 s
- bước prepare p50 561 ms, p95 653 ms (1.000 job)
- trong đó (p50 / p95): tải file + SHA-256 + tầng 1 40 ms / 91 ms, cắt khung 14 ms / 47 ms, dHash bỏ khung trùng 268 ms / 322 ms, upload khung 150 ms / 213 ms, tạo job (FlowProducer) 20 ms / 41 ms
- đỉnh hàng chờ: mod-frame 8.357, mod-video 845, mod-text 1, review 0, hậu kiểm 0
- server text: tạo tin → quyết định p50 329 ms, p95 919 ms
- server video: tạo tin → quyết định p50 17,9 s, p95 18,1 s

### S1: 8 worker-frame, không giới hạn TPS · đối chứng: storage ghi xuống đĩa

Thời điểm: 2026-12-10 14:15:38 UTC · thời gian đo 273,5 s · 310 socket · cấu hình `{"frameWorkers":8,"videoWorkers":4,"concurrencyVideo":8,"videos":2000,"frames":10,"blockRatio":0.1,"textRate":5,"frameTps":0,"storage":"disk"}`

| Phía client | approved | blocked | review | error | send_error | timeout | gửi lại |
|---|---:|---:|---:|---:|---:|---:|---:|
| 3.351 tin | 3.151 | 200 | 0 | 0 | 0 | 0 | 0 |

| Độ trễ (client) | gửi → kết quả p50 | p95 | max | p95 sau 15 s đầu | gửi → người nhận p50 | p95 |
|---|---:|---:|---:|---:|---:|---:|
| text | 320 ms | 410 ms | 1.979 ms | 404 ms | 319 ms | 410 ms |
| video | 110,4 s | 136,2 s | 138,1 s | 136,9 s | 110,5 s | 136,3 s |

| Giao tin | được duyệt | đã tới người nhận | thiếu | giao 2 lần | tới người nhận khi chưa duyệt |
|---|---:|---:|---:|---:|---:|
|  | 3.151 | 3.151 | 0 | 0 | 0 |

| Gọi provider (server) | chính, thành công | dự phòng, thành công | lỗi |
|---|---:|---:|---:|
| text | 1.351 | 0 | 0 |
| frame | 20.000 | 0 | 0 |

| Video (server) | kết quả tổng | khung cắt ra | bỏ do gần trùng | đã kiểm | bỏ qua nhờ dừng sớm | khung lỗi | tin trúng hash tầng 1 |
|---|---:|---:|---:|---:|---:|---:|---:|
|  | 2.000 | 20.000 | 0 | 20.000 | 0 | 0 | 0 |

- khung/giây ổn định **65,5** (trung bình cả lượt 75,2, 20.000 lần gọi trong 266 s)
- từ tin đầu tới quyết định cuối 270,4 s
- bước prepare p50 4.770 ms, p95 5.125 ms (1.000 job)
- trong đó (p50 / p95): tải file + SHA-256 + tầng 1 5 ms / 133 ms, cắt khung 1 ms / 2 ms, dHash bỏ khung trùng 25 ms / 58 ms, upload khung 4.713 ms / 5.030 ms, tạo job (FlowProducer) 3 ms / 6 ms
- đỉnh hàng chờ: mod-frame 10, mod-video 862, mod-text 0, review 0, hậu kiểm 0
- server text: tạo tin → quyết định p50 309 ms, p95 399 ms
- server video: tạo tin → quyết định p50 110,4 s, p95 136,2 s

### S2: 1 worker-frame, FRAME_TPS = 50

Thời điểm: 2026-12-10 13:53:37 UTC · thời gian đo 124,9 s · 300 socket · cấu hình `{"frameWorkers":1,"videos":600,"frames":10,"blockRatio":0.1,"frameTps":50,"storage":"tmpfs"}`

| Phía client | approved | blocked | review | error | send_error | timeout | gửi lại |
|---|---:|---:|---:|---:|---:|---:|---:|
| 600 tin | 538 | 62 | 0 | 0 | 0 | 0 | 0 |

| Độ trễ (client) | gửi → kết quả p50 | p95 | max | p95 sau 15 s đầu | gửi → người nhận p50 | p95 |
|---|---:|---:|---:|---:|---:|---:|
| video | 59,6 s | 113,6 s | 119,6 s | – | 60 s | 114 s |

| Giao tin | được duyệt | đã tới người nhận | thiếu | giao 2 lần | tới người nhận khi chưa duyệt |
|---|---:|---:|---:|---:|---:|
|  | 538 | 538 | 0 | 0 | 0 |

| Gọi provider (server) | chính, thành công | dự phòng, thành công | lỗi |
|---|---:|---:|---:|
| frame | 6.000 | 0 | 0 |

| Video (server) | kết quả tổng | khung cắt ra | bỏ do gần trùng | đã kiểm | bỏ qua nhờ dừng sớm | khung lỗi | tin trúng hash tầng 1 |
|---|---:|---:|---:|---:|---:|---:|---:|
|  | 600 | 6.000 | 0 | 6.000 | 0 | 0 | 0 |

- khung/giây ổn định **49,9** (trung bình cả lượt 50,1, 6.000 lần gọi trong 120 s)
- từ tin đầu tới quyết định cuối 120,6 s
- bước prepare p50 469 ms, p95 645 ms (600 job)
- trong đó (p50 / p95): tải file + SHA-256 + tầng 1 32 ms / 79 ms, cắt khung 11 ms / 44 ms, dHash bỏ khung trùng 247 ms / 310 ms, upload khung 110 ms / 203 ms, tạo job (FlowProducer) 15 ms / 41 ms
- đỉnh hàng chờ: mod-frame 5.501, mod-video 376, mod-text 0, review 0, hậu kiểm 0
- server video: tạo tin → quyết định p50 58,1 s, p95 112 s

### S2: 2 worker-frame, FRAME_TPS = 50

Thời điểm: 2026-12-10 13:55:49 UTC · thời gian đo 124,1 s · 300 socket · cấu hình `{"frameWorkers":2,"videos":600,"frames":10,"blockRatio":0.1,"frameTps":50,"storage":"tmpfs"}`

| Phía client | approved | blocked | review | error | send_error | timeout | gửi lại |
|---|---:|---:|---:|---:|---:|---:|---:|
| 600 tin | 538 | 62 | 0 | 0 | 0 | 0 | 0 |

| Độ trễ (client) | gửi → kết quả p50 | p95 | max | p95 sau 15 s đầu | gửi → người nhận p50 | p95 |
|---|---:|---:|---:|---:|---:|---:|
| video | 58,9 s | 112,7 s | 118,7 s | – | 58,9 s | 113,5 s |

| Giao tin | được duyệt | đã tới người nhận | thiếu | giao 2 lần | tới người nhận khi chưa duyệt |
|---|---:|---:|---:|---:|---:|
|  | 538 | 538 | 0 | 0 | 0 |

| Gọi provider (server) | chính, thành công | dự phòng, thành công | lỗi |
|---|---:|---:|---:|
| frame | 6.000 | 0 | 0 |

| Video (server) | kết quả tổng | khung cắt ra | bỏ do gần trùng | đã kiểm | bỏ qua nhờ dừng sớm | khung lỗi | tin trúng hash tầng 1 |
|---|---:|---:|---:|---:|---:|---:|---:|
|  | 600 | 6.000 | 0 | 6.000 | 0 | 0 | 0 |

- khung/giây ổn định **50,2** (trung bình cả lượt 50,5, 6.000 lần gọi trong 119 s)
- từ tin đầu tới quyết định cuối 119,8 s
- bước prepare p50 367 ms, p95 453 ms (600 job)
- trong đó (p50 / p95): tải file + SHA-256 + tầng 1 24 ms / 55 ms, cắt khung 8 ms / 34 ms, dHash bỏ khung trùng 190 ms / 234 ms, upload khung 83 ms / 135 ms, tạo job (FlowProducer) 10 ms / 27 ms
- đỉnh hàng chờ: mod-frame 5.560, mod-video 314, mod-text 0, review 0, hậu kiểm 0
- server video: tạo tin → quyết định p50 57,6 s, p95 111,3 s

### S2: 4 worker-frame, FRAME_TPS = 50

Thời điểm: 2026-12-10 13:58:00 UTC · thời gian đo 124,1 s · 300 socket · cấu hình `{"frameWorkers":4,"videos":600,"frames":10,"blockRatio":0.1,"frameTps":50,"storage":"tmpfs"}`

| Phía client | approved | blocked | review | error | send_error | timeout | gửi lại |
|---|---:|---:|---:|---:|---:|---:|---:|
| 600 tin | 538 | 62 | 0 | 0 | 0 | 0 | 0 |

| Độ trễ (client) | gửi → kết quả p50 | p95 | max | p95 sau 15 s đầu | gửi → người nhận p50 | p95 |
|---|---:|---:|---:|---:|---:|---:|
| video | 58,7 s | 112,5 s | 118,5 s | – | 58,7 s | 112,5 s |

| Giao tin | được duyệt | đã tới người nhận | thiếu | giao 2 lần | tới người nhận khi chưa duyệt |
|---|---:|---:|---:|---:|---:|
|  | 538 | 538 | 0 | 0 | 0 |

| Gọi provider (server) | chính, thành công | dự phòng, thành công | lỗi |
|---|---:|---:|---:|
| frame | 6.000 | 0 | 0 |

| Video (server) | kết quả tổng | khung cắt ra | bỏ do gần trùng | đã kiểm | bỏ qua nhờ dừng sớm | khung lỗi | tin trúng hash tầng 1 |
|---|---:|---:|---:|---:|---:|---:|---:|
|  | 600 | 6.000 | 0 | 6.000 | 0 | 0 | 0 |

- khung/giây ổn định **50,2** (trung bình cả lượt 50,5, 6.000 lần gọi trong 119 s)
- từ tin đầu tới quyết định cuối 119,6 s
- bước prepare p50 350 ms, p95 428 ms (600 job)
- trong đó (p50 / p95): tải file + SHA-256 + tầng 1 25 ms / 56 ms, cắt khung 8 ms / 30 ms, dHash bỏ khung trùng 185 ms / 228 ms, upload khung 75 ms / 116 ms, tạo job (FlowProducer) 9 ms / 25 ms
- đỉnh hàng chờ: mod-frame 5.550, mod-video 275, mod-text 0, review 0, hậu kiểm 0
- server video: tạo tin → quyết định p50 57,4 s, p95 110,9 s

### S2: 8 worker-frame, FRAME_TPS = 50

Thời điểm: 2026-12-10 14:00:11 UTC · thời gian đo 123,8 s · 300 socket · cấu hình `{"frameWorkers":8,"videos":600,"frames":10,"blockRatio":0.1,"frameTps":50,"storage":"tmpfs"}`

| Phía client | approved | blocked | review | error | send_error | timeout | gửi lại |
|---|---:|---:|---:|---:|---:|---:|---:|
| 600 tin | 538 | 62 | 0 | 0 | 0 | 0 | 0 |

| Độ trễ (client) | gửi → kết quả p50 | p95 | max | p95 sau 15 s đầu | gửi → người nhận p50 | p95 |
|---|---:|---:|---:|---:|---:|---:|
| video | 59,2 s | 111 s | 116,7 s | – | 60,2 s | 111,7 s |

| Giao tin | được duyệt | đã tới người nhận | thiếu | giao 2 lần | tới người nhận khi chưa duyệt |
|---|---:|---:|---:|---:|---:|
|  | 538 | 538 | 0 | 0 | 0 |

| Gọi provider (server) | chính, thành công | dự phòng, thành công | lỗi |
|---|---:|---:|---:|
| frame | 6.000 | 0 | 0 |

| Video (server) | kết quả tổng | khung cắt ra | bỏ do gần trùng | đã kiểm | bỏ qua nhờ dừng sớm | khung lỗi | tin trúng hash tầng 1 |
|---|---:|---:|---:|---:|---:|---:|---:|
|  | 600 | 6.000 | 0 | 6.000 | 0 | 0 | 0 |

- khung/giây ổn định **49,8** (trung bình cả lượt 50,1, 6.000 lần gọi trong 120 s)
- từ tin đầu tới quyết định cuối 119,6 s
- bước prepare p50 324 ms, p95 397 ms (600 job)
- trong đó (p50 / p95): tải file + SHA-256 + tầng 1 26 ms / 61 ms, cắt khung 8 ms / 33 ms, dHash bỏ khung trùng 166 ms / 220 ms, upload khung 70 ms / 123 ms, tạo job (FlowProducer) 8 ms / 21 ms
- đỉnh hàng chờ: mod-frame 5.600, mod-video 216, mod-text 0, review 0, hậu kiểm 0
- server video: tạo tin → quyết định p50 58 s, p95 110 s

### S3 (mốc): text khi hệ thống rảnh

Thời điểm: 2026-12-10 13:38:13 UTC · thời gian đo 63,4 s · 10 socket · cấu hình `{"textRate":5,"texts":300,"storage":"tmpfs"}`

| Phía client | approved | blocked | review | error | send_error | timeout | gửi lại |
|---|---:|---:|---:|---:|---:|---:|---:|
| 300 tin | 300 | 0 | 0 | 0 | 0 | 0 | 0 |

| Độ trễ (client) | gửi → kết quả p50 | p95 | max | p95 sau 15 s đầu | gửi → người nhận p50 | p95 |
|---|---:|---:|---:|---:|---:|---:|
| text | 312 ms | 398 ms | 416 ms | 400 ms | 312 ms | 398 ms |

| Giao tin | được duyệt | đã tới người nhận | thiếu | giao 2 lần | tới người nhận khi chưa duyệt |
|---|---:|---:|---:|---:|---:|
|  | 300 | 300 | 0 | 0 | 0 |

| Gọi provider (server) | chính, thành công | dự phòng, thành công | lỗi |
|---|---:|---:|---:|
| text | 300 | 0 | 0 |

- từ tin đầu tới quyết định cuối 60,2 s
- đỉnh hàng chờ: mod-frame 0, mod-video 0, mod-text 0, review 0, hậu kiểm 0
- server text: tạo tin → quyết định p50 304 ms, p95 391 ms

### S4: nhiều lần gửi, ít file khác nhau (tầng 1 bằng SHA-256)

Thời điểm: 2026-12-10 14:20:23 UTC · thời gian đo 22,2 s · 300 socket · cấu hình `{"frameWorkers":4,"sends":3000,"distinctFiles":50,"frames":10,"storage":"tmpfs"}`

| Phía client | approved | blocked | review | error | send_error | timeout | gửi lại |
|---|---:|---:|---:|---:|---:|---:|---:|
| 3.000 tin | 3.000 | 0 | 0 | 0 | 0 | 0 | 0 |

| Độ trễ (client) | gửi → kết quả p50 | p95 | max | p95 sau 15 s đầu | gửi → người nhận p50 | p95 |
|---|---:|---:|---:|---:|---:|---:|
| video | 2.734 ms | 4.335 ms | 5.367 ms | 2.722 ms | 2.735 ms | 4.381 ms |

| Giao tin | được duyệt | đã tới người nhận | thiếu | giao 2 lần | tới người nhận khi chưa duyệt |
|---|---:|---:|---:|---:|---:|
|  | 3.000 | 3.000 | 0 | 0 | 0 |

| Gọi provider (server) | chính, thành công | dự phòng, thành công | lỗi |
|---|---:|---:|---:|
| frame | 1.220 | 0 | 0 |

| Video (server) | kết quả tổng | khung cắt ra | bỏ do gần trùng | đã kiểm | bỏ qua nhờ dừng sớm | khung lỗi | tin trúng hash tầng 1 |
|---|---:|---:|---:|---:|---:|---:|---:|
|  | 122 | 1.220 | 0 | 1.220 | 0 | 0 | 2.878 |

- khung/giây ổn định **250,3** (trung bình cả lượt 200, 1.220 lần gọi trong 6 s)
- từ tin đầu tới quyết định cuối 16,2 s
- đỉnh hàng chờ: mod-frame 711, mod-video 257, mod-text 0, review 0, hậu kiểm 0
- server video: tạo tin → quyết định p50 814 ms, p95 2.283 ms

### S5: provider chính sập giữa chừng

Thời điểm: 2026-12-10 14:02:54 UTC · thời gian đo 106,9 s · 310 socket · cấu hình `{"frameWorkers":4,"videos":2500,"textRate":5,"outage":{"fromSec":20,"toSec":80},"storage":"tmpfs"}`

| Phía client | approved | blocked | review | error | send_error | timeout | gửi lại |
|---|---:|---:|---:|---:|---:|---:|---:|
| 3.014 tin | 2.764 | 250 | 0 | 0 | 0 | 0 | 0 |

| Độ trễ (client) | gửi → kết quả p50 | p95 | max | p95 sau 15 s đầu | gửi → người nhận p50 | p95 |
|---|---:|---:|---:|---:|---:|---:|
| text | 338 ms | 1.905 ms | 3.335 ms | 650 ms | 338 ms | 1.904 ms |
| video | 34,3 s | 37,8 s | 39 s | 37,8 s | 34,3 s | 37,8 s |

| Giao tin | được duyệt | đã tới người nhận | thiếu | giao 2 lần | tới người nhận khi chưa duyệt |
|---|---:|---:|---:|---:|---:|
|  | 2.764 | 2.764 | 0 | 0 | 0 |

| Gọi provider (server) | chính, thành công | dự phòng, thành công | lỗi |
|---|---:|---:|---:|
| frame | 8.371 | 16.629 | 839 |
| text | 384 | 330 | 28 |

| Video (server) | kết quả tổng | khung cắt ra | bỏ do gần trùng | đã kiểm | bỏ qua nhờ dừng sớm | khung lỗi | tin trúng hash tầng 1 |
|---|---:|---:|---:|---:|---:|---:|---:|
|  | 2.500 | 25.000 | 0 | 25.000 | 0 | 0 | 0 |

- khung/giây ổn định **250,5** (trung bình cả lượt 254,1, 25.000 lần gọi trong 98 s)
- từ tin đầu tới quyết định cuối 103 s
- bước prepare p50 62 ms, p95 122 ms (1.000 job)
- trong đó (p50 / p95): tải file + SHA-256 + tầng 1 4 ms / 14 ms, cắt khung 1 ms / 5 ms, dHash bỏ khung trùng 30 ms / 64 ms, upload khung 17 ms / 35 ms, tạo job (FlowProducer) 3 ms / 7 ms
- đỉnh hàng chờ: mod-frame 8.898, mod-video 689, mod-text 91, review 0, hậu kiểm 330
- server text: tạo tin → quyết định p50 322 ms, p95 1.001 ms
- server video: tạo tin → quyết định p50 34,3 s, p95 37,7 s

### S6: cả hai provider sập (fail-closed)

Thời điểm: 2026-12-10 14:20:52 UTC · thời gian đo 26,2 s · 50 socket · cấu hình `{"texts":300,"videos":60,"control":{"primaryDown":true,"fallbackDown":true},"storage":"tmpfs"}`

| Phía client | approved | blocked | review | error | send_error | timeout | gửi lại |
|---|---:|---:|---:|---:|---:|---:|---:|
| 360 tin | 0 | 0 | 360 | 0 | 0 | 0 | 0 |

| Độ trễ (client) | gửi → kết quả p50 | p95 | max | p95 sau 15 s đầu | gửi → người nhận p50 | p95 |
|---|---:|---:|---:|---:|---:|---:|
| text | 6.057 ms | 6.381 ms | 6.871 ms | 6.152 ms | – | – |
| video | 7.097 ms | 7.260 ms | 7.268 ms | – | – | – |

| Giao tin | được duyệt | đã tới người nhận | thiếu | giao 2 lần | tới người nhận khi chưa duyệt |
|---|---:|---:|---:|---:|---:|
|  | 0 | 0 | 0 | 0 | 0 |

| Gọi provider (server) | chính, thành công | dự phòng, thành công | lỗi |
|---|---:|---:|---:|
| frame | 0 | 0 | 114 |
| text | 0 | 0 | 38 |

| Video (server) | kết quả tổng | khung cắt ra | bỏ do gần trùng | đã kiểm | bỏ qua nhờ dừng sớm | khung lỗi | tin trúng hash tầng 1 |
|---|---:|---:|---:|---:|---:|---:|---:|
|  | 60 | 600 | 0 | 0 | 0 | 600 | 0 |

- từ tin đầu tới quyết định cuối 21 s
- bước prepare p50 261 ms, p95 378 ms (60 job)
- trong đó (p50 / p95): tải file + SHA-256 + tầng 1 15 ms / 54 ms, cắt khung 3 ms / 25 ms, dHash bỏ khung trùng 130 ms / 202 ms, upload khung 55 ms / 119 ms, tạo job (FlowProducer) 6 ms / 33 ms
- đỉnh hàng chờ: mod-frame 600, mod-video 0, mod-text 132, review 360, hậu kiểm 0
- server text: tạo tin → quyết định p50 6.051 ms, p95 6.375 ms
- server video: tạo tin → quyết định p50 6.942 ms, p95 7.047 ms

### S7: docker kill một worker-frame giữa chừng

Thời điểm: 2026-12-10 14:05:22 UTC · thời gian đo 101,1 s · 300 socket · cấu hình `{"frameWorkers":4,"videos":2000,"killAtSec":25,"storage":"tmpfs"}`

| Phía client | approved | blocked | review | error | send_error | timeout | gửi lại |
|---|---:|---:|---:|---:|---:|---:|---:|
| 2.000 tin | 1.800 | 200 | 0 | 0 | 0 | 0 | 0 |

| Độ trễ (client) | gửi → kết quả p50 | p95 | max | p95 sau 15 s đầu | gửi → người nhận p50 | p95 |
|---|---:|---:|---:|---:|---:|---:|
| video | 39,6 s | 45,3 s | 82,4 s | 45,3 s | 39,6 s | 45,3 s |

| Giao tin | được duyệt | đã tới người nhận | thiếu | giao 2 lần | tới người nhận khi chưa duyệt |
|---|---:|---:|---:|---:|---:|
|  | 1.800 | 1.800 | 0 | 0 | 0 |

| Gọi provider (server) | chính, thành công | dự phòng, thành công | lỗi |
|---|---:|---:|---:|
| frame | 19.998 | 0 | 0 |

| Video (server) | kết quả tổng | khung cắt ra | bỏ do gần trùng | đã kiểm | bỏ qua nhờ dừng sớm | khung lỗi | tin trúng hash tầng 1 |
|---|---:|---:|---:|---:|---:|---:|---:|
|  | 2.000 | 20.000 | 0 | 19.998 | 2 | 0 | 0 |

- khung/giây ổn định **206,4** (trung bình cả lượt 211,6, 19.997 lần gọi trong 95 s)
- từ tin đầu tới quyết định cuối 95,5 s
- bước prepare p50 450 ms, p95 624 ms (1.000 job)
- trong đó (p50 / p95): tải file + SHA-256 + tầng 1 18 ms / 75 ms, cắt khung 4 ms / 42 ms, dHash bỏ khung trùng 210 ms / 310 ms, upload khung 84 ms / 174 ms, tạo job (FlowProducer) 7 ms / 35 ms
- đỉnh hàng chờ: mod-frame 8.855, mod-video 666, mod-text 0, review 0, hậu kiểm 0
- server video: tạo tin → quyết định p50 38,4 s, p95 45,3 s
- container bị kill: `chatshield-lt-worker-frame-16`

### S8: 3 instance API, nhiều socket

Thời điểm: 2026-12-10 14:07:17 UTC · thời gian đo 34,3 s · 2.000 socket · cấu hình `{"apis":3,"sockets":2000,"texts":3000,"textRate":100,"storage":"tmpfs"}`

| Phía client | approved | blocked | review | error | send_error | timeout | gửi lại |
|---|---:|---:|---:|---:|---:|---:|---:|
| 3.000 tin | 3.000 | 0 | 0 | 0 | 0 | 0 | 0 |

| Độ trễ (client) | gửi → kết quả p50 | p95 | max | p95 sau 15 s đầu | gửi → người nhận p50 | p95 |
|---|---:|---:|---:|---:|---:|---:|
| text | 314 ms | 402 ms | 429 ms | 402 ms | 314 ms | 402 ms |

| Giao tin | được duyệt | đã tới người nhận | thiếu | giao 2 lần | tới người nhận khi chưa duyệt |
|---|---:|---:|---:|---:|---:|
|  | 3.000 | 3.000 | 0 | 0 | 0 |

| Gọi provider (server) | chính, thành công | dự phòng, thành công | lỗi |
|---|---:|---:|---:|
| text | 3.000 | 0 | 0 |

- từ tin đầu tới quyết định cuối 30,3 s
- đỉnh hàng chờ: mod-frame 0, mod-video 0, mod-text 0, review 0, hậu kiểm 0
- server text: tạo tin → quyết định p50 308 ms, p95 395 ms
- "đang nhập…" tới người nhận: 1.000

### S9: provider text chính sập rồi hoạt động lại

Thời điểm: 2026-12-10 14:07:58 UTC · thời gian đo 394,1 s · 20 socket · cấu hình `{"textRate":5,"durationSec":360,"outage":{"fromSec":60,"toSec":240},"watchRatio":0.3,"recheckEveryMs":20000,"storage":"tmpfs"}`

| Phía client | approved | blocked | review | error | send_error | timeout | gửi lại |
|---|---:|---:|---:|---:|---:|---:|---:|
| 1.801 tin | 1.801 | 0 | 0 | 0 | 0 | 0 | 0 |

| Độ trễ (client) | gửi → kết quả p50 | p95 | max | p95 sau 15 s đầu | gửi → người nhận p50 | p95 |
|---|---:|---:|---:|---:|---:|---:|
| text | 316 ms | 409 ms | 1.842 ms | 410 ms | 324 ms | 111,3 s |

| Giao tin | được duyệt | đã tới người nhận | thiếu | giao 2 lần | tới người nhận khi chưa duyệt |
|---|---:|---:|---:|---:|---:|
|  | 1.801 | 1.801 | 0 | 0 | 0 |

| Gọi provider (server) | chính, thành công | dự phòng, thành công | lỗi |
|---|---:|---:|---:|
| text | 1.752 | 913 | 31 |

- từ tin đầu tới quyết định cuối 389,1 s
- đỉnh hàng chờ: mod-frame 0, mod-video 0, mod-text 211, review 171, hậu kiểm 742
- server text: tạo tin → quyết định p50 315 ms, p95 111,3 s
- hàng chờ rút hết ở giây 390 (còn lại 0)
- đổi trạng thái sau kết quả đầu tiên: review→approved 171

### S1b: chi phí thật của bước prepare (ffmpeg)

Thời điểm: 2026-12-10 14:14:45 UTC · thời gian đo 20,1 s · 100 socket · cấu hình `{"frameWorkers":4,"videoWorkers":1,"concurrencyVideo":2,"videos":200,"video":"10 s, 640x360, MP4 H.264","storage":"tmpfs"}`

| Phía client | approved | blocked | review | error | send_error | timeout | gửi lại |
|---|---:|---:|---:|---:|---:|---:|---:|
| 200 tin | 200 | 0 | 0 | 0 | 0 | 0 | 0 |

| Độ trễ (client) | gửi → kết quả p50 | p95 | max | p95 sau 15 s đầu | gửi → người nhận p50 | p95 |
|---|---:|---:|---:|---:|---:|---:|
| video | 8.456 ms | 14,9 s | 15,6 s | – | 8.455 ms | 14,9 s |

| Giao tin | được duyệt | đã tới người nhận | thiếu | giao 2 lần | tới người nhận khi chưa duyệt |
|---|---:|---:|---:|---:|---:|
|  | 200 | 200 | 0 | 0 | 0 |

| Gọi provider (server) | chính, thành công | dự phòng, thành công | lỗi |
|---|---:|---:|---:|
| frame | 2.000 | 0 | 0 |

| Video (server) | kết quả tổng | khung cắt ra | bỏ do gần trùng | đã kiểm | bỏ qua nhờ dừng sớm | khung lỗi | tin trúng hash tầng 1 |
|---|---:|---:|---:|---:|---:|---:|---:|
|  | 200 | 2.200 | 200 | 2.000 | 0 | 0 | 0 |

- khung/giây ổn định **135,3** (trung bình cả lượt 132,5, 2.000 lần gọi trong 15 s)
- từ tin đầu tới quyết định cuối 15,8 s
- bước prepare p50 145 ms, p95 196 ms (200 job)
- trong đó (p50 / p95): tải file + SHA-256 + tầng 1 6 ms / 11 ms, cắt khung 83 ms / 105 ms, dHash bỏ khung trùng 32 ms / 49 ms, upload khung 15 ms / 30 ms, tạo job (FlowProducer) 3 ms / 7 ms
- đỉnh hàng chờ: mod-frame 0, mod-video 190, mod-text 0, review 0, hậu kiểm 0
- server video: tạo tin → quyết định p50 8.055 ms, p95 14,5 s
