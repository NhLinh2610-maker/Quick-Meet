const crypto = require("crypto");
const store = require("../store/roomStore");

function safeAck(ack) {
  return typeof ack === "function" ? ack : () => {};
}

function registerShareHandlers(io, socket) {
  // 1. Xin quyền chia sẻ màn hình (sau khi client đã chọn xong nguồn capture)
  socket.on("share:request", (data, ack) => {
    const reply = safeAck(ack);
    const roomId = store.normalizeRoomId(data?.roomId);
    const currentRoomId = store.socketToRoom.get(socket.id);

    if (!roomId || currentRoomId !== roomId) {
      return reply({
        ok: false,
        error: { code: "NOT_IN_ROOM", message: "Bạn không ở trong phòng này." }
      });
    }

    const room = store.rooms.get(roomId);
    const peer = room?.peers.get(socket.id);
    if (!room || !peer) {
      return reply({
        ok: false,
        error: { code: "ROOM_NOT_FOUND", message: "Phòng không tồn tại." }
      });
    }

    // Nếu đã có người đang share -> từ chối ngay để client dừng capture local
    if (room.shareState.ownerId !== null) {
      return reply({
        ok: false,
        error: { code: "SHARE_BUSY", message: "Đang có thành viên khác chia sẻ màn hình." }
      });
    }

    // Cấp quyền nguyên tử, tạo token bí mật chỉ trả cho chủ share
    const token = crypto.randomUUID();
    room.shareState.ownerId = socket.id;
    room.shareState.token = token;
    room.shareState.revision += 1;
    peer.mediaState.sharing = true;

    const publicShareState = store.getPublicShareState(room);

    // Phát trạng thái share mới cho cả phòng (không kèm token)
    io.to(roomId).emit("share:state", {
      roomId,
      ...publicShareState
    });

    console.log(`[Room ${roomId}] Share granted to ${peer.displayName} (${socket.id}), rev=${publicShareState.revision}`);
    return reply({
      ok: true,
      token,
      shareState: publicShareState
    });
  });

  // 2. Nhả quyền chia sẻ màn hình (idempotent / an toàn với token cũ)
  socket.on("share:release", (data, ack) => {
    const reply = safeAck(ack);
    const roomId = store.normalizeRoomId(data?.roomId);
    const token = typeof data?.token === "string" ? data.token : "";
    const currentRoomId = store.socketToRoom.get(socket.id);

    if (!roomId || currentRoomId !== roomId) {
      return reply({
        ok: false,
        error: { code: "NOT_IN_ROOM", message: "Bạn không ở trong phòng này." }
      });
    }

    const room = store.rooms.get(roomId);
    if (!room) {
      return reply({
        ok: false,
        error: { code: "ROOM_NOT_FOUND", message: "Phòng không tồn tại." }
      });
    }

    // Chỉ giải phóng khi khớp cả chủ sở hữu và token hiện tại; token cũ trả về no-op an toàn
    if (room.shareState.ownerId === socket.id && room.shareState.token === token) {
      room.shareState.ownerId = null;
      room.shareState.token = null;
      room.shareState.revision += 1;

      const peer = room.peers.get(socket.id);
      if (peer) {
        peer.mediaState.sharing = false;
      }

      const publicShareState = store.getPublicShareState(room);
      io.to(roomId).emit("share:state", {
        roomId,
        ...publicShareState
      });

      console.log(`[Room ${roomId}] Share released by ${socket.id}, rev=${publicShareState.revision}`);
      return reply({
        ok: true,
        shareState: publicShareState
      });
    }

    // Token cũ hoặc đã nhả trước đó -> trả về trạng thái hiện tại, không làm ảnh hưởng quyền người khác
    return reply({
      ok: true,
      shareState: store.getPublicShareState(room)
    });
  });
}

module.exports = registerShareHandlers;
