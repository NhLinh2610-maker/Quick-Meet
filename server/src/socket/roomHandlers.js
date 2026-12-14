const config = require("../config");
const store = require("../store/roomStore");

function safeAck(ack) {
  return typeof ack === "function" ? ack : () => {};
}

function registerRoomHandlers(io, socket) {
  // Tạo phòng mới
  socket.on("room:create", (payload, ack) => {
    const reply = safeAck(ack);

    if (store.socketToRoom.has(socket.id)) {
      return reply({
        ok: false,
        error: { code: "ALREADY_IN_OTHER_ROOM", message: "Bạn đang ở trong một phòng khác." }
      });
    }

    const displayName = store.normalizeDisplayName(payload?.displayName);
    if (displayName.length < 1 || displayName.length > 50) {
      return reply({
        ok: false,
        error: { code: "INVALID_INPUT", message: "Tên hiển thị phải từ 1 đến 50 ký tự." }
      });
    }

    const room = store.createRoom(socket.id, displayName, payload?.mediaState);
    socket.join(room.roomId);

    console.log(`[Room ${room.roomId}] Created by "${displayName}" (${socket.id})`);
    return reply({
      ok: true,
      roomId: room.roomId,
      selfId: socket.id,
      peers: [],
      shareState: store.getPublicShareState(room)
    });
  });

  // Tham gia phòng có sẵn
  socket.on("room:join", (payload, ack) => {
    const reply = safeAck(ack);
    const roomId = store.normalizeRoomId(payload?.roomId);
    const displayName = store.normalizeDisplayName(payload?.displayName);

    if (!roomId || displayName.length < 1 || displayName.length > 50) {
      return reply({
        ok: false,
        error: { code: "INVALID_INPUT", message: "Mã phòng hoặc tên hiển thị không hợp lệ." }
      });
    }

    const currentRoomId = store.socketToRoom.get(socket.id);
    if (currentRoomId && currentRoomId !== roomId) {
      return reply({
        ok: false,
        error: { code: "ALREADY_IN_OTHER_ROOM", message: "Bạn đang ở trong một phòng khác." }
      });
    }

    const room = store.rooms.get(roomId);
    if (!room) {
      return reply({
        ok: false,
        error: { code: "ROOM_NOT_FOUND", message: "Phòng không tồn tại hoặc đã hết hạn." }
      });
    }

    // Join lặp cùng phòng (idempotent)
    if (currentRoomId === roomId && room.peers.has(socket.id)) {
      const otherPeers = Array.from(room.peers.values()).filter((p) => p.peerId !== socket.id);
      return reply({
        ok: true,
        roomId,
        selfId: socket.id,
        peers: otherPeers,
        shareState: store.getPublicShareState(room)
      });
    }

    if (room.peers.size >= config.maxPeers) {
      return reply({
        ok: false,
        error: { code: "ROOM_FULL", message: `Phòng đã đủ tối đa ${config.maxPeers} người.` }
      });
    }

    store.cancelCleanupTimer(room);

    const otherPeers = Array.from(room.peers.values());
    const mediaState = store.sanitizeMediaState(payload?.mediaState);

    room.peers.set(socket.id, {
      peerId: socket.id,
      displayName,
      mediaState
    });
    store.socketToRoom.set(socket.id, roomId);
    socket.join(roomId);

    socket.to(roomId).emit("peer:joined", {
      roomId,
      peerId: socket.id,
      displayName,
      mediaState
    });

    console.log(`[Room ${roomId}] "${displayName}" (${socket.id}) joined (${room.peers.size}/${config.maxPeers})`);
    return reply({
      ok: true,
      roomId,
      selfId: socket.id,
      peers: otherPeers,
      shareState: store.getPublicShareState(room)
    });
  });

  // Rời phòng chủ động (idempotent)
  socket.on("room:leave", (payload, ack) => {
    const reply = safeAck(ack);
    const requestedRoomId = store.normalizeRoomId(payload?.roomId);
    const currentRoomId = store.socketToRoom.get(socket.id);

    if (!currentRoomId) {
      return reply({ ok: true });
    }

    if (requestedRoomId && requestedRoomId !== currentRoomId) {
      return reply({
        ok: false,
        error: { code: "INVALID_INPUT", message: "Mã phòng rời không khớp với phòng hiện tại." }
      });
    }

    handleLeaveOrDisconnect(io, socket);
    return reply({ ok: true });
  });

  // Đóng tab / mất kết nối mạng
  socket.on("disconnect", (reason) => {
    handleLeaveOrDisconnect(io, socket);
    console.log(`Disconnected: ${socket.id} (${reason})`);
  });
}

function handleLeaveOrDisconnect(io, socket) {
  const result = store.removePeer(socket.id);
  if (!result) return;

  const { room, shareRevoked, shareState } = result;
  socket.leave(room.roomId);

  if (shareRevoked) {
    io.to(room.roomId).emit("share:state", {
      roomId: room.roomId,
      ...shareState
    });
  }

  socket.to(room.roomId).emit("peer:left", {
    roomId: room.roomId,
    peerId: socket.id
  });
}

module.exports = registerRoomHandlers;
