export function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
export class Track extends EventTarget {
  constructor(kind, id = kind) { super(); Object.assign(this, { kind, id, enabled: true, readyState: "live" }); }
  stop() { this.readyState = "ended"; }
  end() { this.stop(); this.dispatchEvent(new Event("ended")); }
}
export class Stream {
  constructor(tracks = []) { this.tracks = [...tracks]; }
  getTracks() { return [...this.tracks]; }
  getAudioTracks() { return this.tracks.filter(t => t.kind === "audio"); }
  getVideoTracks() { return this.tracks.filter(t => t.kind === "video"); }
}
export const streamFactory = tracks => new Stream(tracks);
export const tick = () => new Promise(resolve => setTimeout(resolve, 0));

export class FakePC {
  signalingState = "stable";
  connectionState = "new";
  transceivers = [];
  candidates = [];
  descriptions = [];
  addTransceiver(trackOrKind) {
    const kind = typeof trackOrKind === "string" ? trackOrKind : trackOrKind.kind;
    const sender = {
      track: typeof trackOrKind === "string" ? null : trackOrKind,
      async replaceTrack(track) { this.track = track; },
      getParameters() { return { encodings: [{}] }; },
      async setParameters(parameters) { this.parameters = parameters; },
      async getStats() { return new Map(); }
    };
    const t = { mid: null, direction: "sendrecv", sender, receiver: { track: new Track(kind) } };
    this.transceivers.push(t); return t;
  }
  getTransceivers() { return this.transceivers; }
  async setLocalDescription() {
    const type = this.signalingState === "have-remote-offer" ? "answer" : "offer";
    this.localDescription = { type, sdp: "test", toJSON() { return { type: this.type, sdp: this.sdp }; } };
    this.signalingState = type === "offer" ? "have-local-offer" : "stable";
    this.transceivers.forEach((t, i) => { t.mid = String(i); });
  }
  async setRemoteDescription(description) {
    this.descriptions.push(description);
    this.remoteDescription = description;
    this.signalingState = description.type === "offer" ? "have-remote-offer" : "stable";
    if (!this.transceivers.length) for (const kind of ["audio", "video", "video", "audio"]) this.addTransceiver(kind);
    this.transceivers.forEach((t, i) => { t.mid = String(i); });
  }
  async addIceCandidate(candidate) { this.candidates.push(candidate); }
  async getStats() { return new Map(); }
  close() { this.signalingState = "closed"; this.connectionState = "closed"; }
}
