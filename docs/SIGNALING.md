# Hợp đồng Signaling, Chat & File API — v0.5

Cập nhật: 14/12/2026. Bản hợp đồng dùng chung cho **Backend (Thành viên 1)**, **WebRTC Core (Thành viên 2)**, **Web UI React (Thành viên 3)** và **Android Client (`QuickMeetsAndroid`)**.

**Tóm tắt thay đổi từ v0.4 lên v0.5:**
- Nâng giới hạn sức chứa từ 7 lên **tối đa 10 người/phòng** (tối đa 9 kết nối P2P/thiết bị, 45 cặp toàn phòng).
- Đổi cơ chế xóa phòng trống từ xóa ngay lập tức sang **đếm ngược 60 giây** (giữ mã phòng và danh sách file tạm trong 60 giây để hỗ trợ tải lại trang hoặc rớt mạng ngắn).
- Xác nhận chính thức cơ chế `room:leave` idempotent, ACK timeout 5 giây và xử lý lỗi `webrtc:signal`.
- Bổ sung giao thức **Chat thời gian thực** (Socket.IO) và **Chia sẻ File On-demand** (HTTP Express + Multer cho Web `fetch` và Android `OkHttp`).

---

## 1. Phòng, danh tính và vòng đời 60 giây

- **Tạo/tham gia tách riêng:** `room:create` thành công đồng thời đưa người tạo vào phòng. Tối đa **10 người/phòng** (tính cả người tạo).
- **Mã phòng:** 6 ký tự chữ/số ngẫu nhiên, bỏ `O, 0, I, 1`. Client trim/uppercase; server kiểm tra trùng và trả mã chuẩn.
- **Tên hiển thị:** Trim đầu/cuối, giữ khoảng trắng giữa từ, cho phép trùng tên, độ dài `1–50` ký tự (`string.length`).
- **Quyền ngang nhau:** Không tài khoản, không chủ phòng đặc biệt, không bước duyệt vào phòng.
- **Định danh socket:** `peerId = socket.id`. Mỗi tab/ứng dụng mở 1 socket và ở tối đa 1 phòng. Server tự gắn `from`/`peerId`, không tin danh tính do client tự khai báo.
- **Tính idempotent:**
  - `room:join` lặp lại vào đúng phòng hiện tại: trả `ok: true` kèm snapshot, không phát `peer:joined` lần hai. Join phòng khác khi chưa rời trả `ALREADY_IN_OTHER_ROOM`.
  - `room:leave` gọi khi đã rời phòng: trả `ok: true`, không phát `peer:left` lần hai. Truyền `roomId` khác phòng hiện tại trả `INVALID_INPUT`.
- **Cơ chế đếm ngược 60 giây khi phòng trống:**
  - Khi thành viên cuối cùng rời phòng (`room:leave` hoặc `disconnect`), server thu hồi ngay `shareState` (nếu còn) và bật bộ đếm **60 giây**.
  - Nếu có người gọi `room:join` hợp lệ trong vòng 60 giây: server hủy bộ đếm (`clearTimeout`), giữ nguyên mã phòng và toàn bộ file tạm đang có.
  - Sau 60 giây nếu phòng vẫn trống (`peers.size === 0`): server xóa phòng khỏi RAM và xóa vĩnh viễn thư mục `uploads/<roomId>/` trên ổ đĩa. Sau thời điểm này, mọi yêu cầu join/tải file trả về `ROOM_NOT_FOUND` (hoặc HTTP `404`).
- **Tách luồng dữ liệu:** SDP, ICE, metadata, presence, chat và thẻ thông báo file đi qua Socket.IO; media (video/audio) đi P2P/TURN; tệp nhị phân đi qua HTTP Express + Multer.

---

## 2. MediaState và Snapshot

```js
const mediaState = {
  micEnabled: true,
  cameraEnabled: true,
  availability: { microphone: true, camera: true },
  sharing: false
};

const shareState = {
  revision: 0,
  ownerId: null
};
```

- `micEnabled`/`cameraEnabled` là trạng thái hiệu lực; nếu thiết bị không khả dụng thì bắt buộc là `false`.
- Không gửi thông báo lỗi quyền thiết bị vào presence. Server kiểm tra kiểu dữ liệu và đảm bảo `sharing` luôn khớp với quyền share hiện hành trên server.
- Client hiển thị trạng thái mute của người khác dựa theo `mediaState` (presence), không suy luận từ `remoteTrack.enabled`.

---

## 3. Sự kiện Socket.IO v4 & ACK

