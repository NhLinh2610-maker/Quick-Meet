const store = require("../store/roomStore");

function registerSignalHandlers(io, socket) {
  // 1. Chuyển tiếp tín hiệu WebRTC (SDP / ICE / Metadata 4 nguồn)
  socket.on("webrtc:signal", (data) => {
    const roomId = store.normalizeRoomId(data?.roomId);
    const to = typeof data?.to === "string" ? data.to : "";
    const signalPayload = data?.payload;

    if (!roomId || !to || !signalPayload || typeof signalPayload !== "object") {
      socket.emit("signal:error", {
        code: "INVALID_INPUT",
        message: "Gói tin webrtc:signal không hợp lệ."
      });
      return;
    }

    const currentRoomId = store.socketToRoom.get(socket.id);
    if (currentRoomId !== roomId) {
      socket.emit("signal:error", {
        code: "NOT_IN_ROOM",
        message: "Bạn không thuộc phòng này."
      });
      return;
    }

    const room = store.rooms.get(roomId);
    if (!room || !room.peers.has(socket.id) || !room.peers.has(to)) {
      socket.emit("signal:error", {
        code: "INVALID_INPUT",
        message: "Người nhận không tồn tại trong phòng."
      });
      return;
    }

    io.to(to).emit("webrtc:signal", {
      roomId,
      from: socket.id,
      payload: signalPayload
    });
  });

  // 2. Đồng bộ trạng thái bật/tắt mic & camera (Presence)
  socket.on("presence:update", (data) => {
    const roomId = store.normalizeRoomId(data?.roomId);
    const currentRoomId = store.socketToRoom.get(socket.id);
    if (!roomId || currentRoomId !== roomId) return;

    const room = store.rooms.get(roomId);
    const peer = room?.peers.get(socket.id);
    if (!peer) return;

    // Trạng thái sharing luôn lấy theo quyền thật trên server, không cho client tự sửa
    const isCurrentSharer = room.shareState.ownerId === socket.id;
    const nextMediaState = store.sanitizeMediaState(data?.mediaState, isCurrentSharer);

    peer.mediaState = nextMediaState;

    io.to(roomId).emit("presence:updated", {
      roomId,
      peerId: socket.id,
      mediaState: nextMediaState
    });
  });
}

module.exports = registerSignalHandlers;
