# Yêu cầu sửa hai lỗi từ code review — WebRTC Core & Media

Ngày: 18/10/2026. Repository: `D:\Project\Quick_Meet\webrtc-member2`.

Bạn là AI triển khai phần việc của thành viên 2 trong Quick Meet. Hãy đọc tài liệu
này, xác minh hai lỗi, viết kiểm thử hồi quy để tái hiện trước khi sửa, rồi sửa code
và kiểm tra lại. Hoàn thành việc sửa và ghi chú kết quả vào tài liệu phù hợp.

## 1. Bối cảnh và phạm vi

Thành viên 2 phụ trách capture camera/micro, WebRTC Offer/Answer/ICE, Full-Mesh,
chia sẻ màn hình/âm thanh tab, bitrate/stats và API cho UI. Backend sản phẩm,
UI React, chat và recording thuộc thành viên 1/3.

Code hiện tại đã triển khai phần lớn core. Lần review ngày 18/10/2026 chạy lại được:

| Kiểm tra có sẵn | Kết quả trước khi sửa |
| --- | --- |
| `npm run check` | Đạt cú pháp/export 27 file |
| `npm test` | 36/36 đạt |
| `npm run test:browser` | 14/14 đạt trong Edge headless |

Tuy nhiên, hai kiểm thử bổ sung của reviewer đều thất bại và xác nhận hai lỗi bên
dưới. Bài thử bổ sung sử dụng track/peer/signaling giả để điều khiển thứ tự tác vụ;
đây là bằng chứng về logic vòng đời, chưa phải thử microphone hay mạng thật.
Các kiểm thử bổ sung chưa được lưu thành file test trong repository ở lần review.

Hãy giữ các thay đổi đang có trong working tree. Tập trung sửa hai lỗi này,
giữ API/hợp đồng v0.4 hiện tại nếu không thực sự cần đổi. Chưa cần làm backend,
UI sản phẩm, đổi kiến trúc hoặc thêm dependency để giải quyết chúng.

## 2. Lỗi P2: hủy chuẩn bị nhưng microphone đã lấy được vẫn còn live

**Vị trí:** `src/media/MediaManager.js`, các hàm `#capture()` và `stop()`.
Ở bản đã review: dòng 29–58 và 92–101; xác định lại theo tên hàm nếu số dòng đổi.

### Cách tái hiện

1. Gọi `media.start()` hoặc `client.prepareMedia()`.
2. Yêu cầu microphone trả về một audio track đang `live`.
3. Giữ yêu cầu camera ở trạng thái pending, ví dụ người dùng chưa trả lời quyền.
4. Gọi `media.stop()` hoặc hủy chuẩn bị bằng `client.leave()`.
5. Kiểm tra audio track ngay sau thao tác hủy, trước khi cho yêu cầu camera kết thúc.

**Kết quả thực tế:** `media.stream` là `null`, nhưng track mic vẫn `live`.
Track chỉ được dọn khi yêu cầu camera cuối cùng resolve/reject và luồng capture
cũ chạy tiếp. Nếu yêu cầu đó tiếp tục pending, việc dọn mic cũng tiếp tục bị treo.

**Kết quả mong đợi:** thao tác hủy dừng ngay các track đã lấy được; các track trả
về sau khi hủy cũng được dừng, không được công bố thành stream mới.

### Nguyên nhân

`#capture()` lấy microphone rồi camera tuần tự. Những track đã lấy được được giữ
trong mảng cục bộ `tracks`; `this.stream` chỉ được gán sau khi hoàn tất cả vòng lặp.
Trong khi đó, `stop()` chỉ dừng track trong `this.stream`, nên bỏ sót những track
đã lấy được của tác vụ capture còn dang dở.

### Yêu cầu sửa

- Quản lý được các track đã lấy trong tác vụ capture đang chạy, để `stop()` dừng
  chúng ngay cả khi stream hoàn chỉnh chưa được công bố.
- Gắn quyền sở hữu track với đúng tác vụ/generation. Cleanup của capture cũ
  không được dừng track hoặc ghi đè state của lần `start()` mới.
- Giữ khả năng fallback khi thiếu/từ chối một thiết bị, lựa chọn mute trước join,
  và cơ chế dùng lại capture đã chuẩn bị.
- Vẫn dừng kết quả trả muộn và trả lỗi `CANCELLED` cho capture cũ khi nó chạy tiếp.
  Không yêu cầu hủy được hộp thoại native hoặc buộc `getUserMedia()` kết thúc ngay.
- Chỉ đặt `enabled = false` không đáp ứng yêu cầu giải phóng track; cần `stop()`.

### Kiểm thử cần có

- Mic đã lấy được, camera pending: `stop()` dừng mic trước khi camera trả kết quả.
- Camera trả muộn sau hủy: track camera bị stop, stream cũ không được công bố.
- Camera báo lỗi sau hủy: các track cũ vẫn đã được dọn.
- Hủy capture cũ rồi bắt đầu capture mới: kết quả/cleanup cũ không ảnh hưởng
  track, stream, availability hoặc trạng thái chuẩn bị của lần mới.