Web dùng `socket.io-client` v4 (hỗ trợ `timeout().emitWithAck()`); Android dùng `io.socket:socket.io-client` bản **2.1.x**; WebSocket thuần không tương thích.

| Hướng | Event | Payload |
| --- | --- | --- |
| C → S | `room:create` | `{ displayName, mediaState }` |
| C → S | `room:join` | `{ roomId, displayName, mediaState }` |
| S → C ACK | *(create / join thành công)* | `{ ok: true, roomId, selfId, peers, shareState }` |
| S → C ACK | *(lỗi chung)* | `{ ok: false, error: { code, message } }` |
| S → người cũ | `peer:joined` | `{ roomId, peerId, displayName, mediaState }` |
| C → S | `room:leave` | `{ roomId }` |
| S → C ACK | *(leave)* | `{ ok: true }` |
| S → người còn lại | `peer:left` | `{ roomId, peerId }` |
| C → S | `webrtc:signal` | `{ roomId, to, payload }` |
| S → C đích | `webrtc:signal` | `{ roomId, from, payload }` |
| C → S | `presence:update` | `{ roomId, mediaState }` *(không ACK)* |
| S → cả phòng | `presence:updated` | `{ roomId, peerId, mediaState }` |
| C → S | `share:request` | `{ roomId }` |
| S → C ACK | *(share thành công)* | `{ ok: true, token, shareState }` |
| C → S | `share:release` | `{ roomId, token }` |
| S → C ACK | *(release)* | `{ ok: true, shareState }` |
| S → cả phòng | `share:state` | `{ roomId, revision, ownerId }` |
| C → S | `chat:send` | `{ roomId, text }` *(ACK tùy chọn: `{ ok: true, message }`)* |
| S → cả phòng | `chat:message` | `{ roomId, id, senderId, senderName, text, timestamp }` |
| S → cả phòng | `chat:file` | `{ roomId, id, senderId, senderName, file, timestamp }` |

- `peers`: mảng `[{ peerId, displayName, mediaState }]`, không chứa `selfId`; `room:create` trả `[]`.
- `webrtc:signal`: core không chờ ACK. Nếu sai `roomId`, người gửi/nhận không nằm trong phòng hoặc payload không hợp lệ, server bỏ qua gói tin (không relay) và có thể phát sự kiện chẩn đoán `signal:error` (`{ code, message }`) cho người gửi mà không làm gián đoạn phiên.
- **Bộ mã lỗi chuẩn (`error.code`):**
  - Phòng & đầu vào: `INVALID_INPUT`, `ROOM_NOT_FOUND`, `ROOM_FULL`, `ALREADY_IN_OTHER_ROOM`, `NOT_IN_ROOM`, `INTERNAL_ERROR`.
  - Quyền share: `SHARE_BUSY`.

---

## 4. Bốn nguồn media và metadata WebRTC

Giữ nguyên chuẩn tương thích với WebRTC Core v0.4 và Android `org.webrtc`. Mỗi cặp peer có 4 transceiver `sendrecv` theo đúng thứ tự:

| Thứ tự | `source` | `kind` | Cách hiển thị / phát |
| --- | --- | --- | --- |
| 0 | `microphone` | `audio` | Một kênh audio riêng |
| 1 | `camera` | `video` | Video camera (không phát tiếng) |
| 2 | `screen` | `video` | Video màn hình share (không phát tiếng) |
| 3 | `tabAudio` | `audio` | Một kênh audio riêng (không mix vào mic) |

- **Vai trò Perfect Negotiation:** Bên có `selfId < peerId` (so sánh chuỗi chuẩn UTF-16) là `impolite` và chủ động tạo offer đầu tiên cùng 4 transceiver; bên `polite` dùng lại các transceiver từ offer.
- Server relay nguyên vẹn `payload` của `webrtc:signal` ở cả 3 dạng:
  1. SDP Offer/Answer kèm `media: { revision, sources: [{ source, mid, active }, ...] }`.
  2. Trickle ICE (`{ candidate: candidate.toJSON() }`, bỏ qua candidate `null`).
  3. Cập nhật metadata nguồn (`{ media: { revision, sources: [...] } }`) khi thay đổi track bằng `replaceTrack` mà không cần tạo lại offer.

---

## 5. Quyền chia sẻ màn hình độc quyền

