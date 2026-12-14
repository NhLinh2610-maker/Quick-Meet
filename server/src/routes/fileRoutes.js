const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const express = require("express");
const multer = require("multer");
const config = require("../config");
const store = require("../store/roomStore");

const router = express.Router();

function extractPeerId(req) {
  const fromHeader = req.get("x-peer-id");
  const fromQuery = typeof req.query.peerId === "string" ? req.query.peerId : "";
  return (fromHeader || fromQuery || "").trim();
}

// Khắc phục lỗi vỡ font tiếng Việt khi Multer đọc tên file gốc theo chuẩn Latin-1
function decodeOriginalName(rawName) {
  if (!rawName || typeof rawName !== "string") return "file";
  const baseName = path.basename(rawName);
  if (/[^\u0000-\u00ff]/.test(baseName)) {
    return baseName;
  }
  const utf8Name = Buffer.from(baseName, "latin1").toString("utf8");
  return utf8Name.includes("\uFFFD") ? baseName : utf8Name;
}

function toPublicFileMeta(roomId, meta) {
  return {
    fileId: meta.fileId,
    name: meta.originalName,
    size: meta.size,
    mimeType: meta.mimeType,
    downloadUrl: `/api/rooms/${roomId}/files/${meta.fileId}`,
    senderId: meta.senderId,
    senderName: meta.senderName,
    uploadedAt: meta.uploadedAt
  };
}

// Middleware xác thực phòng và thành viên trước khi cho Multer ghi file xuống đĩa
function requireRoomMember(req, res, next) {
  const roomId = store.normalizeRoomId(req.params.roomId);
  const peerId = extractPeerId(req);

  const room = store.rooms.get(roomId);
  if (!room) {
    return res.status(404).json({
      ok: false,
      error: { code: "ROOM_NOT_FOUND", message: "Phòng không tồn tại hoặc đã hết hạn." }
    });
  }

  const peer = peerId ? room.peers.get(peerId) : null;
  if (!peer) {
    return res.status(403).json({
      ok: false,
      error: { code: "NOT_IN_ROOM", message: "Thiếu x-peer-id hoặc bạn không thuộc phòng này." }
    });
  }

  req.room = room;
  req.peer = peer;
  return next();
}

const storage = multer.diskStorage({
  destination(req, file, cb) {
    const dir = store.getRoomUploadDir(req.room.roomId);
    fs.promises
      .mkdir(dir, { recursive: true })
      .then(() => cb(null, dir))
      .catch((err) => cb(err));
  },
  filename(req, file, cb) {
    // Lưu bằng UUID trên ổ đĩa, tuyệt đối không dùng tên gốc người dùng tải lên
    cb(null, crypto.randomUUID());
  }
});

const uploadSingle = multer({
  storage,
  limits: {
    fileSize: config.maxFileSizeBytes,
    files: 1
  }
}).single("file");

// 1. Upload file vào phòng: POST /api/rooms/:roomId/files
router.post("/:roomId/files", requireRoomMember, (req, res) => {
  uploadSingle(req, res, async (err) => {
    if (err) {
      if (err instanceof multer.MulterError) {
        if (err.code === "LIMIT_FILE_SIZE") {
          return res.status(413).json({
            ok: false,
            error: {
              code: "FILE_TOO_LARGE",
              message: `File vượt quá giới hạn tối đa ${Math.round(config.maxFileSizeBytes / (1024 * 1024))} MB.`
            }
          });
        }
        return res.status(400).json({
          ok: false,
          error: { code: "INVALID_INPUT", message: `Lỗi upload file: ${err.message}` }
        });
      }
      console.error("[File Upload Error]", err);
      return res.status(500).json({
        ok: false,
        error: { code: "INTERNAL_ERROR", message: "Không thể lưu tệp lên máy chủ." }
      });
    }

    if (!req.file) {
      return res.status(400).json({
        ok: false,
        error: { code: "INVALID_INPUT", message: "Thiếu trường tệp 'file' trong multipart/form-data." }
      });
    }

    const room = store.rooms.get(req.room.roomId);
    if (!room) {
      await fs.promises.rm(req.file.path, { force: true }).catch(() => {});
      return res.status(404).json({
        ok: false,
        error: { code: "ROOM_NOT_FOUND", message: "Phòng đã hết hạn trong quá trình tải lên." }
      });
    }

    // Kiểm tra tổng dung lượng lưu trữ của cả phòng
    if (room.totalStorageBytes + req.file.size > config.maxRoomStorageBytes) {
      await fs.promises.rm(req.file.path, { force: true }).catch(() => {});
      return res.status(413).json({
        ok: false,
        error: {
          code: "ROOM_STORAGE_FULL",
          message: `Tổng dung lượng file của phòng vượt quá ${Math.round(config.maxRoomStorageBytes / (1024 * 1024))} MB.`
        }
      });
    }

    const fileId = req.file.filename;
    const uploadedAt = Date.now();
    const meta = {
      fileId,
      originalName: decodeOriginalName(req.file.originalname),
      storedName: req.file.filename,
      filePath: req.file.path,
      mimeType: req.file.mimetype || "application/octet-stream",
      size: req.file.size,
      senderId: req.peer.peerId,
      senderName: req.peer.displayName,
      uploadedAt
    };

    room.files.set(fileId, meta);
    room.totalStorageBytes += meta.size;

    const publicFile = toPublicFileMeta(room.roomId, meta);

    // Phát thông báo thẻ file mới qua Socket.IO cho cả phòng
    const io = req.app.get("io");
    if (io) {
      io.to(room.roomId).emit("chat:file", {
        roomId: room.roomId,
        id: crypto.randomUUID(),
        senderId: req.peer.peerId,
        senderName: req.peer.displayName,
        file: publicFile,
        timestamp: uploadedAt
      });
    }

    console.log(
      `[Room ${room.roomId}] File uploaded: "${meta.originalName}" (${meta.size} bytes) by ${req.peer.displayName}`
    );

    return res.status(201).json({
      ok: true,
      file: publicFile
    });
  });
});

// 2. Lấy danh sách file hiện có trong phòng: GET /api/rooms/:roomId/files
router.get("/:roomId/files", requireRoomMember, (req, res) => {
  const files = Array.from(req.room.files.values()).map((meta) =>
    toPublicFileMeta(req.room.roomId, meta)
  );
  return res.json({ ok: true, files });
});

// 3. Tải file theo yêu cầu (On-demand): GET /api/rooms/:roomId/files/:fileId
router.get("/:roomId/files/:fileId", requireRoomMember, (req, res) => {
  const fileId = typeof req.params.fileId === "string" ? req.params.fileId.trim() : "";
  const meta = req.room.files.get(fileId);

  if (!meta) {
    return res.status(404).json({
      ok: false,
      error: { code: "FILE_NOT_FOUND", message: "Tệp không tồn tại hoặc đã bị xóa." }
    });
  }

  if (!fs.existsSync(meta.filePath)) {
    req.room.files.delete(fileId);
    return res.status(404).json({
      ok: false,
      error: { code: "FILE_NOT_FOUND", message: "Tệp không còn trên ổ đĩa máy chủ." }
    });
  }

  // res.download tự gắn Content-Disposition: attachment kèm tên gốc cho Web và Android OkHttp
  return res.download(meta.filePath, meta.originalName, (err) => {
    if (err && !res.headersSent) {
      console.error("[File Download Error]", err.message);
      res.status(500).json({
        ok: false,
        error: { code: "INTERNAL_ERROR", message: "Lỗi trong quá trình tải tệp." }
      });
    }
  });
});

module.exports = router;
