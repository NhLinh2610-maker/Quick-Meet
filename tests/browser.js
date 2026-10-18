import { MeshClient, MediaManager, ScreenShareManager } from "../src/index.js";
import { Hub } from "./mesh-helpers.js";

const checks = [], clients = [], cleanups = [], errors = [];
const assert = (value, label) => { if (!value) throw new Error(label); checks.push(label); window.__webrtcProgress = label; };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate, label, timeout = 25000) {
  window.__webrtcProgress = "Waiting: " + label;
  const start = performance.now();
  while (!(await predicate())) {
    if (performance.now() - start > timeout) throw new Error("Timeout: " + label);
    await delay(100);
  }
}
function synthetic() {
  const canvas = document.createElement("canvas"); canvas.width = 160; canvas.height = 90;
  const context = canvas.getContext("2d"); let frame = 0;
  const draw = () => { context.fillStyle = frame++ % 2 ? "#254a76" : "#74dfc4"; context.fillRect(0, 0, 160, 90); };
  draw(); const timer = setInterval(draw, 100), video = canvas.captureStream(10);
  const audioContext = new AudioContext(), oscillator = audioContext.createOscillator();
  const destination = audioContext.createMediaStreamDestination(); oscillator.connect(destination); oscillator.start();
  cleanups.push(() => { clearInterval(timer); video.getTracks().forEach(t => t.stop()); oscillator.stop(); audioContext.close(); });
  return { video: video.getVideoTracks()[0], audio: destination.stream.getAudioTracks()[0] };
}
const hub = new Hub();
function makeClient(receiveOnly = false) {
  const source = synthetic(), shared = synthetic(), signaling = hub.endpoint();
  const media = new MediaManager({ mediaDevices: { async getUserMedia(c) {
    if (receiveOnly) throw new DOMException("synthetic receive-only", "NotAllowedError");
    return new MediaStream([(c.audio ? source.audio : source.video).clone()]);
  } } });
  const screen = new ScreenShareManager({ mediaDevices: { async getDisplayMedia() {
    return new MediaStream([shared.video.clone(), shared.audio.clone()]);
  } } });
  const mesh = new MeshClient({ signaling, media, screen });
  const remote = new Map();
  mesh.on("error", error => errors.push(error));
  mesh.on("remote-stream", event => remote.set(event.peerId + ":" + event.source, event.stream));
  const client = { mesh, media, screen, remote }; clients.push(client); return client;
}
async function connected(count) {
  await until(() => clients.slice(0, count).every(c => c.mesh.peers.size === count - 1 &&
    [...c.mesh.peers.values()].every(p => p.pc?.connectionState === "connected")), count + " clients connected");
}
try {
  const a = makeClient(), b = makeClient();
  await a.mesh.create({ displayName: "A" }); await b.mesh.join({ roomId: "ABCDEF", displayName: "B" });
  await connected(2); assert(true, "2 clients: real RTCPeerConnection connected both ways");
  await until(() => a.remote.get(b.mesh.selfId + ":camera") && b.remote.get(a.mesh.selfId + ":microphone"), "classified camera/mic");
  assert(true, "Camera and microphone classified separately");
  // Force both local offer paths while stable to exercise real browser rollback.
  a.mesh.peers.get(b.mesh.selfId).pc.onnegotiationneeded();
  b.mesh.peers.get(a.mesh.selfId).pc.onnegotiationneeded();
  await delay(100);
  await until(() => [...a.mesh.peers.values(), ...b.mesh.peers.values()].every(p => p.pc.signalingState === "stable"), "real offer collision rollback");
  assert(true, "Simultaneous renegotiation resolves offer collision in real browser");
  const camera = a.media.stream.getVideoTracks()[0];
  a.mesh.setMicEnabled(false); await a.mesh.startScreenShare();
  await until(() => b.remote.get(a.mesh.selfId + ":screen") && b.remote.get(a.mesh.selfId + ":tabAudio"), "screen + tab audio");
  await until(async () => {
    const receiver = b.mesh.peers.get(a.mesh.selfId).slots.get("tabAudio").receiver;
    const report = await receiver.getStats();
    return [...report.values()].some(row => row.type === "inbound-rtp" && row.bytesReceived > 0);
  }, "tab audio RTP reception");
  assert(true, "Tab audio RTP bytes arrive while microphone is muted");
  assert(a.media.stream.getAudioTracks()[0].enabled === false && a.screen.stream.getAudioTracks()[0].enabled, "Mic mute leaves tab audio enabled");
  assert(a.mesh.peers.get(b.mesh.selfId).slots.get("camera").sender.track === camera, "Screen retains original camera sender");
  const c = makeClient(true); await c.mesh.join({ roomId: "ABCDEF", displayName: "Receive only" });
  await connected(3);
  await until(() => c.remote.get(a.mesh.selfId + ":screen") && c.remote.get(a.mesh.selfId + ":camera"), "late join media");
  assert(c.media.stream === null, "Receive-only late join receives camera and screen");
  await a.mesh.setVideoBitrate(1500000, { source: "camera" });
  assert(a.mesh.peers.get(b.mesh.selfId).slots.get("camera").sender.getParameters().encodings[0].maxBitrate === 1500000, "Camera bitrate set on actual sender");
  await a.mesh.stopScreenShare();
  await until(() => b.remote.get(a.mesh.selfId + ":screen") === null && c.remote.get(a.mesh.selfId + ":tabAudio") === null, "remote share removal");
  assert(hub.ownerId === null && camera.readyState === "live", "Stop removes screen/tab audio and releases ownership, keeps camera");
  for (let i = 3; i < 7; i++) await makeClient().mesh.join({ roomId: "ABCDEF", displayName: "Peer " + (i + 1) });
  await connected(7);
  assert(clients.every(c => c.mesh.peers.size === 6), "7 clients: 6 peer connections per client, 21 pairs");
  await a.mesh.sampleStats(); await delay(1500); const stats = await a.mesh.sampleStats();
  assert(stats.totalBitsPerSecond > 0, "Real outbound stats yield measured bitrate");
  const oldId = b.mesh.selfId; await b.mesh.leave();
  await until(() => clients.filter(x => x !== b).every(x => !x.mesh.peers.has(oldId)), "peer removal");
  assert(b.media.stream === null && b.mesh.peers.size === 0, "Leave stops local media and closes peers");
  await b.mesh.join({ roomId: "ABCDEF", displayName: "B again" }); await connected(7);
  assert(true, "Leave/rejoin restores all 6 peer connections");
  assert(errors.length === 0, "No core signaling/SDP/ICE errors");
  window.__webrtcResult = { ok: true, provenance: "real-browser-synthetic-media-in-memory-signaling", browser: navigator.userAgent, checks, outboundBitsPerSecond: stats.totalBitsPerSecond };
} catch (error) {
  window.__webrtcResult = { ok: false, provenance: "real-browser-synthetic-media-in-memory-signaling", browser: navigator.userAgent, checks, error: error.message, errors };
} finally {
  clients.forEach(c => c.mesh.dispose()); cleanups.forEach(fn => fn());
  document.getElementById("result").textContent = JSON.stringify(window.__webrtcResult, null, 2);
}
