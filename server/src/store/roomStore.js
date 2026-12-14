const fs = require("fs");
const path = require("path");
const config = require("../config");

const rooms = new Map();        // roomId -> Room
const socketToRoom = new Map(); // socket.id -> roomId

function normalizeRoomId(raw) {
  return typeof raw === "string" ? raw.trim().toUpperCase() : "";
}

function normalizeDisplayName(raw) {
  return typeof raw === "string" ? raw.trim() : "";
}

function sanitizeMediaState(raw, isSharing = false) {
  const micAvail = Boolean(raw?.availability?.microphone);
  const camAvail = Boolean(raw?.availability?.camera);

  return {
    micEnabled: micAvail ? Boolean(raw?.micEnabled) : false,
    cameraEnabled: camAvail ? Boolean(raw?.cameraEnabled) : false,
    availability: {
      microphone: micAvail,
      camera: camAvail
    },
    sharing: Boolean(isSharing)
  };
}

function generateRoomId() {
  const chars = config.roomCodeChars;
  let id = "";
  do {
    id = "";
    for (let i = 0; i < config.roomCodeLength; i++) {
      id += chars[Math.floor(Math.random() * chars.length)];
    }
  } while (rooms.has(id));
  return id;
}

function getPublicShareState(room) {
  return {
    revision: room.shareState.revision,
    ownerId: room.shareState.ownerId
  };
}

function getRoomUploadDir(roomId) {
  return path.join(config.uploadDir, roomId);
}

// Dọn toàn bộ file/thư mục tạm cũ khi server khởi động (giữ lại .gitkeep)
async function resetUploadDir() {
  await fs.promises.mkdir(config.uploadDir, { recursive: true });
  const entries = await fs.promises.readdir(config.uploadDir);
  await Promise.all(
    entries
      .filter((name) => name !== ".gitkeep")
      .map((name) =>
        fs.promises.rm(path.join(config.uploadDir, name), {
          recursive: true,
          force: true
        })
      )
  );
}

function createRoom(creatorSocketId, displayName, rawMediaState) {
  const roomId = generateRoomId();
  const mediaState = sanitizeMediaState(rawMediaState);

  const room = {
    roomId,
    peers: new Map(),
    shareState: {
      revision: 0,
      ownerId: null,
      token: null
    },
    files: new Map(),
    totalStorageBytes: 0,
    cleanupTimer: null
  };

  room.peers.set(creatorSocketId, {
    peerId: creatorSocketId,
    displayName,
    mediaState
  });

  rooms.set(roomId, room);
  socketToRoom.set(creatorSocketId, roomId);
  return room;
}

function cancelCleanupTimer(room) {
  if (room.cleanupTimer) {
    clearTimeout(room.cleanupTimer);
    room.cleanupTimer = null;
    console.log(`[Room ${room.roomId}] Có người vào lại -> Hủy đếm ngược xóa phòng.`);
  }
}

function scheduleRoomCleanup(room) {
  cancelCleanupTimer(room);
  room.cleanupTimer = setTimeout(async () => {
    const current = rooms.get(room.roomId);
    if (!current || current.peers.size > 0) return;

    rooms.delete(room.roomId);
    try {
      await fs.promises.rm(getRoomUploadDir(room.roomId), {
        recursive: true,
        force: true
      });
    } catch (err) {
      console.error(`[Room ${room.roomId}] Lỗi xóa thư mục tạm:`, err.message);
    }
    console.log(`[Room ${room.roomId}] Hết ${config.roomCleanupDelayMs / 1000}s trống -> Đã xóa phòng & file.`);
  }, config.roomCleanupDelayMs);

  console.log(`[Room ${room.roomId}] Phòng trống -> Đếm ngược ${config.roomCleanupDelayMs / 1000}s...`);
}

// Xóa một thành viên khỏi phòng; trả về thông tin để handler phát sự kiện Socket.IO
function removePeer(peerId) {
  const roomId = socketToRoom.get(peerId);
  if (!roomId) return null;

  socketToRoom.delete(peerId);
  const room = rooms.get(roomId);
  if (!room || !room.peers.has(peerId)) return null;

  room.peers.delete(peerId);

  let shareRevoked = false;
  if (room.shareState.ownerId === peerId) {
    room.shareState.ownerId = null;
    room.shareState.token = null;
    room.shareState.revision += 1;
    shareRevoked = true;
  }

  if (room.peers.size === 0) {
    scheduleRoomCleanup(room);
  }

  return {
    room,
    shareRevoked,
    shareState: getPublicShareState(room)
  };
}

// Dùng cho route /debug/rooms soi trạng thái RAM
function getDebugSnapshot() {
  const list = [];
  for (const room of rooms.values()) {
    list.push({
      roomId: room.roomId,
      peerCount: room.peers.size,
      peers: Array.from(room.peers.values()),
      shareState: getPublicShareState(room),
      fileCount: room.files.size,
      totalStorageBytes: room.totalStorageBytes,
      hasCleanupTimer: Boolean(room.cleanupTimer)
    });
  }
  return list;
}

module.exports = {
  rooms,
  socketToRoom,
  normalizeRoomId,
  normalizeDisplayName,
  sanitizeMediaState,
  getPublicShareState,
  getRoomUploadDir,
  resetUploadDir,
  createRoom,
  cancelCleanupTimer,
  removePeer,
  getDebugSnapshot
};
