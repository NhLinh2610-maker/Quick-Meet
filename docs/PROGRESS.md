# Tiến độ phần thành viên 2

Ngày bắt đầu triển khai: 18/10/2026. Phạm vi: core media/WebRTC và hợp đồng tích hợp;
backend sản phẩm, UI React, chat và recording vẫn thuộc thành viên 1/3.

## Quyết định triển khai

- Giữ JS ES Modules và đường dẫn hiện tại để không tự chuyển cấu trúc frontend của nhóm.
- Dùng perfect negotiation, hàng đợi SDP/ICE riêng mỗi peer và hủy tác vụ theo phiên khi leave.
- Mỗi kết nối có bốn transceiver sendrecv theo thứ tự microphone/audio, camera/video,
  screen/video, tabAudio/audio. Track được thay trong đúng nguồn, camera không bị thay bởi screen.
  Chọn truyền audio riêng thay vì mix để mute mic không ảnh hưởng tab và không cần AudioContext.
- Metadata nguồn đi cùng signaling; UI nhận từng nguồn riêng để phát mỗi audio đúng một lần.
- Capture màn hình bắt đầu ngay trong click; sau khi chọn nguồn mới xin quyền share từ server.
  Không giữ quyền trong lúc hộp chọn mở. Chỉ gửi track sau khi server cấp quyền;
  từ chối/hủy/lỗi phải dừng capture và trả quyền.
- Tên/payload presence và quyền share đã ghi trong hợp đồng v0.4 ứng viên để nhóm xác nhận.
  Không coi adapter hoặc server giả trong kiểm thử là backend thật đã được tích hợp.
- Giới hạn 7 người do backend enforce. Không tự reconnect/join hoặc thêm tính năng sản phẩm.
- Không lưu stream/SDP/ICE vào tài liệu. STUN/TURN nhận qua cấu hình của nhóm.

## Các mốc

| Task | Nội dung | Trạng thái | Bằng chứng |
| --- | --- | --- | --- |
| T1 | Capture, chuẩn bị thiết bị, fallback và cleanup khi hủy | Có code; test tự động đạt | 7 test media với nguồn giả; chưa thử thiết bị thật |
| T2 | PeerConnection: negotiation, ICE, bốn nguồn media | Có code; test tự động đạt | Tổng 14 test đạt, gồm 7 test peer |
| T3 | Adapter ACK và Mesh create/join/leave/presence | Có code; test tự động đạt | Room lifecycle/timeout/rejoin/capacity bằng signaling giả |
| T4 | Share độc quyền, audio tab, late join và rollback | Có code; test tự động đạt | Tổng 28 test đạt; cạnh tranh/hủy/lỗi sender/Stop sharing |
| T5 | Bitrate theo nguồn, stats và trang thử tích hợp | Có code và browser validation | Real WebRTC trong Edge, media tổng hợp |
| T6 | Kiểm thử hồi quy, cập nhật hợp đồng và hướng dẫn bàn giao | Hoàn thành phần core và tài liệu; còn nghiệm thu tích hợp thật | 36 test, cú pháp/export 27 file, 14 browser checks đạt |

## Còn cần tích hợp thực tế

Thành viên 1/3 xác nhận hợp đồng; chạy với backend Socket.IO thật; hai thiết bị/tai nghe;
capture tab audio trên browser thật; phòng 2/5/7 người; HTTPS, NAT và TURN.
Kiểm thử dùng fake hoặc media tổng hợp không chứng minh chất lượng các môi trường này.

### T1 — 18/10/2026

Chuẩn bị từng thiết bị độc lập, giữ lựa chọn mic/camera trước join, fallback chỉ nghe/xem,
hủy capture đang chờ và stop kết quả trả muộn. Share gọi getDisplayMedia ngay từ thao tác,
yêu cầu audio tab và xử lý Stop sharing của browser. `npm test`: 7/7 đạt.
Runner dùng node:test trong một tiến trình vì sandbox Windows từ chối spawn worker (EPERM).

### T2 — 18/10/2026

PeerConnection tạo bốn nguồn riêng, dùng vai impolite tạo offer đầu để không sinh m-line trùng;
polite dùng các transceiver từ offer. Perfect negotiation xử lý offer collision; ICE trước SDP
được đệm, SDP/ICE và thay track chạy tuần tự. Metadata phân loại track kể cả event.streams rỗng,
revision ngăn cập nhật cũ bật lại nguồn đã dừng. Bitrate lưu theo nguồn và áp sau negotiation.
`npm test`: 14/14 đạt; `npm run check`: đạt 15 file. Đây là fake WebRTC, chưa thay kiểm thử browser.

### T3/T4 — 18/10/2026

Adapter có create/join/leave ACK, chờ connect trước timeout ACK, hủy và disconnect.
Mesh quản lý snapshot và buffer sự kiện trước ACK, lọc phòng/membership, cleanup/rejoin,
forward API/event cho UI. Presence tách khỏi remote track.enabled. Share xin quyền sau capture,
token server, camera/tab audio riêng, peer vào muộn nhận nguồn hiện tại, rollback toàn phiên
khi không thể dọn nguồn/quyền nhất quán. `npm test`: 28/28 đạt với signaling/peer giả.

### T5 — 18/10/2026

