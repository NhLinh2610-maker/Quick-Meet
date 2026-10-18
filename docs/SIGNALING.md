# Hợp đồng signaling ứng viên v0.4

Ngày 18/10/2026. Phía core/adapter đã triển khai theo hợp đồng này.
Đây là phần cụ thể hóa thiết kế v0.3; **cần thành viên 1 thật xác nhận và tích hợp**.
Repo không chứa backend sản phẩm. Frontend cung cấp socket Socket.IO có
timeout().emitWithAck(); WebSocket thuần không tương thích.

## Phòng và danh tính

- Tạo/join tách riêng; tạo thành công đồng thời tham gia. Tối đa 7 người tính cả người tạo.
- Mã ngẫu nhiên 6 chữ/số, bỏ O/0/I/1; client trim/uppercase, server kiểm tra trùng và trả mã chuẩn.
- Tên trim đầu/cuối, giữ khoảng trắng bên trong, cho phép trùng, 1–50 ký tự (JS string.length).
- Không tài khoản/chủ phòng đặc biệt; tham gia trực tiếp, không duyệt.
- peerId = socket.id; mỗi tab một socket/một phòng, nhiều tab có thể ở các phòng khác nhau.
- Join lặp cùng phòng idempotent; đổi phòng phải leave trước. Phòng hết người xóa ngay.
- Server xác thực membership và room capacity, tự gắn from/peerId, không tin danh tính client gửi.
- SDP/ICE/metadata qua Socket.IO; MediaStream/track không qua server.

## MediaState và snapshot

```js
const mediaState = {
  micEnabled: true, cameraEnabled: true,
  availability: { microphone: true, camera: true },
  sharing: false
};
const shareState = { revision: 0, ownerId: null };
```

micEnabled/cameraEnabled là trạng thái hiệu lực; nếu thiết bị không có thì false.
Không gửi thông báo lỗi quyền thiết bị vào presence. Server validate kiểu dữ liệu,
sharing phải nhất quán với quyền server. Presence remote là metadata, không suy từ remote track.enabled.

## Event và ACK

| Hướng | Event | Payload |
| --- | --- | --- |
| C → S | room:create | { displayName, mediaState } |
| C → S | room:join | { roomId, displayName, mediaState } |
| S → C ACK create/join | | { ok: true, roomId, selfId, peers, shareState } |
| S → C ACK lỗi | | { ok: false, error: { code, message } } |
| S → người cũ | peer:joined | { roomId, peerId, displayName, mediaState } |
| C → S | room:leave | { roomId } |
| S → C ACK leave | | { ok: true } |
| S → người còn lại | peer:left | { roomId, peerId } |
| C → S | webrtc:signal | { roomId, to, payload } |
| S → C đích | webrtc:signal | { roomId, from, payload } |
| C → S | presence:update | { roomId, mediaState } (không ACK) |
| S → cả phòng | presence:updated | { roomId, peerId, mediaState } |
| C → S | share:request | { roomId } |
| S → C ACK share | | { ok: true, token, shareState } |
| C → S | share:release | { roomId, token } |
| S → C ACK release | | { ok: true, shareState } |
| S → cả phòng | share:state | { roomId, revision, ownerId } |

peers: [{ peerId, displayName, mediaState }], không gồm self; create trả [].
Snapshot presence/share phải nhất quán với thứ tự event. Core tương thích khi mediaState/shareState
bị thiếu trong ACK cũ, nhưng lúc đó UI không có trạng thái ban đầu đầy đủ; backend v0.4 phải cung cấp.

Các mã lỗi phòng: INVALID_INPUT, ROOM_NOT_FOUND, ROOM_FULL, ALREADY_IN_OTHER_ROOM, INTERNAL_ERROR.
Share thêm SHARE_BUSY, NOT_IN_ROOM. Server không relay signal sai membership/room/target;
định dạng phản hồi lỗi signal/chat vẫn cần nhóm chốt, core không đợi ACK signal.

## Bốn nguồn media và metadata mới

Mỗi cặp peer có bốn transceiver sendrecv, đúng thứ tự:

| Thứ tự | source | kind | Render |
| --- | --- | --- | --- |
| 0 | microphone | audio | Một audio element |
| 1 | camera | video | Video camera, không phát audio |
| 2 | screen | video | Video màn hình, không phát audio |
| 3 | tabAudio | audio | Một audio element riêng |

Impolite (selfId < peerId theo phép so sánh chuỗi JS) tạo offer đầu và bốn transceiver;
polite nhận và sử dụng transceiver từ offer, đặt track của mình rồi trả answer.
Vẫn dùng perfect negotiation khi offer collision; không viết lại chuỗi SDP.
Giữ các slot để thay track bằng sender.replaceTrack; dừng screen đặt track null,
không thay hoặc khôi phục track camera.

payload nhận một trong ba dạng, server phải relay nguyên metadata:

