const { Server } = require("socket.io");
const config = require("../config");
const registerRoomHandlers = require("./roomHandlers");
const registerSignalHandlers = require("./signalHandlers");
const registerShareHandlers = require("./shareHandlers");
const registerChatHandlers = require("./chatHandlers");

function corsOriginValidator(origin, callback) {
  // Cho phép app Android Native (không gửi Origin) và các domain Web trong danh sách
  if (!origin || config.corsOrigins.includes(origin)) {
    return callback(null, true);
  }
  return callback(null, false);
}

function initSocketServer(httpServer) {
  const io = new Server(httpServer, {
    serveClient: true, // Phục vụ /socket.io/socket.io.js cho trang demo của TV2
    cors: {
      origin: corsOriginValidator,
      methods: ["GET", "POST"]
    }
  });

  io.on("connection", (socket) => {
    console.log(`Connected: ${socket.id}`);
    registerRoomHandlers(io, socket);
    registerSignalHandlers(io, socket);
    registerShareHandlers(io, socket);
    registerChatHandlers(io, socket);
  });

  return io;
}

module.exports = { initSocketServer, corsOriginValidator };
