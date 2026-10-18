# WebRTC Core & Media — Thành viên 2

Core JavaScript ES Modules của Quick Meet: chuẩn bị thiết bị, gọi Full-Mesh tới mục tiêu
7 người, share camera/màn hình riêng và âm thanh tab, bitrate và stats.
Backend Socket.IO, UI React sản phẩm, chat và recording thuộc thành viên 1/3.

## Chạy

Node >=20; không có npm dependency. Browser runner tùy chọn cần Node >=22 và Edge/Chromium.

```powershell
npm run check
npm test
npm run dev
```

- http://localhost:5173 — thử capture local, không kết nối phòng.
- http://localhost:5173/demo/room.html — thử tích hợp với backend Socket.IO của nhóm.
  Backend phải hỗ trợ hợp đồng v0.4 và phục vụ /socket.io/socket.io.js.
  Trang này không dựng server thay thành viên 1.
- `npm run test:browser` — WebRTC thật trong Edge headless với media tổng hợp,
  signaling giả trong bộ nhớ; không xin camera/micro. Có thể đặt WEBRTC_BROWSER
  thành đường dẫn Chromium khác. Kết quả lưu docs/validation/browser-latest.json.

Server demo chỉ nghe loopback. Thử từ thiết bị khác cần frontend HTTPS và cấu hình
signaling/STUN/TURN của nhóm. Không mở trang bằng file://.

## Đã triển khai và giới hạn bằng chứng

| Thành phần | Hiện trạng |
| --- | --- |
| MediaManager | Chuẩn bị riêng từng thiết bị, giữ lựa chọn mute, fallback chỉ nghe/xem, hủy capture chậm |
| ScreenShareManager | Capture từ click, yêu cầu audio tab, xử lý hủy/Stop sharing và kết quả trả muộn |
| PeerConnection | SDP/ICE tuần tự, perfect negotiation, bốn nguồn riêng, ICE queue, metadata nguồn |
| MeshClient | Create/join/leave, buffer sự kiện trước ACK, membership/presence, manual rejoin, cleanup |
| Share | Token từ server, capture trước xin quyền, camera/micro giữ riêng, late join, rollback khi lỗi |
| Bitrate/stats | Trần riêng camera/screen, áp sau negotiation, lưu cho peer mới, tính bitrate từ stats |
| Adapter | Socket.IO ACK, chờ connect, timeout/hủy/disconnect |
| Kiểm thử | Unit/integration giả và Edge với WebRTC thật, media tổng hợp; xem PROGRESS/TESTING |
| Backend/UI thật, thiết bị/NAT/TURN | Còn cần nhóm tích hợp và đo thực tế |

Các event/payload mới của v0.4 là hợp đồng ứng viên được triển khai phía core;
chưa có xác nhận từ hai thành viên thật hoặc backend sản phẩm trong repo này.
Chưa chứng nhận chất lượng cuộc gọi 7 thiết bị thật. Chat/recording không thuộc core này.

## API nhanh

```js
import {
  MediaManager, ScreenShareManager, SocketIoSignaling, MeshClient
} from "./src/index.js";

// io do frontend cung cấp từ socket.io-client của nhóm.
const socket = io(SIGNALING_URL, { autoConnect: false, reconnection: false });
const client = new MeshClient({
  signaling: new SocketIoSignaling(socket),
  media: new MediaManager(),
  screen: new ScreenShareManager(),
  rtcConfiguration: { iceServers: YOUR_ICE_SERVERS }
});
client.on("remote-stream", ({ peerId, source, stream }) => {
  // source: camera / microphone / screen / tabAudio.
  // Mỗi nguồn có stream riêng (hoặc null khi dừng). Chỉ phát audio một lần.
  renderRemote(peerId, source, stream);
});
client.on("error", ({ code, message }) => showError(code, message));
await client.prepareMedia();                    // sau thao tác của người dùng
client.setMicEnabled(false);                    // giữ lựa chọn khi join
await client.join({ roomId: "ABCDEF", displayName: "Ngô Nhật Linh" });
// Hoặc: await client.create({ displayName: "Ngô Nhật Linh" });
shareButton.onclick = () => client.startScreenShare().catch(showError);
await client.setVideoBitrate(1500000, { source: "camera" });
await client.leave();                           // đóng local ngay; Promise chờ ACK
// Khi hủy hẳn instance: client.dispose();
```

React giữ instance trong useRef, subscribe/unsubscribe trong useEffect;
không tự capture khi mount và không dispose chỉ vì render lại.
Giữ src/ hiện tại để nhóm phối hợp chuyển sang src/core/ một lần khi ghép React + Vite.

## Tài liệu bàn giao

- [PROJECT](docs/PROJECT.md): phạm vi, phân công và kiến trúc.
- [SIGNALING](docs/SIGNALING.md): hợp đồng server v0.4, cần thành viên 1 xác nhận.
- [UI-CONTRACT](docs/UI-CONTRACT.md): API/event, cần thành viên 3 xác nhận.
- [ROADMAP](docs/ROADMAP.md): mốc hoàn thành và việc còn cần nhóm.
- [TESTING](docs/TESTING.md): bằng chứng tự động và checklist thử thật.
- [PROGRESS](docs/PROGRESS.md): ghi chú theo từng task.