- Hủy qua `MeshClient.leave()` trong lúc `prepareMedia()` chờ camera cũng dọn
  được mic đã lấy; không để lại phiên phòng hoặc media local.

## 3. Lỗi P2: cleanup của peer phiên cũ xóa peer của phiên mới

**Vị trí:** `src/webrtc/MeshClient.js`, hàm `#addPeer()`, nhất là nhánh `catch`.
Ở bản đã review: dòng 175–196, câu xóa map tại dòng 194.

### Cách tái hiện

1. A vào phòng; B vào sau. A bắt đầu tạo peer cho B.
2. Giữ một tác vụ `setVideoBitrate()` của peer A→B ở trạng thái pending.
3. A rời phòng, chờ leave hoàn tất, rồi tham gia lại trong khi B vẫn ở phòng.
4. Phiên mới của A tạo một đối tượng peer mới cho B, cùng `peerId` của B.
5. Cho tác vụ bitrate thuộc peer cũ reject sau khi phiên mới đã join thành công.

**Kết quả thực tế trong bài tái hiện:** A vẫn `joined`, nhưng `peers.size` và
`members.size` giảm từ 1 xuống 0. Server giả vẫn có hai thành viên. Đối tượng peer
mới chưa bị đóng nhưng đã bị xóa khỏi map, nên mất khỏi quản lý vòng đời của client.

**Kết quả mong đợi:** lỗi/cleanup của tác vụ cũ chỉ tác động lên peer cũ. Peer và
membership thuộc phiên mới phải được giữ nguyên, vẫn được điều khiển và cleanup.

### Nguyên nhân

Nhánh `catch` hiện thực hiện:

```js
peer.close();
this.peers.delete(member.peerId);
this.members.delete(member.peerId);
```

Việc xóa map chỉ dựa vào `peerId`. Trong thời gian các lệnh `await` đang chờ,
client có thể rời/vào lại và map đã chứa peer mới có cùng ID. Nhánh lỗi cũ không
kiểm tra session và danh tính đối tượng trước khi thay đổi state dùng chung.

### Yêu cầu sửa

- Luôn đóng đúng đối tượng peer cũ mà tác vụ đang giữ khi cần dọn nó.
- Chỉ xóa entry trong các map nếu tác vụ vẫn thuộc phiên hiện tại và entry đó
  vẫn thuộc chính đối tượng peer đang được cleanup. Đừng chỉ kiểm tra `peerId`.
- Rà lại các điểm tiếp tục sau `await` trong `#addPeer()` để tác vụ đã hết hiệu
  lực không tiếp tục thay đổi phiên mới hoặc chạy phần cấu hình không còn cần thiết.
- Giữ hành vi dọn và báo lỗi phù hợp đối với lỗi thuộc phiên hiện tại; không
  giải quyết bằng cách nuốt mọi exception hoặc bỏ toàn bộ cleanup.
- Cleanup của phiên cũ không được đóng peer mới, làm mất membership mới hoặc
  phát lỗi/trạng thái gây hiểu nhầm vào phiên hiện tại.

### Kiểm thử cần có

- Tác vụ cấu hình peer cũ reject sau leave/rejoin: map vẫn giữ đúng đối tượng peer mới.
- `members` vẫn chứa B, status vẫn `joined`, peer mới chưa bị đóng.
- Khi rời phiên mới sau đó, peer mới vẫn được đóng bình thường, không bị bỏ sót.
- Lỗi khởi tạo/cấu hình peer thuộc phiên hiện tại vẫn được xử lý đúng.

## 4. Hai regression test khởi điểm

Đoạn dưới là nội dung cho một file mới, ví dụ `tests/review-regression.test.js`.
Dùng helper hiện có; `scripts/test.mjs` tự nạp các file có đuôi `.test.js`.
Đây là test bổ sung, không thay thế các test cũ. Có thể điều chỉnh tổ chức file
nhưng phải giữ tình huống và assertion thể hiện hành vi mong đợi.

