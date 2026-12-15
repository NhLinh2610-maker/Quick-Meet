# Quick-Meet Backend — Signaling, Chat & File Server

Backend dùng chung cho ứng dụng họp trực tuyến đa nền tảng **Quick-Meet** (**Web React/WebRTC Core** và **Android Native Java**), nằm trong thư mục `server/` của monorepo `Quick-Meet`.

Server chạy trên **Node.js (>= 20)** với **Express**, **Socket.IO v4** và **Multer**. Toàn bộ trạng thái phòng nằm trên **RAM (`Map`)**, tệp gửi trong phòng lưu tạm trên **ổ đĩa (`uploads/`)** và tự dọn sạch — không dùng cơ sở dữ liệu và không truyền tải luồng video/audio của cuộc gọi.

---

## 1. Hiện trạng bàn giao (Đã làm xong & Việc cần làm tiếp)

### Đã hoàn thiện & nghiệm thu local (Mốc 1 → 4)
- [x] **Quản lý phòng & vòng đời 60 giây:** Tối đa **10 người/phòng**, mã phòng 6 ký tự (bỏ `O, 0, I, 1`), không cần đăng nhập, `room:join` / `room:leave` idempotent. Khi người cuối rời phòng, server đếm ngược **60 giây**; có người vào lại sẽ hủy đếm ngược và giữ nguyên phòng/file; hết 60 giây xóa phòng khỏi RAM và xóa vĩnh viễn thư mục `uploads/<roomId>/`.
- [x] **WebRTC Signaling Full-Mesh:** Chuyển tiếp nguyên vẹn `webrtc:signal` (SDP, ICE, metadata 4 nguồn `microphone`, `camera`, `screen`, `tabAudio`), có kiểm tra thành viên trong phòng và phát `signal:error` nếu sai định dạng.
- [x] **Presence & Quyền chia sẻ màn hình độc quyền:** Đồng bộ `presence:update` -> `presence:updated` (tự ép `micEnabled`/`cameraEnabled` về `false` nếu thiết bị không khả dụng, không cho client tự giả mạo cờ `sharing`). Cấp phát quyền share bằng `token` UUID bí mật + `revision`, chặn tranh chấp bằng `SHARE_BUSY`, tự thu hồi quyền khi chủ share rời phòng hoặc mất kết nối.
- [x] **Chat thời gian thực & Chia sẻ File On-demand:** `chat:send` -> `chat:message` (1–2000 ký tự, không lưu lịch sử). HTTP Express + Multer hỗ trợ upload/danh sách/download tệp theo phòng, xác thực bằng `x-peer-id`, sửa lỗi font tên file tiếng Việt UTF-8, lưu file bằng UUID trên đĩa, giới hạn **20 MB/file** và **100 MB/phòng**, tự phát sự kiện `chat:file` qua Socket.IO.
- [x] **Bảo mật cơ bản & dọn rác:** CORS cho phép danh sách domain Web khai báo sẵn và chấp nhận request không có `Origin` từ Android Native (`OkHttp`); tự dọn sạch thư mục `uploads/` cũ mỗi khi server khởi động lại.
- [x] **Kiểm thử:** Đã pass **7/7 integration tests tự động** (`npm test`), test gọi video/share màn hình thực tế trên `/demo/room.html` và test HTTP upload/download bằng `curl`.

### Việc cần làm tiếp (Cho người tiếp nhận)
- [ ] **Ghép nối chéo trong mạng LAN:** Test thực tế với giao diện **Web React (TV3)** và **Android Native (`QuickMeetsAndroid`)** (kiểm tra bắt tay Socket.IO v4 ↔ `socket.io-client` Java 2.1.x, WebRTC SDP/codec giữa Web ↔ Android, upload/download file bằng `OkHttp`).
- [ ] **Deploy Internet có HTTPS (Mốc 5):** Triển khai thư mục `server/` lên Cloud (khuyên dùng Render Singapore hoặc Railway/VPS) và cập nhật biến môi trường `CORS_ORIGINS` sang domain thật của Web.
- [ ] **Cấu hình STUN/TURN (Mốc 5):** Thiết lập dịch vụ TURN miễn phí (Metered / Cloudflare TURN) hoặc dựng Coturn trên VPS để hỗ trợ gọi xuyên mạng **4G ↔ Wi-Fi / NAT đối xứng**, cung cấp ICE servers cho Web & Android (không commit secret lên Git).
- [ ] **Kiểm thử tải & báo cáo (Mốc 6):** Test ổn định các mốc 2 / 5 / 7 / 10 người và ghi kết quả vào `docs/TESTING.md`.

---

## 2. Cấu trúc thư mục hiện tại

