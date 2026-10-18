import { Emitter } from "../src/utils/Emitter.js";
import { coreError } from "../src/utils/errors.js";
import { MeshClient, MediaManager, ScreenShareManager } from "../src/index.js";
import { Stream, Track, streamFactory } from "./helpers.js";

export class TestPeer extends Emitter {
  constructor(options) { super(); Object.assign(this, options); this.sources = []; this.signals = []; }
  async initialize(local, screen) { this.sources.push({ local, screen }); }
  async setVideoBitrate(value, options) { this.bitrate = { value, ...options }; }
  async setSources(local, screen) { if (this.failSources) throw new Error("injected sender failure"); this.sources.push({ local, screen }); }
  async handleSignal(value) { this.signals.push(value); }
  async getSourceStats() { return []; }
  close() { this.closed = true; this.clear(); }
}
export class Hub {
  members = new Map(); revision = 0; ownerId = null; token = null; seq = 0;
  broadcast(event, value, except) { for (const [id, s] of this.members) if (id !== except) s.emit(event, { roomId: "ABCDEF", ...value }); }
  endpoint() {
    const hub = this, id = "peer" + ++this.seq;
    const s = new Emitter(); s.id = id; s.connected = true;
    s.createRoom = async p => s.joinRoom({ ...p, roomId: "ABCDEF" });
    s.joinRoom = async p => {
      if (hub.members.size >= 7) throw coreError("ROOM_FULL", "full");
      const peers = [...hub.members].filter(([key]) => key !== id).map(([peerId, value]) => ({ peerId, displayName: value.name, mediaState: value.mediaState }));
      s.name = p.displayName; s.mediaState = p.mediaState; hub.members.set(id, s);
      hub.broadcast("peer:joined", { peerId: id, displayName: s.name, mediaState: s.mediaState }, id);
      return { ok: true, roomId: "ABCDEF", selfId: id, peers, shareState: { revision: hub.revision, ownerId: hub.ownerId } };
    };
    s.sendSignal = ({ to, payload }) => setTimeout(() => hub.members.get(to)?.emit("webrtc:signal", { roomId: "ABCDEF", from: id, payload }), 0);
    s.sendPresence = (roomId, mediaState) => { s.mediaState = mediaState; hub.broadcast("presence:updated", { peerId: id, mediaState }, id); };
    s.requestShare = async () => {
      if (hub.ownerId) throw coreError("SHARE_BUSY", "busy");
      hub.ownerId = id; hub.token = "token" + ++hub.revision;
      const shareState = { revision: hub.revision, ownerId: id };
      hub.broadcast("share:state", shareState);
      return { ok: true, token: hub.token, shareState };
    };
    s.releaseShare = async (roomId, token) => {
      if (hub.ownerId === id && hub.token === token) { hub.ownerId = hub.token = null; hub.revision++; hub.broadcast("share:state", { revision: hub.revision, ownerId: null }); }
      return { ok: true, shareState: { revision: hub.revision, ownerId: hub.ownerId } };
    };
    s.leaveRoom = async () => {
      if (hub.ownerId === id) await s.releaseShare("ABCDEF", hub.token);
      hub.members.delete(id); hub.broadcast("peer:left", { peerId: id }); return { ok: true };
    };
    s.disconnect = () => { s.connected = false; s.leaveRoom(); s.emit("disconnect"); };
    return s;
  }
}
export function client(hub, options = {}) {
  const signaling = hub.endpoint();
  const media = new MediaManager({ createStream: streamFactory, mediaDevices: { getUserMedia: async c => new Stream([new Track(c.audio ? "audio" : "video")]) } });
  const screen = new ScreenShareManager({ mediaDevices: { getDisplayMedia: options.capture ?? (() => Promise.resolve(new Stream([new Track("video"), new Track("audio")])) ) } });
  const mesh = new MeshClient({ signaling, media, screen, createPeer: p => new TestPeer(p) });
  return { mesh, signaling, media, screen };
}
