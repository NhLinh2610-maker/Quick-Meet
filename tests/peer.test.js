import test from "node:test";
import assert from "node:assert/strict";
import { PeerConnection } from "../src/index.js";
import { FakePC, Track, Stream, streamFactory, tick, deferred } from "./helpers.js";

const metadata = (revision = 0, active = true) => ({ revision, sources: ["microphone", "camera", "screen", "tabAudio"].map((source, i) => ({ source, mid: String(i), active })) });
function setup(polite = false) {
  const pc = new FakePC(), signals = [];
  const peer = new PeerConnection({ peerId: "remote", polite, createPeerConnection: () => pc, createStream: streamFactory, sendSignal: p => signals.push(p) });
  return { pc, peer, signals };
}
test("ICE arriving before SDP is buffered and flushed after the answer", async () => {
  const { peer, pc } = setup(); await peer.initialize();
  await peer.handleSignal({ candidate: { candidate: "early" } });
  assert.equal(pc.candidates.length, 0);
  pc.onnegotiationneeded(); await tick();
  await peer.handleSignal({ description: { type: "answer", sdp: "test" }, media: metadata() });
  assert.equal(pc.candidates.length, 1); assert.equal(peer.pendingCandidates.length, 0);
  peer.close();
});
test("impolite offer collision ignores the offer, its metadata and ICE", async () => {
  const { peer, pc } = setup(); await peer.initialize(); pc.onnegotiationneeded(); await tick();
  await peer.handleSignal({ description: { type: "offer", sdp: "collision" }, media: metadata() });
  await peer.handleSignal({ candidate: { candidate: "ignored" } });
  assert.equal(pc.descriptions.length, 0); assert.equal(pc.candidates.length, 0);
  assert.equal(peer.remoteRevision, -1);
  peer.close();
});
test("polite collision accepts remote offer and adopts four source slots", async () => {
  const { peer, pc, signals } = setup(true), mic = new Track("audio");
  await peer.initialize(new Stream([mic]));
  pc.signalingState = "have-local-offer";
  await peer.handleSignal({ description: { type: "offer", sdp: "collision" }, media: metadata() });
  assert.equal(pc.signalingState, "stable"); assert.equal(pc.transceivers.length, 4);
  assert.equal(peer.slots.get("microphone").sender.track, mic);
  assert.equal(signals[0].description.type, "answer");
  peer.close(); assert.equal(mic.readyState, "live");
});
test("screen and tab audio never replace camera or microphone", async () => {
  const { peer, pc, signals } = setup();
  const camera = new Track("video"), mic = new Track("audio"), screen = new Track("video"), tab = new Track("audio");
  await peer.initialize(new Stream([camera, mic])); pc.onnegotiationneeded(); await tick();
  await peer.handleSignal({ description: { type: "answer", sdp: "test" }, media: metadata() });
  await peer.setSources(new Stream([camera, mic]), new Stream([screen, tab]));
  assert.equal(peer.slots.get("camera").sender.track, camera);
  assert.equal(peer.slots.get("microphone").sender.track, mic);
  assert.equal(peer.slots.get("screen").sender.track, screen);
  assert.equal(peer.slots.get("tabAudio").sender.track, tab);
  await peer.setSources(new Stream([camera, mic]));
  assert.equal(peer.slots.get("screen").sender.track, null);
  assert.equal(signals.at(-1).media.sources[2].active, false);
  peer.close();
});
test("streamless tracks wait for metadata; stale metadata cannot reactivate screen", async () => {
  const { peer, pc } = setup(); const events = [];
  peer.on("remote-stream", e => events.push(e)); await peer.initialize();
  const t = pc.transceivers[2]; t.mid = "2";
  pc.ontrack({ track: t.receiver.track, transceiver: t, streams: [] });
  assert.equal(events.length, 0);
  await peer.handleSignal({ media: metadata(1) });
  assert.equal(events[0].source, "screen"); assert.ok(events[0].stream);
  await peer.handleSignal({ media: metadata(2, false) });
  assert.equal(events.at(-1).stream, null);
  await peer.handleSignal({ media: metadata(1) });
  assert.equal(events.length, 2); peer.close();
});
test("bitrate persists before negotiation and applies per source afterward", async () => {
  const { peer, pc } = setup(); await peer.initialize(new Stream([new Track("video")]));
  await peer.setVideoBitrate(1500000);
  pc.onnegotiationneeded(); await tick();
  await peer.handleSignal({ description: { type: "answer", sdp: "test" }, media: metadata() });
  assert.equal(peer.slots.get("camera").sender.parameters.encodings[0].maxBitrate, 1500000);
  await assert.rejects(peer.setVideoBitrate(-1), { code: "INVALID_INPUT" }); peer.close();
});
test("close during remote SDP cannot send a late answer", async () => {
  const { peer, pc, signals } = setup(true), pending = deferred();
  await peer.initialize(); pc.setRemoteDescription = () => pending.promise;
  const operation = peer.handleSignal({ description: { type: "offer", sdp: "late" } });
  await tick(); peer.close(); pending.resolve(); await operation;
  assert.equal(signals.length, 0);
  await assert.rejects(peer.handleSignal({ media: metadata() }), { code: "CANCELLED" });
});

test("renegotiation preserves unchanged senders through polite rollback", async () => {
  const { peer, pc } = setup(true);
  await peer.initialize(new Stream([new Track("audio"), new Track("video")]));
  await peer.handleSignal({ description: { type: "offer", sdp: "initial" }, media: metadata() });
  for (const t of pc.transceivers) t.sender.replaceTrack = async () => { throw new Error("Unchanged sender should not be rebound during rollback"); };
  pc.signalingState = "have-local-offer";
  await peer.handleSignal({ description: { type: "offer", sdp: "collision" }, media: metadata() });
  assert.equal(pc.signalingState, "stable"); peer.close();
});