1. Client gọi `getDisplayMedia` (Web) hoặc `MediaProjection` (Android) ngay trong thao tác nhấn của người dùng. **Không giữ quyền server khi hộp thoại chọn nguồn đang mở.**
2. Sau khi capture thành công mới gửi `share:request`. Server cấp quyền nguyên tử cho duy nhất 1 người/phòng, tăng `revision`, phát `share:state` cho cả phòng và trả `token` bí mật duy nhất trong ACK cho chủ share (không broadcast `token`). Người thua nhận `SHARE_BUSY` và phải dừng capture local.
3. Chỉ sau khi nhận được `token`, client mới đẩy track `screen`/`tabAudio` lên các peer. Người vào muộn nhận trạng thái từ snapshot và nhận track hiện có.
4. `share:release` chỉ nhả quyền khi khớp cả `ownerId` và `token`. Token cũ/đã nhả xử lý là no-op an toàn và trả về `shareState` hiện tại.
5. Khi chủ share rời phòng, ngắt kết nối hoặc bấm *Stop sharing*, server tự động thu hồi quyền và broadcast `share:state` với `ownerId: null` và `revision` mới.

---

## 6. Chat văn bản & Chia sẻ File On-demand (HTTP Express + Multer)

### 6.1. Chat văn bản (Socket.IO)
- Client gửi `chat:send` gồm `{ roomId, text }`.
- Server kiểm tra thành viên thuộc phòng, trim `text` (từ `1` đến `2000` ký tự), tự gắn `id` (UUID), `senderId: socket.id`, `senderName` (lấy từ RAM), `timestamp` (ISO-8601 hoặc Unix ms) rồi phát `chat:message` tới cả phòng (gồm cả người gửi).
- Không lưu lịch sử chat trên server; người vào muộn chỉ thấy tin nhắn từ lúc tham gia.

### 6.2. Chia sẻ File On-demand (HTTP REST API)
Áp dụng cơ chế tải theo yêu cầu: người gửi tải file lên 1 lần qua HTTP `POST`; các thành viên khác nhận thẻ thông tin file qua Socket.IO (`chat:file`) và chỉ tải về qua HTTP `GET` khi bấm vào thẻ.

**Xác thực thành viên trên HTTP:** Client gửi `socket.id` hiện tại qua header `x-peer-id` (riêng endpoint tải file `GET` chấp nhận thêm query `?peerId=<socket.id>` để Web có thể mở link tải trực tiếp nếu cần).

| Method & Endpoint | Đầu vào | Phản hồi thành công |
| --- | --- | --- |
| `POST /api/rooms/:roomId/files` | Header `x-peer-id`<br/>Body `multipart/form-data`, trường `file` | HTTP `201`: `{ ok: true, file: { fileId, name, size, mimeType, downloadUrl, senderId, senderName, uploadedAt } }` + server tự broadcast `chat:file` tới cả phòng. |
| `GET /api/rooms/:roomId/files` | Header `x-peer-id` (hoặc `?peerId=`) | HTTP `200`: `{ ok: true, files: [ ... ] }` *(dùng cho người vào sau hoặc quay lại trong 60s lấy danh sách file đang còn hiệu lực)*. |
| `GET /api/rooms/:roomId/files/:fileId` | Header `x-peer-id` (hoặc `?peerId=`) | HTTP `200`: Luồng tệp nhị phân với header `Content-Disposition: attachment; filename="..."` để Android lưu vào `CacheDir`/`Downloads` qua OkHttp và Web tải về máy. |

**Quy tắc an toàn & dung lượng file:**
- Lưu tệp trên ổ đĩa theo đường dẫn `uploads/<roomId>/<uuid>` (tên gốc chỉ lưu trong `Map` trên RAM để tránh trùng tên và chặn tấn công path traversal).
- Giới hạn mặc định (cấu hình qua biến môi trường): tối đa **20 MB/file** và **100 MB/phòng**.
- Mã lỗi HTTP trả về theo mẫu `{ ok: false, error: { code, message } }`:
  - `400 INVALID_INPUT`: thiếu file hoặc tham số không hợp lệ.
  - `403 NOT_IN_ROOM`: `x-peer-id` không thuộc phòng `roomId`.
  - `404 ROOM_NOT_FOUND` / `FILE_NOT_FOUND`: phòng đã hết hạn 60 giây hoặc file không tồn tại.
  - `413 FILE_TOO_LARGE` / `ROOM_STORAGE_FULL`: vượt trần dung lượng file hoặc tổng dung lượng phòng.
- Khi server khởi động lại, toàn bộ thư mục `uploads/` cũ được dọn sạch để đồng bộ với RAM mới.

---

## 7. Timeout, CORS và Hạ tầng mạng

