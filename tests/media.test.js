import test from "node:test";
import assert from "node:assert/strict";
import { MediaManager, ScreenShareManager } from "../src/index.js";
import { deferred, Track, Stream, streamFactory } from "./helpers.js";

test("prepare retains pre-join toggles and reuses capture", async () => {
  let calls = 0;
  const media = new MediaManager({ createStream: streamFactory, mediaDevices: {
    async getUserMedia(c) { calls++; return new Stream([new Track(c.audio ? "audio" : "video")]); }
  } });
  media.setMicEnabled(false);
  const stream = await media.start();
  assert.equal(stream.getAudioTracks()[0].enabled, false);
  assert.equal(media.getState().cameraEnabled, true);
  assert.equal(await media.start(), stream);
  assert.equal(calls, 2);
  media.stop();
  assert.ok(stream.getTracks().every(t => t.readyState === "ended"));
});
test("device denial falls back to the other device", async () => {
  const media = new MediaManager({ createStream: streamFactory, mediaDevices: {
    async getUserMedia(c) { if(c.video) throw new DOMException("denied", "NotAllowedError"); return new Stream([new Track("audio")]); }
  } });
  await media.start();
  assert.deepEqual(media.getState().availability, { microphone: true, camera: false });
  assert.equal(media.getState().deviceErrors.camera.code, "NotAllowedError");
  media.stop();
});
test("no capture support permits receive-only preparation", async () => {
  const media = new MediaManager({ mediaDevices: {}, createStream: streamFactory });
  assert.equal(await media.start(), null);
  assert.equal(media.prepared, true);
  assert.equal(media.getState().micEnabled, false);
});
test("stop cancels pending device capture and stops its late result", async () => {
  const pending = deferred(), track = new Track("audio");
  const media = new MediaManager({ createStream: streamFactory, mediaDevices: { getUserMedia: () => pending.promise } });
  const operation = media.start();
  assert.equal(media.start(), operation);
  media.stop();
  pending.resolve(new Stream([track]));
  await assert.rejects(operation, { code: "CANCELLED" });
  assert.equal(track.readyState, "ended");
  assert.equal(media.stream, null);
});
test("screen capture invokes browser synchronously, requests audio, and handles browser stop", async () => {
  let called = false;
  const track = new Track("video"), audio = new Track("audio");
  const screen = new ScreenShareManager({ mediaDevices: { getDisplayMedia(c) {
    called = true; assert.equal(c.audio, true); return Promise.resolve(new Stream([track, audio]));
  } } });
  const operation = screen.start();
  assert.equal(called, true);
  await operation;
  track.end();
  assert.equal(screen.stream, null);
  assert.equal(audio.readyState, "ended");
});
test("late screen result is discarded after cancellation", async () => {
  const pending = deferred(), track = new Track("video");
  const screen = new ScreenShareManager({ mediaDevices: { getDisplayMedia: () => pending.promise } });
  const operation = screen.start(); screen.stop(); pending.resolve(new Stream([track]));
  await assert.rejects(operation, { code: "CANCELLED" });
  assert.equal(track.readyState, "ended");
});
test("ended device updates availability", async () => {
  const track = new Track("video");
  const media = new MediaManager({ createStream: streamFactory, mediaDevices: { getUserMedia: async () => new Stream([track]) } });
  await media.start({ audio: false, video: true }); track.end();
  assert.equal(media.getState().cameraEnabled, false);
});
