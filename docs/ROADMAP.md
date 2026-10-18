# Lộ trình và trạng thái bàn giao thành viên 2

Cập nhật 18/10/2026. Nhật ký chi tiết theo task ở [PROGRESS.md](PROGRESS.md).

| Mốc | Phần core | Trạng thái |
| --- | --- | --- |
| T1 | Preview, toggle mic/camera, fallback nguồn khả dụng, cleanup capture chậm | Đã triển khai, test tự động |
| T2 | PeerConnection SDP/ICE, perfect negotiation, bốn nguồn riêng | Đã triển khai, test tự động và Edge |
| T3 | Adapter ACK và Mesh create/join/leave, membership, presence | Đã triển khai; backend thật chưa tích hợp |
| T4 | Share token, audio tab, late join, rollback, browser stop | Đã triển khai; browser capture thật còn cần thử |
| T5 | Bitrate theo nguồn, stats, demo tích hợp backend | Đã triển khai; cần đo chất lượng thiết bị/mạng thật |
| T6 | Hợp đồng v0.4, kiểm thử và hướng dẫn bàn giao | Xem PROGRESS/TESTING và validation/browser-latest.json |

## Thứ tự tích hợp tiếp theo của cả nhóm

1. Thành viên 1 đọc PROJECT + SIGNALING v0.4, xác nhận snapshot/presence/share token và ACK.
   Cài backend thật, CORS và serveClient cho demo; không đưa media qua Socket.IO.
2. Chạy npm run dev, mở /demo/room.html ở hai tab và kết nối server; xác nhận create/join/leave.
   Sau đó thử hai thiết bị/tai nghe, đo audio/video hai chiều.
3. Thành viên 3 ghép React + Vite theo UI-CONTRACT, phối hợp chuyển src/ sang src/core/ một lần.
   Dùng snapshot/event core, phát mỗi nguồn audio một lần; chat là protocol riêng.
4. Nhóm cấp STUN/TURN và triển khai bản thử HTTPS trên cloud có gói miễn phí;
   kiểm tra thiết bị/mạng khác nhau, ép relay để xác nhận TURN.
5. Đo lần lượt 2/5/7 người và các mức camera 800 kbps/1,5 Mbps, screen 1,5/2 Mbps.
   Điền biên bản TESTING, không dùng kết quả media tổng hợp thay đo chất lượng thật.

Core không phụ thuộc URL hosting. Socket, RTCConfiguration do frontend cung cấp.
ICE restart/tự nối lại phiên, đổi thiết bị đang gọi, điều chỉnh chất lượng tự động và recording
không thuộc mốc triển khai core này. Không tự triển khai backend/UI sản phẩm thay thành viên khác.
