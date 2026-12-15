const path = require("path");

function parseOrigins(raw) {
  if (!raw) {
    return ["http://localhost:5173", "http://127.0.0.1:5173"];
  }
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

const config = {
  env: process.env.NODE_ENV || "development",
  port: Number(process.env.PORT) || 3000,
  host: process.env.HOST || "0.0.0.0",
  corsOrigins: parseOrigins(process.env.CORS_ORIGINS),

  maxPeers: Number(process.env.MAX_PEERS) || 10,
  roomCleanupDelayMs: Number(process.env.ROOM_CLEANUP_DELAY_MS) || 60_000,
  roomCodeChars: "ABCDEFGHJKLMNPQRSTUVWXYZ23456789", // Bỏ O, 0, I, 1
  roomCodeLength: 6,

  maxFileSizeBytes: (Number(process.env.MAX_FILE_SIZE_MB) || 20) * 1024 * 1024,
  maxRoomStorageBytes: (Number(process.env.MAX_ROOM_STORAGE_MB) || 100) * 1024 * 1024,
  uploadDir: path.resolve(process.cwd(), process.env.UPLOAD_DIR || "uploads"),
  // Cấu hình Cloudflare Realtime TURN
  cloudflareTurnKeyId: (process.env.CLOUDFLARE_TURN_KEY_ID || "").trim(),
  cloudflareTurnApiToken: (process.env.CLOUDFLARE_TURN_API_TOKEN || "").trim(),
  cloudflareTurnTtl: Number(process.env.CLOUDFLARE_TURN_TTL || 86400)
};

module.exports = config;