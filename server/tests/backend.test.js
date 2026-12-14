const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { io } = require("socket.io-client");

const TEST_PORT = 3456;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
const SERVER_ROOT = path.resolve(__dirname, "..");
const TEST_UPLOAD_DIR = path.join(SERVER_ROOT, "uploads-test");

let serverProc = null;
const openedSockets = [];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForServerReady(timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE_URL}/health`);
      if (res.ok) return;
    } catch {
      // Server chưa khởi động xong
    }
    await sleep(100);
  }
  throw new Error("Server test không phản hồi /health kịp thời gian.");
}

function connectClient() {
  return new Promise((resolve, reject) => {
    const socket = io(BASE_URL, {
      transports: ["websocket"],
      reconnection: false,
      timeout: 3000
    });
    openedSockets.push(socket);
    socket.once("connect", () => resolve(socket));
    socket.once("connect_error", reject);
  });
}

function emitAck(socket, event, payload) {
  return new Promise((resolve) => {
    socket.timeout(3000).emit(event, payload, (err, res) => {
      if (err) {
        resolve({ ok: false, error: { code: "ACK_TIMEOUT", message: err.message } });
      } else {
        resolve(res);
      }
    });
  });
}

function waitForEvent(socket, event, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timeout chờ sự kiện ${event}`));
    }, timeoutMs);
    socket.once(event, (data) => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

function cleanupSockets(list) {
  for (const s of list) {
    if (s && s.connected) s.disconnect();
  }
}

describe("Quick-Meet Backend Integration Tests", () => {
  before(async () => {
    serverProc = spawn(process.execPath, ["src/server.js"], {
      cwd: SERVER_ROOT,
      env: {
        ...process.env,
        PORT: String(TEST_PORT),
        MAX_PEERS: "10",
        ROOM_CLEANUP_DELAY_MS: "500",
        MAX_FILE_SIZE_MB: "1",
        MAX_ROOM_STORAGE_MB: "2",
        UPLOAD_DIR: "uploads-test"
      },
      stdio: "pipe"
    });
    await waitForServerReady();
  });

  after(async () => {
    cleanupSockets(openedSockets);
    if (serverProc) {
      serverProc.kill();
      await sleep(200);
    }
    await fs.promises.rm(TEST_UPLOAD_DIR, { recursive: true, force: true });
  });

  it("1. Health check trả đúng cấu hình sức chứa 10 người", async () => {
    const res = await fetch(`${BASE_URL}/health`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.maxPeers, 10);
  });

  it("2. Phòng cho phép tối đa 10 người, người thứ 11 nhận ROOM_FULL và hỗ trợ idempotent", async () => {
    const clients = [];
    for (let i = 0; i < 11; i++) {
      clients.push(await connectClient());
    }

    const createRes = await emitAck(clients[0], "room:create", {
      displayName: "  User 1  ",
      mediaState: { micEnabled: true, cameraEnabled: false, availability: { microphone: true, camera: false } }
    });
    assert.equal(createRes.ok, true);
    assert.equal(createRes.roomId.length, 6);
    const roomId = createRes.roomId;

    // 9 người tiếp theo (tổng 10 người) đều vào thành công
    for (let i = 1; i < 10; i++) {
      const joinRes = await emitAck(clients[i], "room:join", {
        roomId: roomId.toLowerCase(), // Test tự động uppercase
        displayName: `User ${i + 1}`,
        mediaState: {}
      });
      assert.equal(joinRes.ok, true);
      assert.equal(joinRes.peers.length, i);
    }

    // Người thứ 11 bị từ chối với ROOM_FULL
    const fullRes = await emitAck(clients[10], "room:join", {
      roomId,
      displayName: "User 11",
      mediaState: {}
    });
    assert.equal(fullRes.ok, false);
    assert.equal(fullRes.error.code, "ROOM_FULL");

    // Join lặp cùng phòng (idempotent) vẫn trả ok: true
    const repeatJoin = await emitAck(clients[0], "room:join", {
      roomId,
      displayName: "User 1",
      mediaState: {}
    });
    assert.equal(repeatJoin.ok, true);

    // Leave lặp nhiều lần (idempotent) vẫn trả ok: true
    const leave1 = await emitAck(clients[0], "room:leave", { roomId });
    const leave2 = await emitAck(clients[0], "room:leave", { roomId });
    assert.equal(leave1.ok, true);
    assert.equal(leave2.ok, true);

    cleanupSockets(clients);
  });

  it("3. Relay webrtc:signal đúng người nhận và đồng bộ presence:update", async () => {
    const c1 = await connectClient();
    const c2 = await connectClient();

    const { roomId } = await emitAck(c1, "room:create", { displayName: "An", mediaState: {} });
    await emitAck(c2, "room:join", { roomId, displayName: "Binh", mediaState: {} });

    // Test webrtc:signal
    const signalPromise = waitForEvent(c2, "webrtc:signal");
    c1.emit("webrtc:signal", {
      roomId,
      to: c2.id,
      payload: { type: "offer", sdp: "v=0-fake-sdp" }
    });
    const receivedSignal = await signalPromise;
    assert.equal(receivedSignal.from, c1.id);
    assert.equal(receivedSignal.payload.sdp, "v=0-fake-sdp");

    // Test presence:update (ép sharing=false nếu không phải chủ share, ép cameraEnabled=false nếu availability=false)
    const presencePromise = waitForEvent(c2, "presence:updated");
    c1.emit("presence:update", {
      roomId,
      mediaState: {
        micEnabled: true,
        cameraEnabled: true,
        availability: { microphone: true, camera: false },
        sharing: true
      }
    });
    const presence = await presencePromise;
    assert.equal(presence.peerId, c1.id);
    assert.equal(presence.mediaState.micEnabled, true);
    assert.equal(presence.mediaState.cameraEnabled, false);
    assert.equal(presence.mediaState.sharing, false);

    cleanupSockets([c1, c2]);
  });

  it("4. Đua quyền share màn hình độc quyền (SHARE_BUSY) và tự thu hồi khi disconnect", async () => {
    const c1 = await connectClient();
    const c2 = await connectClient();

    const { roomId } = await emitAck(c1, "room:create", { displayName: "A", mediaState: {} });
    await emitAck(c2, "room:join", { roomId, displayName: "B", mediaState: {} });

    // Hai người xin share cùng thời điểm
    const [r1, r2] = await Promise.all([
      emitAck(c1, "share:request", { roomId }),
      emitAck(c2, "share:request", { roomId })
    ]);

    const winnerRes = r1.ok ? r1 : r2;
    const loserRes = r1.ok ? r2 : r1;
    const winnerSocket = r1.ok ? c1 : c2;
    const loserSocket = r1.ok ? c2 : c1;

    assert.equal(winnerRes.ok, true);
    assert.ok(typeof winnerRes.token === "string" && winnerRes.token.length > 0);
    assert.equal(loserRes.ok, false);
    assert.equal(loserRes.error.code, "SHARE_BUSY");

    // Nhả quyền bằng token giả -> không được phép thu hồi quyền chủ share
    const fakeRelease = await emitAck(winnerSocket, "share:release", { roomId, token: "wrong-token" });
    assert.equal(fakeRelease.ok, true);
    assert.equal(fakeRelease.shareState.ownerId, winnerSocket.id);

    // Chủ share mất kết nối đột ngột -> server tự phát share:state với ownerId = null
    const revokePromise = waitForEvent(loserSocket, "share:state");
    winnerSocket.disconnect();
    const revokedState = await revokePromise;
    assert.equal(revokedState.ownerId, null);

    cleanupSockets([c1, c2]);
  });

  it("5. Chat văn bản thời gian thực và chặn tin nhắn rỗng", async () => {
    const c1 = await connectClient();
    const c2 = await connectClient();

    const { roomId } = await emitAck(c1, "room:create", { displayName: "Minh", mediaState: {} });
    await emitAck(c2, "room:join", { roomId, displayName: "Lan", mediaState: {} });

    const invalidChat = await emitAck(c1, "chat:send", { roomId, text: "    " });
    assert.equal(invalidChat.ok, false);
    assert.equal(invalidChat.error.code, "INVALID_INPUT");

    const msgPromise = waitForEvent(c2, "chat:message");
    const sendRes = await emitAck(c1, "chat:send", { roomId, text: "Chào cả nhóm!" });
    assert.equal(sendRes.ok, true);

    const msg = await msgPromise;
    assert.equal(msg.senderId, c1.id);
    assert.equal(msg.senderName, "Minh");
    assert.equal(msg.text, "Chào cả nhóm!");

    cleanupSockets([c1, c2]);
  });

  it("6. Upload/Download file tiếng Việt, bắn chat:file, chặn người lạ & chặn file quá dung lượng", async () => {
    const c1 = await connectClient();
    const c2 = await connectClient();

    const { roomId } = await emitAck(c1, "room:create", { displayName: "Huy", mediaState: {} });
    await emitAck(c2, "room:join", { roomId, displayName: "Nam", mediaState: {} });

    // Upload hợp lệ kèm theo dõi event chat:file ở máy c2
    const fileEventPromise = waitForEvent(c2, "chat:file");
    const form = new FormData();
    form.append("file", new Blob(["Nội dung báo cáo Quick-Meet"], { type: "text/plain" }), "Báo cáo.txt");

    const uploadRes = await fetch(`${BASE_URL}/api/rooms/${roomId}/files`, {
      method: "POST",
      headers: { "x-peer-id": c1.id },
      body: form
    });
    const uploadJson = await uploadRes.json();
    assert.equal(uploadRes.status, 201);
    assert.equal(uploadJson.ok, true);
    assert.equal(uploadJson.file.name, "Báo cáo.txt");

    const chatFileEvent = await fileEventPromise;
    assert.equal(chatFileEvent.file.fileId, uploadJson.file.fileId);

    // c2 tải file về đúng nội dung và có Content-Disposition attachment
    const dlRes = await fetch(`${BASE_URL}${uploadJson.file.downloadUrl}`, {
      headers: { "x-peer-id": c2.id }
    });
    assert.equal(dlRes.status, 200);
    assert.match(dlRes.headers.get("content-disposition") || "", /attachment/i);
    assert.equal(await dlRes.text(), "Nội dung báo cáo Quick-Meet");

    // Người ngoài phòng bị chặn 403 NOT_IN_ROOM
    const forbiddenRes = await fetch(`${BASE_URL}${uploadJson.file.downloadUrl}`, {
      headers: { "x-peer-id": "outsider-id" }
    });
    assert.equal(forbiddenRes.status, 403);

    // File vượt trần 1MB bị chặn 413 FILE_TOO_LARGE
    const bigForm = new FormData();
    bigForm.append("file", new Blob([Buffer.alloc(1.2 * 1024 * 1024, "a")]), "heavy.bin");
    const bigRes = await fetch(`${BASE_URL}/api/rooms/${roomId}/files`, {
      method: "POST",
      headers: { "x-peer-id": c1.id },
      body: bigForm
    });
    const bigJson = await bigRes.json();
    assert.equal(bigRes.status, 413);
    assert.equal(bigJson.error.code, "FILE_TOO_LARGE");

    cleanupSockets([c1, c2]);
  });

  it("7. Hủy đếm ngược khi có người vào lại và xóa sạch phòng + thư mục đĩa khi hết thời gian", async () => {
    const c1 = await connectClient();
    const { roomId } = await emitAck(c1, "room:create", { displayName: "Owner", mediaState: {} });

    // Upload 1 file vào phòng
    const form = new FormData();
    form.append("file", new Blob(["temp data"]), "temp.txt");
    const upRes = await fetch(`${BASE_URL}/api/rooms/${roomId}/files`, {
      method: "POST",
      headers: { "x-peer-id": c1.id },
      body: form
    });
    const { file } = await upRes.json();

    const roomDir = path.join(TEST_UPLOAD_DIR, roomId);
    assert.equal(fs.existsSync(roomDir), true);

    // Người cuối rời phòng -> kích hoạt đếm ngược 500ms
    await emitAck(c1, "room:leave", { roomId });
    await sleep(200);

    // Người mới vào lại trước khi hết 500ms -> hủy đếm ngược, file vẫn còn
    const c2 = await connectClient();
    const rejoin = await emitAck(c2, "room:join", { roomId, displayName: "Returner", mediaState: {} });
    assert.equal(rejoin.ok, true);

    await sleep(450); // Qua mốc 500ms ban đầu nhưng phòng không bị xóa
    const listRes = await fetch(`${BASE_URL}/api/rooms/${roomId}/files`, {
      headers: { "x-peer-id": c2.id }
    });
    const listJson = await listRes.json();
    assert.equal(listRes.status, 200);
    assert.equal(listJson.files.length, 1);
    assert.equal(listJson.files[0].fileId, file.fileId);

    // Người cuối rời hẳn và đợi quá 500ms -> xóa sạch cả RAM lẫn thư mục ổ đĩa
    await emitAck(c2, "room:leave", { roomId });
    await sleep(700);

    const c3 = await connectClient();
    const expiredJoin = await emitAck(c3, "room:join", { roomId, displayName: "Late", mediaState: {} });
    assert.equal(expiredJoin.ok, false);
    assert.equal(expiredJoin.error.code, "ROOM_NOT_FOUND");
    assert.equal(fs.existsSync(roomDir), false);

    cleanupSockets([c1, c2, c3]);
  });
});
