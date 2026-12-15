
Để Web và Android nối vào Backend này và chạy được cuộc họp hoàn chỉnh, phía Client cần triển khai theo luồng chung và các đầu việc riêng dưới đây.

---

## 1. Luồng xử lý chung (Cả Web và Android đều phải theo)

1. **Đánh thức server (UX):** Khi mở ứng dụng hoặc vào màn hình chờ, gọi ngầm `GET /health` trước để đánh thức Render Free (tránh lúc người dùng bấm "Vào phòng" bị chờ 30–60 giây cold-start).
2. **Lấy cấu hình mạng:** Trước khi tạo cuộc gọi, gọi `GET /api/ice-servers` để lấy danh sách STUN + Cloudflare TURN tạm thời.
3. **Kết nối Signaling:** Mở kết nối **Socket.IO v4** tới `https://<ten-app>.onrender.com`, gửi sự kiện tạo/vào phòng đúng theo `docs/SIGNALING.md` để nhận `peerId` và danh sách thành viên hiện tại.
4. **Dựng WebRTC Mesh:** Với mỗi thành viên khác trong phòng, khởi tạo một `RTCPeerConnection` truyền mảng `iceServers` vừa lấy, sau đó trao đổi `offer`, `answer` và `ice-candidate` qua Socket.IO.
5. **Tích hợp 4 tính năng đồng bộ trong phòng:**
* **Presence:** Gửi trạng thái bật/tắt mic, cam để các máy khác cập nhật icon.
* **Share màn hình độc quyền:** Xin quyền share trước khi đẩy luồng màn hình; nếu server báo đã có người khác đang share thì khóa nút và hiện thông báo, nhả quyền khi dừng.
* **Chat thời gian thực:** Bắt sự kiện gửi/nhận tin nhắn (`chat:send` / `chat:message`) và lưu tạm trong state màn hình (backend không lưu lịch sử).
* **Chia sẻ File:** Gọi HTTP REST API upload (`multipart/form-data`) và download, **bắt buộc gắn header `x-peer-id**` khớp với người đang ở trong phòng; kiểm tra trước dung lượng ở client (tối đa 20 MB/file, 100 MB/phòng) để báo lỗi sớm cho mượt.



---

## 2. Việc cần làm cho Frontend Web (React / Vite)

* **Deploy lên HTTPS (Bắt buộc):** Trình duyệt chỉ cho phép bật camera, micro và share màn hình trên `localhost` hoặc tên miền có **`https://`**. Cần đẩy code Web lên Vercel, Netlify hoặc Cloudflare Pages rồi gửi link domain thật (không có `/` ở cuối) cho bạn cập nhật vào `CORS_ORIGINS` trên Render.
* **Xử lý luồng Media trình duyệt:**
* Dùng `navigator.mediaDevices.getUserMedia` cho camera và micro.
* Dùng `navigator.mediaDevices.getDisplayMedia({ video: true, audio: true })` cho share màn hình kèm âm thanh tab; xử lý sự kiện `onended` khi người dùng bấm nút "Stop sharing" mặc định của trình duyệt để tự động nhả token share về Backend.


* **Tối ưu giao diện phòng họp (2–10 người):** Chia lưới video linh hoạt theo số lượng người (Grid view), có khung Spotlight lớn khi ai đó share màn hình, thanh điều khiển (mic, cam, share, rời phòng) và bảng bên phải (sidebar) chuyển qua lại giữa **Chat** và **Files**.
* **Cấu hình biến môi trường Frontend:** Đưa link Render vào biến `VITE_SIGNALING_URL` (không hardcode `localhost:3000`) để đổi giữa môi trường dev và production không bị lỗi.

---

## 3. Việc cần làm cho Android Client (Java / Kotlin)

* **Cài đúng bộ thư viện tương thích:**
* **Socket.IO:** Dùng `io.socket:socket.io-client:2.1.0` trở lên (bản `1.x` cũ sẽ không kết nối được với Socket.IO v4 trên Backend).
* **WebRTC:** Dùng bản cộng đồng còn duy trì như `io.getstream:stream-webrtc-android` (bản gốc cũ của Google trên Maven đã lỗi thời).
* **HTTP Client:** Dùng `OkHttp` (hoặc `Retrofit`) cho `/health`, `/api/ice-servers` và upload/download file.


* **Cấp quyền hệ thống (Runtime Permissions):** Xin quyền `CAMERA`, `RECORD_AUDIO`, `INTERNET`, `MODIFY_AUDIO_SETTINGS` (và thêm `MediaProjection` + `ForegroundService` nếu triển khai tính năng share màn hình từ điện thoại).
* **Parse JSON `/api/ice-servers` đúng kiểu:** Trong mảng `iceServers` trả về, trường `urls` có thể là **chuỗi đơn** (STUN Google) hoặc **mảng chuỗi** (Cloudflare TURN). Code Android cần kiểm tra kiểu (`instanceof JSONArray` hay `String`) trước khi truyền vào `PeerConnection.IceServer.builder(...)`, và chỉ gọi `setUsername`/`setPassword` khi JSON có hai trường này.
* **Quản lý âm thanh & luồng màn hình:** Thiết lập `AudioManager` chuyển sang chế độ đàm thoại (`MODE_IN_COMMUNICATION`, bật loa ngoài/tai nghe) để tránh vọng tiếng; render video bằng `SurfaceViewRenderer` dùng chung một `EglBase.Context`.
* **Upload/Download File:** Chọn tệp qua bộ chọn hệ thống (`OpenDocument` / `GetContent`), đóng gói `MultipartBody` gửi qua `OkHttp` kèm header `x-peer-id`. Riêng Android không gửi header `Origin` nên gọi thẳng link Render được ngay mà không vướng CORS.

