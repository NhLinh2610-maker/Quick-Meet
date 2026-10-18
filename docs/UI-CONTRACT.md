# Hợp đồng UI/Core v0.4 ứng viên

Core đã triển khai ngày 18/10/2026. Thành viên 3 thật cần xác nhận khi tích hợp React + Vite.
Giữ src/ hiện tại; chưa di chuyển sang src/core/ hoặc làm UI sản phẩm thay thành viên 3.

## Khởi tạo và sở hữu

Frontend khởi tạo một socket, SocketIoSignaling, MediaManager, ScreenShareManager, MeshClient mỗi tab.
Core nhận rtcConfiguration từ frontend. Thành viên 2 sở hữu media/WebRTC/adapter;
thành viên 1 sở hữu server phòng/presence/quyền share, thành viên 3 sở hữu UI/chat/recording.
Thay API/event cần cập nhật hợp đồng. UI chỉ gọi facade, không thay sender/transceiver trực tiếp.

## API đã có

| Method | Giá trị trả về và hành vi |
| --- | --- |
| prepareMedia(constraints?) | Promise<MediaStream hoặc null>; default lấy từng thiết bị, fallback nguồn khả dụng, chưa vào phòng |
| create({ displayName }) | Promise<snapshot>; dùng capture đã chuẩn bị, tạo và tham gia |
| join({ roomId, displayName }) | Promise<snapshot>; room trim/uppercase, join theo ACK |
| setMicEnabled(boolean) | Đồng bộ; chỉ mute microphone |
| setCameraEnabled(boolean) | Đồng bộ; chỉ mute camera |
| startScreenShare() | Promise<MediaStream>; gọi trực tiếp từ click, capture rồi xin token, gửi screen/tabAudio riêng |
| stopScreenShare() | Promise<void>; dừng nguồn share, trả token, giữ camera/micro |
| setVideoBitrate(bitsPerSecond, { source = "camera" } = {}) | Promise<void>; source camera/screen; bit/giây dương; lưu cho peer mới |
| getState() | Snapshot trạng thái hiện tại |
| getStats() | Promise<[{ peerId, sources: [{ source, report: RTCStatsReport }] }]> |
| sampleStats() | Promise<{ rows, totalBitsPerSecond }>; gọi hai lần cách nhau khoảng 1s để đo tốc độ |
| leave() | Đóng media/peer local ngay; Promise chờ ACK leave hoặc reject |
| dispose() | Hủy hẳn instance, ngắt socket, gỡ cả manager/UI listeners; không dùng lại |
| on(event, listener) | Trả hàm unsubscribe |

create/join tự chuẩn bị nếu chưa chuẩn bị; UI nên dùng prepareMedia để có preview và lựa chọn.
Tên trim đầu/cuối, giữ khoảng trắng giữa, được trùng, 1–50 ký tự JS.
Mỗi tab một phòng, phòng tối đa 7 người do server enforce. Không tự vào lại sau mất signaling.

## Snapshot và event

```js
{
  status: "idle", // idle / preparing / ready / joining / joined / leaving
  roomId: null, selfId: null,
  participants: [
    // { peerId, displayName, mediaState, self: true/false }
  ],
  mediaState: {
    micEnabled: false, cameraEnabled: false,
    availability: { microphone: false, camera: false },
    deviceErrors: {}, sharing: false
  },
  shareState: { revision: -1, ownerId: null }
}
```

mediaState trong participants chỉ chứa presence (không chứa lỗi thiết bị).
deviceErrors local có khóa microphone/camera → { code, message }. Thiếu thiết bị không chặn join.
Trước snapshot server, share revision=-1; sau ACK snapshot revision>=0.

| Event | Payload |
| --- | --- |
| local-stream | MediaStream hoặc null; preview local muted |
| screen-stream | Stream share local hoặc null; preview muted, có thể xuất hiện trước quyền server |
| remote-stream | { peerId, source, stream }; source microphone/camera/screen/tabAudio, stream riêng hoặc null khi nguồn dừng |
| participants | Danh sách { peerId, displayName, mediaState, self } |
| session-state | { status, roomId, selfId } |
| media-state | mediaState local như trên |
| share-state | { revision, ownerId } do server xác nhận |
| peer-state | { peerId, connectionState } |
| peer-left | { peerId } |
| left | { reason }; LEFT hoặc mã lỗi/mất kết nối |
| warning | { code, message }; ví dụ TAB_AUDIO_UNAVAILABLE |
| error | { code, message, peerId? } |

