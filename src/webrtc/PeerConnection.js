import { Emitter } from "../utils/Emitter.js";
import { coreError, errorPayload } from "../utils/errors.js";
import { setVideoBitrate } from "./bandwidth.js";

export const MEDIA_SOURCES = Object.freeze([
  { source: "microphone", kind: "audio" },
  { source: "camera", kind: "video" },
  { source: "screen", kind: "video" },
  { source: "tabAudio", kind: "audio" }
]);

// Capture belongs to MediaManager/ScreenShareManager; close() never stops local tracks.
export class PeerConnection extends Emitter {
  constructor({ peerId, polite, rtcConfiguration = {}, sendSignal, createPeerConnection, createStream }) {
    super();
    Object.assign(this, { peerId, polite, rtcConfiguration, sendSignal });
    this.createPeerConnection = createPeerConnection ?? (config => new RTCPeerConnection(config));
    this.createStream = createStream ?? (tracks => new MediaStream(tracks));
    this.pc = null;
    this.pendingCandidates = [];
    this.makingOffer = false;
    this.ignoreOffer = false;
    this.isSettingRemoteAnswerPending = false;
    this.closed = false;
    this.sources = new Map();
    this.slots = new Map();
    this.remoteMedia = new Map();
    this.remoteTracks = new Map();
    this.remoteRevision = -1;
    this.revision = 0;
    this.bitrates = new Map();
    this.queue = Promise.resolve();
    this.initialized = false;
  }
  #enqueue(task) {
    const result = this.queue.then(() => {
      if (this.closed) throw coreError("CANCELLED", "Peer đã đóng.");
      return task();
    });
    this.queue = result.catch(() => {});
    return result;
  }
  #report(error) {
    if (!this.closed) this.emit("error", { ...errorPayload(error, "PEER_ERROR"), peerId: this.peerId });
  }
  async initialize(localStream = null, screenStream = null) {
    if (this.initialized || this.closed) throw coreError("INVALID_STATE", "Peer không thể khởi tạo lại.");
    this.initialized = true;
    const pc = this.pc = this.createPeerConnection(this.rtcConfiguration);
    pc.onicecandidate = ({ candidate }) => {
      if (candidate && !this.closed) {
        try { this.sendSignal({ candidate: candidate.toJSON() }); } catch (error) { this.#report(error); }
      }
    };
    pc.ontrack = event => this.#receiveTrack(event);
    pc.onconnectionstatechange = () => {
      if (!this.closed) this.emit("peer-state", { peerId: this.peerId, connectionState: pc.connectionState });
    };
    pc.onnegotiationneeded = () => {
      this.#enqueue(async () => {
        if (pc.signalingState !== "stable") return;
        try {
          this.makingOffer = true;
          await pc.setLocalDescription();
          if (!this.closed) this.#sendDescription();
        } finally { this.makingOffer = false; }
      }).catch(error => this.#report(error));
    };
    this.#storeSources(localStream, screenStream);
    // Only the impolite side creates the first offer/slots. The answerer adopts
    // the offered transceivers, preventing duplicate m-lines on initial join.
    if (!this.polite) {
      for (const { source, kind } of MEDIA_SOURCES) {
        const track = this.sources.get(source);
        this.slots.set(source, pc.addTransceiver(track ?? kind, { direction: "sendrecv" }));
      }
    }
  }
  #storeSources(local, screen) {
    this.sources.set("microphone", local?.getAudioTracks().find(t => t.readyState !== "ended") ?? null);
    this.sources.set("camera", local?.getVideoTracks().find(t => t.readyState !== "ended") ?? null);
    this.sources.set("screen", screen?.getVideoTracks().find(t => t.readyState !== "ended") ?? null);
    this.sources.set("tabAudio", screen?.getAudioTracks().find(t => t.readyState !== "ended") ?? null);
  }
  async #bindOfferedSlots() {
    const transceivers = this.pc.getTransceivers();
    if (transceivers.length !== MEDIA_SOURCES.length) throw coreError("MEDIA_PROTOCOL", "Peer cần hỗ trợ bốn nguồn media của hợp đồng.");
    for (let i = 0; i < MEDIA_SOURCES.length; i++) {
      const { source, kind } = MEDIA_SOURCES[i], transceiver = transceivers[i];
      if (transceiver.receiver.track.kind !== kind) throw coreError("MEDIA_PROTOCOL", "Thứ tự nguồn media không khớp.");
      this.slots.set(source, transceiver);
      if (transceiver.direction !== "sendrecv") transceiver.direction = "sendrecv";
      const track = this.sources.get(source);
      if (transceiver.sender.track !== track) await transceiver.sender.replaceTrack(track);
    }
  }
  #metadata() {
    return { revision: this.revision, sources: MEDIA_SOURCES.map(({ source }) => ({
      source, mid: this.slots.get(source)?.mid ?? null,
      active: Boolean(this.sources.get(source) && this.sources.get(source).readyState !== "ended")
    })) };
  }
  #sendDescription() {
    this.sendSignal({ description: this.pc.localDescription.toJSON(), media: this.#metadata() });
  }
  #acceptMetadata(media) {
    if (!media || !Number.isSafeInteger(media.revision) || media.revision < 0 || media.revision < this.remoteRevision) return;
    if (!Array.isArray(media.sources) || media.sources.length !== 4 ||
      media.sources.some((item, i) => item.source !== MEDIA_SOURCES[i].source ||
        typeof item.mid !== "string" || typeof item.active !== "boolean") ||
      new Set(media.sources.map(item => item.mid)).size !== 4) {
      throw coreError("MEDIA_PROTOCOL", "Metadata nguồn media không hợp lệ.");
    }
    this.remoteRevision = media.revision;
    this.remoteMedia = new Map(media.sources.map(item => [item.mid, item]));
    for (const mid of this.remoteTracks.keys()) this.#emitRemote(mid);
  }
  #receiveTrack({ track, transceiver }) {
    if (this.closed) return;
    const mid = transceiver.mid;
    const previous = this.remoteTracks.get(mid);
    previous?.cleanup();
    const stream = this.createStream([track]);
    const ended = () => this.#emitRemote(mid);
    track.addEventListener("ended", ended);
    const cleanup = () => track.removeEventListener("ended", ended);
    this.remoteTracks.set(mid, { track, stream, cleanup });
    this.#emitRemote(mid);
  }
  #emitRemote(mid) {
    const item = this.remoteTracks.get(mid), metadata = this.remoteMedia.get(mid);
    if (!item || !metadata || this.closed) return;
    const kind = MEDIA_SOURCES.find(entry => entry.source === metadata.source).kind;
    if (item.track.kind !== kind) { this.#report(coreError("MEDIA_PROTOCOL", "Loại track nhận không khớp nguồn.")); return; }
    const stream = metadata.active && item.track.readyState !== "ended" ? item.stream : null;
    if (item.emitted && item.lastStream === stream) return;
    item.emitted = true; item.lastStream = stream;
    this.emit("remote-stream", { peerId: this.peerId, source: metadata.source, stream });
  }
  handleSignal(payload) {
    return this.#enqueue(async () => {
      if (!payload || typeof payload !== "object") throw coreError("INVALID_SIGNAL", "Signal không hợp lệ.");
      const pc = this.pc;
      if (!pc) throw coreError("INVALID_STATE", "Peer chưa khởi tạo.");
      if (payload.description) {
        const description = payload.description;
        if (!["offer", "answer"].includes(description.type) || typeof description.sdp !== "string") {
          throw coreError("INVALID_SIGNAL", "Chỉ chấp nhận Offer/Answer.");
        }
        const readyForOffer = !this.makingOffer && (pc.signalingState === "stable" || this.isSettingRemoteAnswerPending);
        this.ignoreOffer = !this.polite && description.type === "offer" && !readyForOffer;
        if (this.ignoreOffer) { this.pendingCandidates.length = 0; return; }
        this.isSettingRemoteAnswerPending = description.type === "answer";
        try {
          await pc.setRemoteDescription(description); // implicit rollback on a polite offer collision
        } finally { this.isSettingRemoteAnswerPending = false; }
        if (this.closed) return;
        this.#acceptMetadata(payload.media);
        if (description.type === "offer") {
          await this.#bindOfferedSlots();
          if (this.closed) return;
          await pc.setLocalDescription();
          if (!this.closed) this.#sendDescription();
        }
        for (const candidate of this.pendingCandidates.splice(0)) await pc.addIceCandidate(candidate);
        await this.#applyBitrates();
      } else if (payload.candidate) {
        if (this.ignoreOffer) return;
        if (!pc.remoteDescription) {
          if (this.pendingCandidates.length >= 256) throw coreError("ICE_QUEUE_FULL", "Quá nhiều ICE trước SDP.");
          this.pendingCandidates.push(payload.candidate);
        } else await pc.addIceCandidate(payload.candidate);
      } else if (payload.media) {
        this.#acceptMetadata(payload.media);
      } else throw coreError("INVALID_SIGNAL", "Thiếu SDP/ICE hoặc metadata.");
    });
  }
  setSources(localStream, screenStream = null) {
    return this.#enqueue(async () => {
      this.#storeSources(localStream, screenStream);
      for (const { source } of MEDIA_SOURCES) {
        const slot = this.slots.get(source);
        const track = this.sources.get(source);
        if (slot && slot.sender.track !== track) await slot.sender.replaceTrack(track);
      }
      if (this.closed) return;
      this.revision++;
      if (this.pc.localDescription) this.sendSignal({ media: this.#metadata() });
      await this.#applyBitrates();
    });
  }
  // Kept for device switching: replaces CAMERA only, never the screen source.
  replaceVideoTrack(track) {
    if (track && track.kind !== "video") return Promise.reject(coreError("INVALID_INPUT", "Cần video track."));
    return this.#enqueue(async () => {
      this.sources.set("camera", track);
      const slot = this.slots.get("camera");
      if (slot && slot.sender.track !== track) await slot.sender.replaceTrack(track);
      this.revision++;
      if (!this.closed && this.pc.localDescription) this.sendSignal({ media: this.#metadata() });
      await this.#applyBitrates();
    });
  }
  setVideoBitrate(bitsPerSecond, { source = "camera" } = {}) {
    if (!["camera", "screen"].includes(source) || !Number.isFinite(bitsPerSecond) || bitsPerSecond <= 0) {
      return Promise.reject(coreError("INVALID_INPUT", "Nguồn video/bitrate không hợp lệ."));
    }
    return this.#enqueue(async () => {
      this.bitrates.set(source, bitsPerSecond);
      await this.#applyBitrates();
    });
  }
  async #applyBitrates() {
    if (this.closed || this.pc.signalingState !== "stable" || !this.pc.localDescription || !this.pc.remoteDescription) return;
    for (const [source, bitrate] of this.bitrates) {
      const sender = this.slots.get(source)?.sender;
      if (sender?.track && sender.getParameters().encodings?.length) await setVideoBitrate(sender, bitrate);
    }
  }
  async getStats() {
    if (!this.pc || this.closed) throw coreError("INVALID_STATE", "Peer chưa khởi tạo hoặc đã đóng.");
    return this.pc.getStats();
  }
  async getSourceStats() {
    if (!this.pc || this.closed) throw coreError("INVALID_STATE", "Peer đã đóng.");
    return Promise.all([...this.slots].map(async ([source, { sender }]) => ({
      source, report: await sender.getStats()
    })));
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    const pc = this.pc;
    if (pc) {
      pc.onicecandidate = pc.ontrack = pc.onconnectionstatechange = pc.onnegotiationneeded = null;
      pc.close();
    }
    for (const item of this.remoteTracks.values()) { item.cleanup(); item.track.stop(); }
    this.remoteTracks.clear();
    this.remoteMedia.clear();
    this.slots.clear();
    this.sources.clear();
    this.pendingCandidates.length = 0;
    this.pc = null;
    this.clear();
  }
}