- **Timeout chuẩn phía client:** Chờ socket kết nối tối đa `15s`; chờ ACK `create`/`join`/`leave`/`share` mặc định `5s` tính từ lúc phát đi (đảm bảo chịu được cold-start trên cloud miễn phí).
- **Lắng nghe & CORS:** Server bind `0.0.0.0:3000`, bật `serveClient: true` (phục vụ `/socket.io/socket.io.js` cho trang demo của TV2). CORS cho phép các domain Web đã khai báo **và** chấp nhận request không có header `Origin` từ ứng dụng Android Native (`OkHttp` / `socket.io-client`).
- **HTTPS & STUN/TURN:** Môi trường local dùng `localhost` (Web) và `10.0.2.2` / IP LAN (Android). Triển khai Internet bắt buộc dùng **HTTPS** (cho `getUserMedia`/`getDisplayMedia`) và cấu hình **Google STUN** (`stun:stun.l.google.com:19302`) kết hợp **Coturn (TURN)** để vượt tường lửa NAT/4G. Không lưu thông tin bí mật TURN vào kho mã nguồn.
## Production Server & Cấu hình STUN/TURN (`GET /api/ice-servers`)

### Địa chỉ Backend Cloud (Render - Singapore)
- **Base URL (HTTP & Socket.IO):** `https://quickmeet-x6i2.onrender.com`
- **Lưu ý Render Free (Cold-start):** Server tự ngủ sau 15 phút không có kết nối. Trước khi bắt đầu họp/test, Client nên gọi nhẹ `GET /health` (mất khoảng 30–60 giây để đánh thức lần đầu).
- **CORS:**
  - Android Native (không gửi header `Origin`) được phép kết nối trực tiếp.
  - Web Frontend sau khi deploy lên Vercel/Netlify cần gửi domain thật (không có dấu `/` ở cuối) để Backend thêm vào `CORS_ORIGINS`.

### Lấy danh sách ICE Servers (STUN + Cloudflare TURN)
Trước khi khởi tạo `RTCPeerConnection`, Client gọi endpoint này để lấy credential TURN tạm thời (hỗ trợ gọi xuyên mạng 4G ↔ Wi-Fi / NAT đối xứng):

- **Endpoint:** `GET /api/ice-servers`
- **Headers:** Không cần `x-peer-id`
- **Response `200 OK`:**
```json
{
  "ok": true,
  "provider": "cloudflare",
  "iceServers": [
    { "urls": "stun:stun.l.google.com:19302" },
    { "urls": "stun:stun1.l.google.com:19302" },
    {
      "urls": [
        "stun:stun.cloudflare.com:3478",
        "turn:turn.cloudflare.com:3478?transport=udp",
        "turn:turn.cloudflare.com:3478?transport=tcp",
        "turns:turn.cloudflare.com:5349?transport=tcp"
      ],
      "username": "<temporary-username>",
      "credential": "<temporary-credential>"
    }
  ]
}
```
> *Ghi chú:* Nếu Backend chưa cấu hình TURN (ví dụ chạy local) hoặc mất kết nối tới Cloudflare, API tự động fallback về STUN của Google (`"provider": "stun-fallback"`), Client vẫn hoạt động bình thường trên mạng nội bộ/Wi-Fi thông thường.

### Mẫu tích hợp trên Client

**Web (JavaScript / React):**
```js
const SIGNALING_URL = "https://quickmeet-x6i2.onrender.com";

async function getIceServers() {
  try {
    const res = await fetch(`${SIGNALING_URL}/api/ice-servers`);
    const data = await res.json();
    if (data.ok && Array.isArray(data.iceServers)) {
      return data.iceServers;
    }
  } catch (err) {
    console.warn("Fallback STUN mặc định:", err);
  }
  return [{ urls: "stun:stun.l.google.com:19302" }];
}

// Dùng khi tạo kết nối ngang hàng
const iceServers = await getIceServers();
const pc = new RTCPeerConnection({ iceServers });
```

**Android (Java - WebRTC `PeerConnection.IceServer`):**
- Gọi `GET https://quickmeet-x6i2.onrender.com` bằng `OkHttp`.
- Duyệt mảng `iceServers` trong JSON:
  - Trường `urls` có thể là **String đơn** (STUN Google) hoặc **JSONArray** (Cloudflare TURN) — cần kiểm tra kiểu dữ liệu khi parse.
  - Khởi tạo bằng `PeerConnection.IceServer.builder(urlsList).setUsername(username).setPassword(credential).createIceServer()` (chỉ gọi `setUsername`/`setPassword` khi tồn tại 2 trường này).