remote-stream theo từng nguồn, không phải một stream gộp cả người. Camera/screen chỉ có video,
microphone/tabAudio chỉ có audio. Gắn mỗi nguồn audio đúng một audio element;
video không chứa tiếng. null nghĩa gỡ/ngừng nguồn, không gỡ cả người.
Mute hiển thị theo participants.mediaState, không suy từ remote track.enabled.
Core có thể phát lỗi từ tác vụ nền; các phương thức async vẫn có thể reject nên UI phải catch.

## Luồng màn hình

- Tên/mã → thao tác mở chuẩn bị → xin nguồn khả dụng → preview/chỉnh mic/camera → xác nhận create/join.
  Không capture ngay khi mount. Chuẩn bị không có membership; tạo phòng đồng thời join sau xác nhận.
- Mặc định mic/camera bật nếu có, cho tắt một/cả hai; giữ lựa chọn khi vào phòng, dùng lại capture.
  Cho chỉ nghe/xem khi thiếu/từ chối thiết bị, thông báo rõ thiết bị không khả dụng.
- Khóa thao tác async lặp; vào phòng sau ACK; thất bại giữ tên/mã, gọi prepareMedia lại để thử.
  Có thể leave trong lúc chờ capture/join để hủy; kết quả media trả muộn sẽ bị stop.
- Mã phòng + sao chép, số người n/7, tên/nhãn Bạn, key theo peerId.
  Camera tắt: avatar/tên; mic tắt: mic chéo đỏ gần tên.
- Bình thường lưới camera; share có screen lớn và camera người share nhỏ.
  Nút share khóa khi shareState.ownerId khác null; hiển thị tên chủ share.
- startScreenShare phải gọi ngay trong handler click, trước các await khác của UI.
  Capture local có thể tồn tại trong lúc chờ server cấp quyền; chỉ mediaState.sharing=true sau cấp quyền.
- Không có audio tab vẫn share hình/mic, hiển thị warning. Mic mute không mute tab; camera off không dừng screen.
  Đổi tab qua browser nếu có; nếu không, stop rồi chọn lại.
- Stop sharing của browser tự dọn nguồn/quyền. Leave/mất signaling dọn cả cuộc gọi, về trang đầu;
  không auto rejoin. Chờ Promise leave hoàn tất trước lần join kế tiếp.

## React và cleanup

Giữ instance qua useRef hoặc lớp tích hợp bên ngoài render, subscribe trong useEffect và return unsubscribe.
Không dispose client dùng chung trong cleanup tạm do React StrictMode rồi tiếp tục dùng lại instance đã dispose;
lớp sở hữu instance chịu trách nhiệm dispose khi thực sự kết thúc, hoặc tạo instance mới khi remount.
Không khởi tạo socket/pc mỗi render. Listener nên ngắn, không throw vào core.
UI xử lý autoplay rejection bằng nút cho phép phát tiếng; preview local luôn muted.
Trang /demo/room.html minh họa wiring với backend Socket.IO, không thay UI React sản phẩm.

## Bitrate và tính năng sau

Chưa có thanh bitrate cho người dùng. Mức khởi đầu thử nghiệm camera 800 kbps, screen 2 Mbps.
Thử thêm camera 1,5 Mbps, screen 1,5 Mbps ở 2/5/7 người rồi chọn theo số đo.
Stats riêng từng nguồn; camera+screen gửi tới 6 người làm tăng tổng upload.
Giá trị null của bitrate trong lần sample đầu hoặc khi counters reset nghĩa chưa đủ số đo.

Chat văn bản có tên/thời gian, không file/lịch sử server; thành viên 1/3 chốt protocol.
Recording sau khi gọi/share/chat ổn định; ghi local hay toàn phòng còn cần xác định.
Core cung cấp stream riêng để UI có thể mix/compose về sau, chưa làm recorder.