```js
import test from "node:test";
import assert from "node:assert/strict";
import { MediaManager } from "../src/index.js";
import { Hub, client, TestPeer } from "./mesh-helpers.js";
import { Track, Stream, streamFactory, deferred } from "./helpers.js";

test("review: stop immediately releases mic while camera is pending", async () => {
  const camera = deferred();
  const cameraRequested = deferred();
  const mic = new Track("audio");
  const media = new MediaManager({
    createStream: streamFactory,
    mediaDevices: {
      getUserMedia(constraints) {
        if (constraints.audio) return Promise.resolve(new Stream([mic]));
        cameraRequested.resolve();
        return camera.promise;
      }
    }
  });
  const capture = media.start();
  // Observe rejection immediately, including implementations that cancel early.
  const outcome = capture.then(
    () => ({ resolved: true }),
    error => ({ resolved: false, code: error.code })
  );
  await cameraRequested.promise;
  media.stop();
  // Capture the state BEFORE unblocking camera; checking only afterward hides the bug.
  const micStateImmediatelyAfterStop = mic.readyState;
  const lateCamera = new Track("video");
  camera.resolve(new Stream([lateCamera]));
  try {
    assert.deepEqual(await outcome, { resolved: false, code: "CANCELLED" });
    assert.equal(micStateImmediatelyAfterStop, "ended");
    assert.equal(lateCamera.readyState, "ended");
    assert.equal(media.stream, null);
  } finally {
    media.stop();
  }
});

test("review: old peer failure cannot remove the peer after rejoin", async () => {
  const hub = new Hub();
  const a = client(hub);
  const b = client(hub);
  const oldBitrate = deferred();
  const oldBitrateStarted = deferred();
  let first = true;
  let newPeer;
  a.mesh.createPeer = options => {
    const peer = new TestPeer(options);
    if (first) {
      first = false;
      peer.setVideoBitrate = () => {
        oldBitrateStarted.resolve();
        return oldBitrate.promise;
      };
    }
    return peer;
  };
  try {
    await a.mesh.create({ displayName: "A" });
    await b.mesh.join({ roomId: "ABCDEF", displayName: "B" });
    await oldBitrateStarted.promise;
    const oldEvents = a.mesh.eventQueue;
    const peerId = b.mesh.selfId;
    await a.mesh.leave();
    await a.mesh.join({ roomId: "ABCDEF", displayName: "A again" });
    newPeer = a.mesh.peers.get(peerId);
    assert.ok(newPeer);
    oldBitrate.reject(new Error("old sender failed after rejoin"));
    await oldEvents;
    assert.ok(a.mesh.peers.get(peerId) === newPeer);
    assert.equal(a.mesh.members.has(peerId), true);
    assert.equal(a.mesh.status, "joined");
    assert.equal(Boolean(newPeer.closed), false);
    await a.mesh.leave();
    assert.equal(newPeer.closed, true);
  } finally {
    a.mesh.dispose();
    b.mesh.dispose();
    // Also clean an orphan if the current implementation fails the assertion.
    newPeer?.close();
  }
});
```

Lưu ý: code block đầu tiên trong tài liệu chỉ minh họa nhánh lỗi. Code block
thứ hai là hai test đầy đủ. Chạy test trên bản chưa sửa phải thấy cả hai test
regression thất bại; sau khi sửa, cả hai phải đạt mà không làm yếu assertion.

Reviewer đã chạy chính hai test mẫu này trên bản chưa sửa: test thứ nhất thất bại
vì mic vẫn `live`; test thứ hai thất bại vì map không còn giữ peer mới. Đây là
kết quả mong đợi ở bước tái hiện lỗi, không phải kết quả nghiệm thu sau sửa.

## 5. Quy trình kiểm chứng và điều kiện hoàn thành

1. Đọc `src/media/MediaManager.js`, `src/webrtc/MeshClient.js`, các test/helper
   liên quan, `docs/PROGRESS.md`, `docs/TESTING.md` và hợp đồng UI/Core.
2. Bổ sung regression test, chạy trước khi sửa để xác nhận đúng hai lỗi.
3. Sửa code với phạm vi phù hợp, thêm các trường hợp biên cần thiết nêu trên.
4. Chạy `npm test`, `npm run check`, `npm run test:browser` và kiểm tra diff.
   Sau khi thêm test, số lượng test/file có thể tăng; ghi đúng số thực tế.
5. Nếu môi trường chặn khởi chạy browser, ghi rõ lệnh, lỗi và phần chưa chạy được.
   Kết quả browser cũ không thay cho kiểm tra bản vừa sửa; không tự ghi PASS.
6. Ghi từng lỗi, cách sửa, regression test và kết quả thực chạy vào
   `docs/PROGRESS.md`; cập nhật `docs/TESTING.md` nếu thay đổi bằng chứng/checklist.
   Chỉ cập nhật hợp đồng nếu API hoặc hành vi tích hợp thực sự thay đổi.
7. Báo lại file đã sửa, hành vi trước/sau, kết quả kiểm tra và giới hạn còn lại.

Hoàn thành yêu cầu này khi hai lỗi đã được sửa, test hồi quy chứng minh được
hành vi trước/sau, các kiểm tra phù hợp đạt và tài liệu đã được cập nhật trung thực.
Browser harness dùng WebRTC thật với media tổng hợp/signaling trong bộ nhớ;
không suy kết quả đó thành chứng nhận backend/UI thật, capture thiết bị thật,
NAT/TURN hoặc chất lượng cuộc gọi bảy máy. Việc nghiệm thu tích hợp thực tế vẫn
cần nhóm phối hợp như đã ghi trong roadmap.
