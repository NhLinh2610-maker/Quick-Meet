const crypto = require("crypto");
const store = require("../store/roomStore");

const MAX_TEXT_LENGTH = 2000;

function safeAck(ack) {
  return typeof ack === "function" ? ack : () => {};
}

function registerChatHandlers(io, socket) {
  socket.on("chat:send", (data, ack) => {
    const reply = safeAck(ack);
    const roomId = store.normalizeRoomId(data?.roomId);
    const currentRoomId = store.socketToRoom.get(socket.id);

    if (!roomId || currentRoomId !== roomId) {
      return reply({
        ok: false,
        error: { code: "NOT_IN_ROOM", message: "Bạn không thuộc phòng này." }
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

    const text = typeof data?.text === "string" ? data.text.trim() : "";
    if (text.length < 1 || text.length > MAX_TEXT_LENGTH) {
      return reply({
        ok: false,
        error: {
          code: "INVALID_INPUT",
          message: `Tin nhắn phải từ 1 đến ${MAX_TEXT_LENGTH} ký tự.`
        }
      });
    }

    const message = {
      roomId,
      id: crypto.randomUUID(),
      senderId: socket.id,
      senderName: peer.displayName,
      text,
      timestamp: Date.now()
    };

    // Phát cho toàn bộ phòng (bao gồm cả người gửi)
    io.to(roomId).emit("chat:message", message);
    return reply({ ok: true, message });
  });
}

module.exports = registerChatHandlers;