Đã có StatsSampler, sampleStats, bitrate riêng camera/screen và demo /demo/room.html
kết nối backend Socket.IO bên ngoài. Trang này tải Socket.IO client từ backend, không thêm npm dependency.
Browser validation chạy Edge 155 headless thành công: 12 kiểm tra, 7 client với 6 pc/client,
camera/screen/tabAudio, receive-only late join, bitrate, stats, leave/rejoin và không lỗi core.
Xem validation/browser-latest.json. Media tổng hợp, signaling giả trong bộ nhớ;
chưa kiểm chứng Socket.IO/backend thật, camera/tab audio vật lý, NAT/TURN hoặc chất lượng 7 máy.

### T6 — 18/10/2026

Đã cập nhật README, PROJECT, ROADMAP, TESTING và hai hợp đồng SIGNALING/UI-CONTRACT v0.4.
Ghi rõ API/payload đã có phía core, hợp đồng mới vẫn cần hai thành viên thật xác nhận.
Thêm HTTP check trang demo/assets/tài liệu, chặn file ngoài allowlist và path traversal.
Kiểm tra cuối Node: `npm test` đạt 36/36; `npm run check` đạt cú pháp 27 file và export.

Kiểm tra hồi quy browser bổ sung phát hiện treo khi rebind sender không đổi trong quá trình
polite rollback. Browser WebRTC thuần không có core vượt qua phép thử riêng; core được sửa
để chỉ replaceTrack khi track đổi, tránh rebind trùng trước answer. Đã thêm regression unit test
và bài thử browser tạo offer đồng thời. Browser runner dùng context riêng và deadline từng lệnh
DevTools để không chọn nhầm tab khởi động hoặc chờ vô hạn.
Sau sửa, Edge đã vượt qua 14 kiểm tra, gồm RTP audio tab thật (nguồn tổng hợp) khi mic tắt.
Lần chạy cuối trên bản đã dọn instrumentation: `npm run test:browser` PASS, 14/14 kiểm tra,
không lỗi core; bằng chứng hiện tại ở validation/browser-latest.json.

Phần code core và tài liệu bàn giao đã hoàn thành trong phạm vi repo này. Nghiệm thu dự án
vẫn cần backend/UI thật và các phép thử thiết bị/mạng được liệt kê phía trên.

### Review R1/R2 — 18/10/2026: tái hiện trước khi sửa

Theo REVIEW-FIX-REQUEST.md, giữ nguyên các thay đổi có sẵn và API/hợp đồng v0.4.
Đã lưu nguyên hai test khởi điểm vào tests/review-regression.test.js rồi chạy
`node tests/review-regression.test.js` trên code chưa sửa: **0/2 đạt, cả hai FAIL đúng lỗi**.
R1: mic còn live ngay sau stop khi camera đang pending. R2: map không còn giữ đúng
peer mới sau khi bitrate của peer cũ reject sau leave/rejoin. Đây là bằng chứng RED,
không phải kết quả nghiệm thu.

R1 đã sửa: track thu được thuộc một capture task/generation riêng, stop dọn ngay track
của task đang chờ; finally của task cũ chỉ bỏ tham chiếu khi còn sở hữu nó. Sau sửa R1,
hai test khởi điểm chạy lại: 1/2 đạt, chỉ R2 còn FAIL. Thêm 6 test media đạt:
camera trả muộn/báo lỗi, capture mới đã xong/đang pending không bị cleanup cũ tác động,
và hủy prepareMedia qua MeshClient.leave. Fallback/mute/reuse giữ nguyên.

R2 trước sửa còn tái hiện được hai tình huống bổ sung: initialize cũ hoàn tất vẫn phát
participants vào phiên mới; bitrate camera cũ hoàn tất vẫn chạy cấu hình screen cũ.
Đã sửa bằng guard session + đúng đối tượng peer/membership sau từng await trong addPeer;
cleanup luôn đóng đối tượng đang giữ, chỉ xóa map còn thuộc tác vụ hiện tại. Tác vụ hết
hiệu lực trả CANCELLED; lỗi initialize/camera/screen của phiên hiện tại vẫn được cleanup và báo.
Kiểm tra riêng sau sửa: hai test khởi điểm 2/2 đạt, năm test peer bổ sung 5/5 đạt.

Kết quả kiểm tra tổng thể trên bản đã sửa:

| Lệnh | Kết quả thực chạy |
| --- | --- |
| `npm test` | **49/49 PASS**: 36 test trước đó + 13 test review trong ba file mới |
| `npm run check` | **30 file và export PASS** |
| `npm run test:browser` | **14/14 PASS**, Edge 155 headless; artifact mới có testedAtUTC `2026-10-18T11:08:13.173Z` |
| `git -c core.autocrlf=false diff --check` | PASS, không lỗi whitespace |

Các file test mới: review-regression.test.js (hai tình huống khởi điểm, thêm assertion không phát
notification cũ và cleanup peer mới), review-media.test.js (6 trường hợp biên), review-peer.test.js
(5 trường hợp completion cũ/lỗi phiên hiện tại). Hai lỗi R1/R2 đã sửa, không đổi API/hợp đồng v0.4,
không thêm dependency hoặc backend/UI và không bỏ các thay đổi đang có trong working tree.

Regression dùng track/peer/signaling giả để điều khiển race, chứng minh logic trước/sau.
Browser đã chạy lại sau sửa, dùng WebRTC thật với media tổng hợp và signaling trong bộ nhớ;
14 bài browser không cố tình tạo hai race review này. Chưa thử microphone/camera vật lý,
hộp thoại quyền native, backend/UI thật, NAT/TURN, HTTPS khác máy hoặc chất lượng cuộc gọi bảy máy.
