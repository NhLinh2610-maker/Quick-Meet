const http = require("http");
const express = require("express");
const cors = require("cors");
const config = require("./config");
const store = require("./store/roomStore");
const { initSocketServer, corsOriginValidator } = require("./socket");
const fileRoutes = require("./routes/fileRoutes");
const iceRoutes = require("./routes/iceRoutes");

async function bootstrap() {
  await store.resetUploadDir();

  const app = express();
  app.use(express.json());
  app.use(
    cors({
      origin: corsOriginValidator,
      exposedHeaders: ["Content-Disposition"]
    })
  );

  app.get("/health", (req, res) => {
    res.json({
      ok: true,
      env: config.env,
      maxPeers: config.maxPeers,
      activeRooms: store.rooms.size
    });
  });

  // REST API chia sẻ file tạm theo phòng (Web fetch & Android OkHttp)
  app.use("/api/rooms", fileRoutes);
  app.use("/api/ice-servers", iceRoutes);

  // Route hỗ trợ soi RAM khi phát triển
  if (config.env !== "production") {
    app.get("/debug/rooms", (req, res) => {
      res.json({
        ok: true,
        rooms: store.getDebugSnapshot()
      });
    });
  }

  const httpServer = http.createServer(app);
  const io = initSocketServer(httpServer);
  app.set("io", io);

  httpServer.listen(config.port, config.host, () => {
    console.log(`Quick-Meet Backend listening at http://${config.host}:${config.port}`);
  });
}

bootstrap().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
