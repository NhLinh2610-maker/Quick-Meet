import { coreError } from "../utils/errors.js";

// The frontend owns this socket. ACK deadlines start only after connection.
export class SocketIoSignaling {
  constructor(socket, { ackTimeout = 5000, connectTimeout = 15000 } = {}) {
    if (!socket) throw coreError("INVALID_INPUT", "Cần socket Socket.IO.");
    Object.assign(this, { socket, ackTimeout, connectTimeout });
  }
  on(event, handler) {
    this.socket.on(event, handler);
    return () => this.socket.off(event, handler);
  }
  waitForConnected({ signal } = {}) {
    if (signal?.aborted) return Promise.reject(coreError("CANCELLED", "Đã hủy kết nối."));
    if (this.socket.connected) return Promise.resolve();
    return new Promise((resolve, reject) => {
      let timer;
      const cleanup = () => {
        clearTimeout(timer);
        this.socket.off("connect", connected);
        this.socket.off("connect_error", failed);
        signal?.removeEventListener("abort", aborted);
      };
      const connected = () => { cleanup(); resolve(); };
      const failed = error => { cleanup(); reject(coreError("SIGNALING_CONNECT", error.message, error)); };
      const aborted = () => { cleanup(); reject(coreError("CANCELLED", "Đã hủy kết nối.")); };
      this.socket.on("connect", connected);
      this.socket.on("connect_error", failed);
      signal?.addEventListener("abort", aborted, { once: true });
      timer = setTimeout(() => failed(coreError("CONNECT_TIMEOUT", "Chờ signaling quá lâu.")), this.connectTimeout);
      try { this.socket.connect(); } catch (error) { failed(error); }
    });
  }
  async request(event, payload, { signal } = {}) {
    await this.waitForConnected({ signal });
    if (signal?.aborted) throw coreError("CANCELLED", "Đã hủy yêu cầu.");
    const ack = await new Promise((resolve, reject) => {
      let timer, settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", aborted);
        this.socket.off("disconnect", disconnected);
      };
      const finish = (fn, value) => { if (!settled) { settled = true; cleanup(); fn(value); } };
      const aborted = () => finish(reject, coreError("CANCELLED", "Đã hủy yêu cầu."));
      const disconnected = () => finish(reject, coreError("SIGNALING_DISCONNECTED", "Mất kết nối signaling."));
      signal?.addEventListener("abort", aborted, { once: true });
      this.socket.on("disconnect", disconnected);
      timer = setTimeout(() => finish(reject, coreError("ACK_TIMEOUT", "Server chưa xác nhận " + event + ".")), this.ackTimeout);
      try {
        Promise.resolve(this.socket.timeout(this.ackTimeout).emitWithAck(event, payload))
          .then(value => finish(resolve, value), error => finish(reject, coreError("ACK_TIMEOUT", "Không nhận được ACK " + event + ".", error)));
      } catch (error) { finish(reject, error); }
    });
    if (ack?.ok === false) throw coreError(ack.error?.code ?? "SERVER_ERROR", ack.error?.message ?? "Server từ chối yêu cầu.");
    if (ack?.ok !== true) throw coreError("INVALID_ACK", "ACK " + event + " không hợp lệ.");
    return ack;
  }
  createRoom(payload, options) { return this.request("room:create", payload, options); }
  joinRoom(payload, options) { return this.request("room:join", payload, options); }
  leaveRoom(roomId, options) { return this.request("room:leave", { roomId }, options); }
  requestShare(roomId, options) { return this.request("share:request", { roomId }, options); }
  releaseShare(roomId, token, options) { return this.request("share:release", { roomId, token }, options); }
  sendPresence(roomId, mediaState) {
    if (!this.socket.connected) throw coreError("SIGNALING_DISCONNECTED", "Signaling chưa kết nối.");
    this.socket.emit("presence:update", { roomId, mediaState });
  }
  sendSignal({ roomId, to, payload }) {
    if (!this.socket.connected) throw coreError("SIGNALING_DISCONNECTED", "Signaling chưa kết nối.");
    this.socket.emit("webrtc:signal", { roomId, to, payload });
  }
  disconnect() { this.socket.disconnect(); }
}
