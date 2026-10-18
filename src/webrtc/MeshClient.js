import { Emitter } from "../utils/Emitter.js";
import { coreError, errorPayload } from "../utils/errors.js";
import { PeerConnection } from "./PeerConnection.js";
import { rtcConfiguration as defaultRtc, defaultVideoBitrate } from "../config/rtc.config.js";
import { StatsSampler } from "./StatsSampler.js";

const normalizeName = value => {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name || name.length > 50) throw coreError("INVALID_INPUT", "Tên phải có từ 1 đến 50 ký tự.");
  return name;
};
const normalizeRoom = value => {
  const room = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (!/^[A-HJ-NP-Z2-9]{6}$/.test(room)) throw coreError("INVALID_INPUT", "Mã phòng cần 6 ký tự chữ/số, không dùng O/0/I/1.");
  return room;
};

export class MeshClient extends Emitter {
  constructor({ signaling, media, screen, rtcConfiguration = defaultRtc, createPeer } = {}) {
    super();
    if (!signaling || !media || !screen) throw coreError("INVALID_INPUT", "Cần signaling, media và screen manager.");
    Object.assign(this, { signaling, media, screen, rtcConfiguration });
    this.createPeer = createPeer ?? (options => new PeerConnection(options));
    this.peers = new Map();
    this.members = new Map();
    this.roomId = this.selfId = null;
    this.displayName = null;
    this.status = "idle";
    this.shareState = { revision: -1, ownerId: null };
    this.bitrates = { camera: defaultVideoBitrate, screen: 2000000 };
    this.statsSampler = new StatsSampler();
    this.session = 0;
    this.sessionOffs = [];
    this.eventQueue = Promise.resolve();
    this.buffer = [];
    this.entryTask = null;
    this.shareTask = null;
    this.stopTask = null;
    this.leaveTask = null;
    this.shareToken = null;
    this.shareAttempt = 0;
    this.disposed = false;
    this.sourceOffs = [
      media.on("local-stream", stream => this.emit("local-stream", stream)),
      media.on("media-state", () => { this.#emitMedia(); this.#publishPresence(); }),
      screen.on("screen-stream", stream => {
        this.emit("screen-stream", stream);
        if (!stream && this.shareToken && this.status === "joined" && !this.stopTask) {
          this.stopScreenShare().catch(error => this.#report(error));
        }
      })
    ];
  }
  #report(error, peerId) {
    if (error.code !== "CANCELLED") this.emit("error", { ...errorPayload(error), ...(peerId ? { peerId } : {}) });
  }
  #assertUsable() { if (this.disposed) throw coreError("INVALID_STATE", "Client đã dispose."); }
  #mediaState() { return { ...this.media.getState(), sharing: Boolean(this.shareToken && this.screen.stream) }; }
  #presence() {
    const { micEnabled, cameraEnabled, availability, sharing } = this.#mediaState();
    return { micEnabled, cameraEnabled, availability, sharing };
  }
  #emitMedia() { this.emit("media-state", this.#mediaState()); }
  #publishPresence() {
    if (this.status !== "joined") return;
    try { this.signaling.sendPresence(this.roomId, this.#presence()); }
    catch (error) { this.#report(error); }
    this.#emitParticipants();
  }
  #emitSession() { this.emit("session-state", { status: this.status, roomId: this.roomId, selfId: this.selfId }); }
  #emitParticipants() { this.emit("participants", this.getState().participants); }
  getState() {
    return {
      status: this.status, roomId: this.roomId, selfId: this.selfId,
      participants: [
        ...(this.selfId ? [{ peerId: this.selfId, displayName: this.displayName, mediaState: this.#presence(), self: true }] : []),
        ...[...this.members.values()].map(member => ({ ...member, self: false }))
      ],
      mediaState: this.#mediaState(), shareState: { ...this.shareState }
    };
  }
  async prepareMedia(constraints) {
    this.#assertUsable();
    if (this.entryTask || !["idle", "ready", "preparing"].includes(this.status)) throw coreError("INVALID_STATE", "Không thể chuẩn bị lúc đang trong phiên.");
    const session = this.session;
    this.status = "preparing"; this.#emitSession();
    try {
      const stream = await this.media.start(constraints);
      if (session !== this.session) throw coreError("CANCELLED", "Đã hủy chuẩn bị.");
      this.status = "ready"; this.#emitSession(); return stream;
    } catch (error) {
      if (session === this.session) { this.status = "idle"; this.#emitSession(); this.#report(error); }
      throw error;
    }
  }
  create({ displayName } = {}) { return this.#enter("createRoom", { displayName }); }
  join({ roomId, displayName } = {}) { return this.#enter("joinRoom", { roomId, displayName }); }
  #enter(method, input) {
    try {
      this.#assertUsable();
      if (this.entryTask || this.leaveTask || !["idle", "ready"].includes(this.status)) throw coreError("INVALID_STATE", "Một phiên đang hoạt động hoặc đang chờ ACK rời phòng.");
      const payload = { displayName: normalizeName(input.displayName) };
      if (method === "joinRoom") payload.roomId = normalizeRoom(input.roomId);
      const operation = this.#performEnter(method, payload);
      this.entryTask = operation;
      operation.finally(() => { if (this.entryTask === operation) this.entryTask = null; }).catch(() => {});
      return operation;
    } catch (error) { return Promise.reject(error); }
  }
  async #performEnter(method, payload) {
    const session = ++this.session;
    this.controller = new AbortController();
    this.buffer = [];
    this.#subscribe(session);
    this.status = "joining"; this.#emitSession();
    let requested = false;
    try {
      if (!this.media.prepared) await this.media.start();
      if (session !== this.session) throw coreError("CANCELLED", "Đã hủy tham gia.");
      requested = true;
      const ack = await this.signaling[method]({ ...payload, mediaState: this.#presence() }, { signal: this.controller.signal });
      if (session !== this.session) throw coreError("CANCELLED", "Phiên tham gia đã kết thúc.");
      if (typeof ack.selfId !== "string" || !ack.selfId || !Array.isArray(ack.peers) ||
        ack.peers.length > 6 || ack.peers.some(p => typeof p.peerId !== "string" || !p.peerId || p.peerId === ack.selfId || typeof p.displayName !== "string") ||
        new Set(ack.peers.map(p => p.peerId)).size !== ack.peers.length) {
        throw coreError("INVALID_ACK", "Snapshot thành viên không hợp lệ.");
      }
      this.roomId = normalizeRoom(ack.roomId);
      if (payload.roomId && payload.roomId !== this.roomId) throw coreError("INVALID_ACK", "ACK sai phòng.");
      this.selfId = ack.selfId; this.displayName = payload.displayName;
      if (ack.shareState) this.#acceptShare(ack.shareState);
      for (const member of ack.peers) await this.#addPeer(member, session);
      if (session !== this.session) throw coreError("CANCELLED", "Đã hủy tham gia.");
      // Replay all events that raced the ACK before opening normal delivery.
      while (this.buffer.length) {
        const { event, value } = this.buffer.shift();
        await this.#handleEvent(event, value, session);
        if (session !== this.session) throw coreError("CANCELLED", "Đã hủy tham gia.");
      }
      this.status = "joined";
      this.#emitSession(); this.#emitParticipants(); this.#emitMedia();
      this.emit("share-state", { ...this.shareState });
      this.#publishPresence();
      return this.getState();
    } catch (error) {
      if (session === this.session) {
        // Any ambiguous create/join result must discard the socket identity.
        this.leave({ notify: false, disconnect: requested, reason: error.code ?? "JOIN_FAILED" });
        this.#report(error);
      }
      throw error;
    }
  }
  #subscribe(session) {
    for (const event of ["peer:joined", "peer:left", "webrtc:signal", "presence:updated", "share:state"]) {
      this.sessionOffs.push(this.signaling.on(event, value => {
        if (session !== this.session) return;
        if (this.status === "joining") {
          if (this.buffer.length >= 512) {
            this.#report(coreError("EVENT_QUEUE_FULL", "Quá nhiều sự kiện trong lúc tham gia."));
            this.leave({ disconnect: true });
          } else this.buffer.push({ event, value });
          return;
        }
        this.eventQueue = this.eventQueue.then(() => this.#handleEvent(event, value, session))
          .catch(error => { if (session === this.session) this.#report(error); });
      }));
    }
    this.sessionOffs.push(this.signaling.on("disconnect", () => {
      if (session !== this.session) return;
      this.leave({ notify: false, disconnect: true, reason: "SIGNALING_DISCONNECTED" });
      this.#report(coreError("SIGNALING_DISCONNECTED", "Mất signaling. Hãy tham gia lại."));
    }));
  }
  async #addPeer(member, session) {
    if (session !== this.session) throw coreError("CANCELLED", "Phiên tạo peer đã kết thúc.");
    if (member.peerId === this.selfId || this.members.has(member.peerId)) return;
    if (this.members.size >= 6) throw coreError("ROOM_FULL", "Snapshot vượt quá 7 người.");
    const membership = { peerId: member.peerId, displayName: member.displayName, mediaState: member.mediaState ?? null };
    this.members.set(member.peerId, membership);
    const peer = this.createPeer({
      peerId: member.peerId, polite: this.selfId > member.peerId, rtcConfiguration: this.rtcConfiguration,
      sendSignal: payload => {
        if (session === this.session && this.members.has(member.peerId)) this.signaling.sendSignal({ roomId: this.roomId, to: member.peerId, payload });
      }
    });
    this.peers.set(member.peerId, peer);
    const assertCurrent = () => {
      if (session !== this.session || this.peers.get(member.peerId) !== peer || this.members.get(member.peerId) !== membership) {
        throw coreError("CANCELLED", "Tác vụ tạo peer không còn hiệu lực.");
      }
    };
    for (const event of ["remote-stream", "peer-state", "error"]) {
      peer.on(event, value => { if (session === this.session && this.peers.get(member.peerId) === peer) this.emit(event, value); });
    }
    try {
      await peer.initialize(this.media.stream, this.shareToken ? this.screen.stream : null);
      assertCurrent();
      for (const source of ["camera", "screen"]) {
        await peer.setVideoBitrate(this.bitrates[source], { source });
        assertCurrent();
      }
    } catch (error) {
      peer.close();
      // The same peerId may already belong to a replacement after leave/rejoin.
      if (session === this.session && this.peers.get(member.peerId) === peer) {
        this.peers.delete(member.peerId);
        if (this.members.get(member.peerId) === membership) this.members.delete(member.peerId);
        throw error;
      }
      throw coreError("CANCELLED", "Tác vụ peer cũ đã kết thúc.", error);
    }
  }
  async #handleEvent(event, value, session) {
    if (session !== this.session || !value || value.roomId !== this.roomId) return;
    if (event === "peer:joined") {
      if (typeof value.peerId !== "string" || !value.peerId || typeof value.displayName !== "string") return;
      await this.#addPeer(value, session); this.#emitParticipants();
    } else if (event === "peer:left") {
      const peer = this.peers.get(value.peerId);
      if (!peer) return;
      peer.close(); this.peers.delete(value.peerId); this.members.delete(value.peerId);
      this.emit("peer-left", { peerId: value.peerId }); this.#emitParticipants();
    } else if (event === "webrtc:signal") {
      const peer = this.peers.get(value.from);
      if (peer) await peer.handleSignal(value.payload);
    } else if (event === "presence:updated") {
      const member = this.members.get(value.peerId);
      if (member) { member.mediaState = value.mediaState; this.#emitParticipants(); }
    } else if (event === "share:state") this.#acceptShare(value);
  }
  #acceptShare(value) {
    if (!Number.isSafeInteger(value.revision) || value.revision < 0 ||
      !(value.ownerId === null || typeof value.ownerId === "string")) throw coreError("INVALID_ACK", "Snapshot share không hợp lệ.");
    if (value.revision <= this.shareState.revision) return;
    this.shareState = { revision: value.revision, ownerId: value.ownerId };
    this.emit("share-state", { ...this.shareState });
    if (this.shareToken && value.ownerId !== this.selfId && this.status === "joined") {
      this.stopScreenShare().catch(error => this.#report(error));
    }
  }
  setMicEnabled(enabled) { this.#assertUsable(); this.media.setMicEnabled(enabled); }
  setCameraEnabled(enabled) { this.#assertUsable(); this.media.setCameraEnabled(enabled); }
  startScreenShare() {
    try {
      this.#assertUsable();
      if (this.status !== "joined") throw coreError("INVALID_STATE", "Cần vào phòng trước khi share.");
      if (this.shareTask || this.stopTask) throw coreError("BUSY", "Đang thay đổi chia sẻ.");
      if (this.shareToken) return Promise.resolve(this.screen.stream);
      if (this.shareState.ownerId && this.shareState.ownerId !== this.selfId) throw coreError("SHARE_BUSY", "Một người khác đang chia sẻ.");
      const session = this.session, attempt = ++this.shareAttempt;
      // Capture first, from this click; acquire server ownership only after the
      // picker returns. No lock is held while a user leaves the picker open.
      const capture = this.screen.start();
      const operation = this.#performShare(capture, session, attempt);
      this.shareTask = operation;
      operation.finally(() => { if (this.shareTask === operation) this.shareTask = null; }).catch(() => {});
      return operation;
    } catch (error) { return Promise.reject(error); }
  }
  async #performShare(capture, session, attempt) {
    let requested = false, token = null;
    const roomId = this.roomId;
    try {
      const stream = await capture;
      if (session !== this.session || attempt !== this.shareAttempt) throw coreError("CANCELLED", "Đã hủy share.");
      requested = true;
      const ack = await this.signaling.requestShare(roomId, { signal: this.controller.signal });
      token = ack.token;
      if (typeof token !== "string" || !token || !ack.shareState || ack.shareState.ownerId !== this.selfId) {
        throw coreError("INVALID_ACK", "Server chưa cấp token share hợp lệ.");
      }
      if (session !== this.session || attempt !== this.shareAttempt || this.screen.stream !== stream) {
        if (session === this.session) await this.signaling.releaseShare(roomId, token);
        throw coreError("CANCELLED", "Đã hủy share.");
      }
      this.shareToken = token;
      this.#acceptShare(ack.shareState);
      if (this.shareState.ownerId !== this.selfId) throw coreError("SHARE_REVOKED", "Quyền share đã hết hiệu lực.");
      await this.#syncSources();
      if (session !== this.session || attempt !== this.shareAttempt) throw coreError("CANCELLED", "Đã hủy share.");
      this.#emitMedia(); this.#publishPresence();
      if (!stream.getAudioTracks().length) this.emit("warning", { code: "TAB_AUDIO_UNAVAILABLE", message: "Không lấy được âm thanh tab; vẫn chia sẻ hình và micro." });
      return stream;
    } catch (error) {
      if (session === this.session) {
        this.screen.stop();
        if (this.shareToken) await this.stopScreenShare();
        else if (requested && (!token || error.code !== "CANCELLED") && ["ACK_TIMEOUT", "INVALID_ACK", "SIGNALING_DISCONNECTED"].includes(error.code)) {
          this.leave({ notify: false, disconnect: true, reason: error.code });
        }
        this.#report(error);
      }
      throw error;
    }
  }
  async #syncSources() {
    const session = this.session;
    const failures = [];
    // Peers can join while this operation is pending; repeat until each current
    // peer has been updated. Peer removal is harmless.
    const updated = new Set();
    while (true) {
      if (session !== this.session) throw coreError("CANCELLED", "Phiên media đã kết thúc.");
      const pending = [...this.peers.values()].filter(peer => !updated.has(peer));
      if (!pending.length) break;
      const results = await Promise.allSettled(pending.map(peer => peer.setSources(this.media.stream, this.shareToken ? this.screen.stream : null)));
      results.forEach((result, i) => {
        updated.add(pending[i]);
        if (result.status === "rejected" && this.peers.get(pending[i].peerId) === pending[i]) failures.push(result.reason);
      });
    }
    if (failures.length) throw coreError("MEDIA_SYNC_FAILED", "Không cập nhật được media cho một số peer.", failures[0]);
  }
  stopScreenShare() {
    if (this.stopTask) return this.stopTask;
    this.shareAttempt++;
    // Defer teardown one microtask so the browser-ended callback sees stopTask.
    const operation = Promise.resolve().then(() => this.#performStopShare());
    this.stopTask = operation;
    operation.finally(() => { if (this.stopTask === operation) this.stopTask = null; }).catch(() => {});
    return operation;
  }
  async #performStopShare() {
    const token = this.shareToken, roomId = this.roomId, session = this.session;
    this.shareToken = null;
    this.screen.stop();
    try {
      await this.#syncSources();
      if (token && session === this.session) {
        const ack = await this.signaling.releaseShare(roomId, token, { signal: this.controller?.signal });
        if (session === this.session && ack.shareState) this.#acceptShare(ack.shareState);
      }
    } catch (error) {
      if (session === this.session && this.status === "joined") {
        // Closing membership also releases a token whose release ACK was lost.
        this.leave({ notify: false, disconnect: true, reason: error.code ?? "SHARE_STOP_FAILED" });
      }
      throw error;
    } finally {
      if (session === this.session) { this.#emitMedia(); this.#publishPresence(); }
    }
  }
  async setVideoBitrate(bitsPerSecond, { source = "camera" } = {}) {
    this.#assertUsable();
    if (!["camera", "screen"].includes(source) || !Number.isFinite(bitsPerSecond) || bitsPerSecond <= 0) throw coreError("INVALID_INPUT", "Nguồn video/bitrate không hợp lệ.");
    this.bitrates[source] = bitsPerSecond;
    const results = await Promise.allSettled([...this.peers.values()].map(peer => peer.setVideoBitrate(bitsPerSecond, { source })));
    if (results.some(result => result.status === "rejected")) throw coreError("BITRATE_FAILED", "Một số peer không nhận được cấu hình bitrate.");
  }
  async getStats() {
    return Promise.all([...this.peers].map(async ([peerId, peer]) => ({
      peerId, sources: await peer.getSourceStats()
    })));
  }
  async sampleStats() { return this.statsSampler.sample(await this.getStats()); }
  leave({ notify = true, disconnect = false, reason = "LEFT" } = {}) {
    if (this.leaveTask && !disconnect) return this.leaveTask;
    const roomId = this.roomId, wasJoining = this.status === "joining";
    this.status = "leaving";
    this.session++; this.shareAttempt++;
    this.controller?.abort();
    this.sessionOffs.splice(0).forEach(off => off());
    this.buffer = []; this.eventQueue = Promise.resolve();
    this.shareTask = this.stopTask = null;
    for (const peer of this.peers.values()) peer.close();
    this.peers.clear(); this.members.clear();
    this.statsSampler.reset();
    this.shareToken = null; this.screen.stop(); this.media.stop();
    this.roomId = this.selfId = this.displayName = null;
    this.shareState = { revision: -1, ownerId: null };
    this.status = "idle";
    this.#emitSession(); this.#emitParticipants(); this.emit("share-state", { ...this.shareState });
    this.emit("left", { reason });
    if (disconnect || wasJoining) { this.signaling.disconnect(); return Promise.resolve(); }
    if (notify && roomId) {
      // Keep local teardown synchronous; only ACK completion is asynchronous.
      const operation = this.signaling.leaveRoom(roomId).catch(error => {
        this.signaling.disconnect(); this.#report(error); throw error;
      });
      this.leaveTask = operation;
      operation.finally(() => { if (this.leaveTask === operation) this.leaveTask = null; }).catch(() => {});
      return operation;
    }
    return Promise.resolve();
  }
  dispose() {
    if (this.disposed) return;
    this.leave({ disconnect: true }).catch(() => {});
    this.sourceOffs.splice(0).forEach(off => off());
    this.disposed = true;
    this.clear();
  }
}