```text
server/
├── src/
│   ├── config.js              # Đọc biến môi trường và hằng số hệ thống
│   ├── server.js              # Khởi tạo Express, CORS, /health, /api/rooms, /debug/rooms, dọn uploads/ khi startup
│   ├── store/
│   │   └── roomStore.js       # 2 Map (rooms, socketToRoom), sinh mã phòng, sanitizeMediaState, bộ đếm 60s
│   ├── socket/
│   │   ├── index.js           # Khởi tạo Socket.IO v4 (serveClient: true) và validator CORS
│   │   ├── roomHandlers.js    # room:create, room:join, room:leave, disconnect
│   │   ├── signalHandlers.js  # webrtc:signal, presence:update
│   │   ├── shareHandlers.js   # share:request, share:release (token/revision độc quyền)
│   │   └── chatHandlers.js    # chat:send -> chat:message
│   └── routes/
│       └── fileRoutes.js      # Multer POST/GET file theo phòng, xác thực x-peer-id, phát chat:file
├── tests/
│   └── backend.test.js        # 7 bài integration test tự động bằng node:test + socket.io-client
├── uploads/
│   └── .gitkeep               # Thư mục lưu file tạm (nội dung bên trong bị .gitignore chặn)
├── .env.example               # Mẫu biến môi trường
├── .gitignore
├── package.json
└── README.md
```

---

## 3. Cài đặt, Chạy và Kiểm thử

Yêu cầu **Node.js >= 20.x** và **npm >= 10.x**.

```bash
cd server
npm install
```

### Các lệnh npm
| Lệnh | Công dụng |
| --- | --- |
| `npm run dev` | Chạy phát triển với `node --watch` (tự restart khi lưu file) |
| `npm start` | Chạy production (`node src/server.js`) |
| `npm test` | Chạy 7 bài integration test tự động (`tests/backend.test.js`, tự dựng server riêng ở cổng `3456`) |

### Kiểm tra nhanh sau khi bật server
- **Health check:** `GET http://localhost:3000/health` → trả về `{"ok":true,"env":"development","maxPeers":10,"activeRooms":0}`.
- **Soi trạng thái RAM (chỉ bật khi `NODE_ENV !== "production"`):** `GET http://localhost:3000/debug/rooms` → xem toàn bộ phòng, danh sách `peers`, `shareState`, số file và trạng thái timer 60s.
- **Socket.IO client bundle (cho trang demo TV2):** `GET http://localhost:3000/socket.io/socket.io.js`.

### Mẹo rút ngắn thông số để test nhanh (PowerShell)
Không cần sửa code cứng — có thể ghi đè biến môi trường tạm cho 1 phiên chạy:
```powershell
$env:MAX_PEERS="2"; $env:ROOM_CLEANUP_DELAY_MS="5000"; npm run dev
```
Trả về mặc định sau khi test xong:
```powershell
Remove-Item Env:MAX_PEERS, Env:ROOM_CLEANUP_DELAY_MS -ErrorAction SilentlyContinue
```

---

## 4. Biến môi trường (`.env.example`)

Server đọc trực tiếp từ biến môi trường hệ thống (`process.env`), có giá trị mặc định sẵn trong `src/config.js`:

| Biến | Mặc định | Mô tả |
| --- | --- | --- |
| `NODE_ENV` | `development` | Đặt `production` khi deploy (tự tắt route `/debug/rooms`) |
| `PORT` | `3000` | Cổng HTTP & Socket.IO |
| `HOST` | `0.0.0.0` | Địa chỉ lắng nghe (giữ `0.0.0.0` để nhận kết nối LAN/Cloud) |
| `CORS_ORIGINS` | `http://localhost:5173,http://127.0.0.1:5173` | Danh sách domain Web được phép truy cập, cách nhau bằng dấu phẩy |
| `MAX_PEERS` | `10` | Sức chứa tối đa mỗi phòng |
| `ROOM_CLEANUP_DELAY_MS` | `60000` | Thời gian chờ (ms) trước khi xóa phòng trống và thư mục file |
| `MAX_FILE_SIZE_MB` | `20` | Giới hạn tối đa mỗi tệp upload (MB) |
| `MAX_ROOM_STORAGE_MB` | `100` | Tổng dung lượng tệp tối đa của một phòng (MB) |
| `UPLOAD_DIR` | `uploads` | Thư mục lưu file tạm trên ổ đĩa |
| `CLOUDFLARE_TURN_KEY_ID` | *(rỗng)* | TURN Token ID từ Cloudflare Realtime (để trống sẽ fallback về Google STUN) |
| `CLOUDFLARE_TURN_API_TOKEN` | *(rỗng)* | API Token bí mật của Cloudflare TURN Key (**không commit lên Git**) |
| `CLOUDFLARE_TURN_TTL` | `86400` | Thời hạn sống của TURN credential tạm thời (tính bằng giây, mặc định 24h) |
---

## 5. Hướng dẫn ghép nối cho các Client

Chi tiết toàn bộ payload, ACK và mã lỗi xem tại **`../docs/SIGNALING.md` (v0.5)**.

### Tóm tắt REST API chia sẻ file
Mọi endpoint dưới đây yêu cầu gửi kèm `socket.id` hiện tại của thành viên qua header **`x-peer-id`** (các endpoint `GET` hỗ trợ thêm query `?peerId=<socket.id>`):