```js
// Offer hoặc Answer; media đi cùng SDP.
{
  description: { type: "offer", sdp: "..." },
  media: {
    revision: 0,
    sources: [
      { source: "microphone", mid: "0", active: true },
      { source: "camera", mid: "1", active: true },
      { source: "screen", mid: "2", active: false },
      { source: "tabAudio", mid: "3", active: false }
    ]
  }
}
// Trickle ICE; chỉ candidate không null, dùng candidate.toJSON().
{ candidate: { candidate: "...", sdpMid: "0", sdpMLineIndex: 0, usernameFragment: "..." } }
// Sau khi thay nguồn; không cần tạo offer chỉ để cập nhật metadata.
{ media: { revision: 1, sources: [/* đủ bốn source như trên */] } }
```

mid lấy từ browser, không cố định giá trị 0–3; thứ tự source cố định.
revision media tăng theo từng PeerConnection khi thay nguồn; phía nhận bỏ revision cũ.
active chỉ nói nguồn track tồn tại, mute mic/camera đi qua presence.
Audio tab truyền riêng, không mix vào mic; UI chỉ phát từng audio stream một lần.
Peer receiver-only vẫn nhận đủ các slot. ICE trước SDP đệm tối đa 256 candidate.
SDP/ICE và thay nguồn tuần tự theo peer; chỉ nhận signal của người trong membership.

## Vòng đời, timeout và cleanup

- Chuẩn bị thiết bị trước create/join, giữ lựa chọn bật/tắt; được phép thiếu một/cả hai nguồn.
  Chuẩn bị chưa tạo membership.
- Adapter chờ socket connected; mặc định tối đa 15s chờ connect (có thể cấu hình).
  ACK create/join/leave/share mặc định 5s tính từ lúc gửi, có thể cấu hình.
- Đăng ký listener trước create/join; buffer sự kiện trong lúc chờ ACK, tối đa 512 event.
  Server cập nhật membership, ACK snapshot và phát peer:joined theo thứ tự nhất quán.
- Core dọn media khi join thất bại. Khi kết quả tạo/join mơ hồ hoặc lỗi ACK, ngắt socket
  để server dọn membership; lần thử lại kết nối mới. Không tự join khi reconnect.
- Leave đóng peers/stop thiết bị/gỡ session listener ngay; Promise chờ ACK server.
  Không cho join phiên mới khi leave ACK còn chờ. Leave thất bại ngắt socket để dọn membership.
- Server leave idempotent: membership đã rời trả ok:true, không phát peer:left lần hai;
  roomId khác phòng hiện tại trả INVALID_INPUT. Đây là lựa chọn ứng viên mới cần backend xác nhận.
- Mất signaling đóng các peer/media và yêu cầu người dùng tham gia lại. Không khôi phục pc cũ.
- ICE failed được báo qua peer-state; ICE restart/tự reconnect ngoài phạm vi bản đầu.

## Quyền share độc quyền

1. Core gọi getDisplayMedia ngay từ click. Trong lúc hộp chọn mở **chưa giữ quyền server**.
2. Capture thành công mới gửi share:request. Server cấp quyền nguyên tử cho một người,
   phát share:state và ACK token chỉ cho người được cấp; người thua nhận SHARE_BUSY và dừng capture.
3. Token là giá trị opaque duy nhất cho mỗi lần cấp. revision share tăng theo từng phòng;
   ownerId null khi trống. Không broadcast token cho người khác.
4. Chỉ khi đã có token core mới đưa screen/tabAudio lên peer. Người mới nhận snapshot và các nguồn hiện tại.
5. share:release chỉ giải phóng khi cả owner và token hiện tại khớp. Token cũ/đã trả phải là no-op an toàn;
   không được xóa quyền mới. ACK trả shareState hiện tại.
6. Stop/hủy/lỗi/leave/disconnect phải dừng nguồn và trả quyền; server thu hồi khi socket rời.
   ACK cấp/release mơ hồ hoặc lỗi dọn nguồn không khôi phục được: core đóng phiên/ngắt socket
   để server không giữ quyền mồ côi.
7. share:state revision cũ bị bỏ. Server thu hồi quyền phải broadcast revision mới; chủ cũ dừng share.

Capture-first tránh giữ quyền khi picker mở lâu và giữ user activation. Hai người có thể cùng mở
picker, nhưng chỉ một người được gửi screen vào phòng. Backend phải thực thi việc cấp quyền;
UI khóa nút chỉ hỗ trợ trải nghiệm, không thay server arbitration.

## Môi trường và phần còn cần nhóm

Local frontend 5173, backend 3000, CORS cho frontend. Core nhận URL/socket/ICE từ bên ngoài.
Sau mốc gọi local triển khai bản thử HTTPS trên cloud có gói miễn phí; chưa chọn nhà cung cấp.
Web/signaling hosting không thay TURN. Nhóm cần cấp STUN/TURN và thông tin xác thực phù hợp.
Không đưa TURN secret dài hạn vào repository.

Chat văn bản, tên/thời gian, chỉ cùng phòng và không lịch sử/file là thỏa thuận sản phẩm;
event/payload chat do thành viên 1/3 xác nhận riêng, không nằm trong MeshClient.

Nguồn triển khai: [W3C WebRTC](https://www.w3.org/TR/webrtc/),
[W3C Screen Capture](https://www.w3.org/TR/screen-capture/),
[Socket.IO Client API](https://socket.io/docs/v4/client-api/).