- `POST /api/rooms/:roomId/files` — Body `multipart/form-data`, tên trường bắt buộc là **`file`**. Trả `201` kèm metadata và tự broadcast `chat:file` tới cả phòng.
- `GET /api/rooms/:roomId/files` — Lấy danh sách file đang còn hiệu lực trong phòng (dành cho người vào muộn hoặc quay lại trong 60s).
- `GET /api/rooms/:roomId/files/:fileId` — Tải file nhị phân (có sẵn header `Content-Disposition: attachment` với tên gốc UTF-8).
- `GET /api/ice-servers` — Cấp danh sách STUN/TURN động từ Cloudflare Realtime TURN (tự fallback về Google STUN nếu chưa cấu hình).

### Kết nối từ các nền tảng
1. **Demo WebRTC Core (TV2):** Chạy `npm run dev` ở thư mục gốc `Quick-Meet` (cổng `5173`), mở nhiều tab `http://localhost:5173/demo/room.html` và trỏ backend về `http://localhost:3000`.
2. **Web React (TV3):**
   - Khai báo `VITE_SIGNALING_URL=http://localhost:3000` (hoặc URL Cloud sau khi deploy).
   - Nếu frontend chạy ở cổng khác `5173` hoặc từ máy khác trong LAN, thêm origin đó vào `CORS_ORIGINS` của backend.
3. **Android Native (`QuickMeetsAndroid`):**
   - **Thư viện:** Bắt buộc dùng `io.socket:socket.io-client` bản **2.1.x** (tương thích Socket.IO server v4) và `OkHttp` (`MultipartBody`) cho API file.
   - **Địa chỉ test local:** Máy ảo Emulator dùng `http://10.0.2.2:3000`; điện thoại thật cùng Wi-Fi dùng `http://<IP_LAN>:3000` (bật `android:usesCleartextTraffic="true"` trong `AndroidManifest.xml` khi test HTTP).
   - **Mở Windows Firewall (nếu điện thoại không vào được LAN):** Chạy PowerShell bằng quyền Administrator trên máy chạy backend:
     ```powershell
     New-NetFirewallRule -DisplayName "Quick-Meet Backend 3000" -Direction Inbound -Protocol TCP -LocalPort 3000 -Action Allow
     ```

---

## 6. Lưu ý khi Deploy lên Cloud (Mốc 5)

Backend chạy kiểu monorepo trong thư mục con `server/`. Khi deploy lên **Render** (khuyên chọn vùng **Singapore**, không cần thẻ tín dụng) hoặc **Railway**:

1. **Root Directory:** Nhập **`server`** (để nền tảng đọc đúng `server/package.json`).
2. **Build & Start Command:** `npm install` và `npm start`.
3. **Build Filters / Watch Paths:** Cấu hình theo dõi riêng **`server/**`** để các commit sửa giao diện Web không làm restart backend oan.
4. **Biến môi trường Production:**
   - `NODE_ENV=production`
   - `CORS_ORIGINS=https://<domain-web-cua-nhom>` *(giữ nguyên phân cách dấu phẩy nếu có nhiều domain)*
   
5. **Cold-start (Render Free):** Gói miễn phí ngủ sau 15 phút rảnh; trước khi test hoặc báo cáo chỉ cần gọi trước `https://<app>.onrender.com/health` khoảng 30–60 giây để đánh thức server.
6. **Không dùng Vercel / Netlify cho Backend này** vì kiến trúc Serverless không hỗ trợ kết nối WebSocket dài hạn của Socket.IO và không giữ được RAM `Map`.

---

## 7. Tài liệu liên quan

- `../docs/SIGNALING.md` — Hợp đồng Socket.IO & HTTP File API bản v0.5 (chuẩn chung toàn nhóm).
- `../README.md` — Hướng dẫn tổng quan repo và phần WebRTC Core (TV2).

## Triển khai Production (Render + Cloudflare TURN)

- **Nền tảng:** Render Web Service (Region: Singapore, Node.js `>=20.0.0`, Root Directory: `server`).
- **Build Filter:** Chỉ bật `Included Paths = server/**` để các thay đổi bên Frontend không kích hoạt rebuild Backend.
- **Lưu trữ file tạm (Ephemeral Disk):** Render gói Free cho phép ghi/đọc file trong `server/uploads/<roomId>/` suốt thời gian phòng hoạt động; ổ đĩa tự reset khi server ngủ đông (sau 15 phút không có truy cập) hoặc redeploy, đồng bộ với trạng thái lưu phòng trên RAM (`Map`).
- **Cập nhật domain Web:** Khi Frontend deploy lên domain thật, bổ sung URL (không có `/` ở cuối) vào biến `CORS_ORIGINS` trên Render Dashboard.
- **Bảo mật:** Giữ `NODE_ENV=production` để tắt route `/debug/rooms`; không commit `.env` hay `CLOUDFLARE_TURN_API_TOKEN` lên GitHub.