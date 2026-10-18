import test from "node:test";
import assert from "node:assert/strict";
import { MediaManager } from "../src/index.js";
import { Hub, client } from "./mesh-helpers.js";
import { Track, Stream, streamFactory, deferred } from "./helpers.js";

const observe = promise => promise.then(
  () => ({ resolved: true }), error => ({ resolved: false, code: error.code })
);

function pendingCamera() {
  const camera = deferred(), cameraRequested = deferred(), mic = new Track("audio");
  const media = new MediaManager({ createStream: streamFactory, mediaDevices: {
    getUserMedia(constraints) {
      if (constraints.audio) return Promise.resolve(new Stream([mic]));
      cameraRequested.resolve(); return camera.promise;
    }
  } });
  return { media, mic, camera, cameraRequested };
}

test("review media: late camera rejection after stop leaves no acquired tracks or stream", async () => {
  const { media, mic, camera, cameraRequested } = pendingCamera();
  const published = []; media.on("local-stream", stream => { if (stream) published.push(stream); });
  const outcome = observe(media.start()); await cameraRequested.promise;
  media.stop(); const immediateState = mic.readyState;
  camera.reject(new DOMException("camera denied after cancel", "NotAllowedError"));
  try {
    assert.equal(immediateState, "ended");
    assert.deepEqual(await outcome, { resolved: false, code: "CANCELLED" });
    assert.deepEqual(published, []); assert.equal(media.stream, null); assert.equal(media.prepared, false);
  } finally { media.stop(); }
});

for (const lateResult of ["resolve", "reject"]) {
  test("review media: old camera " + lateResult + " preserves a completed replacement capture", async () => {
    const { media, mic, camera, cameraRequested } = pendingCamera();
    const oldOutcome = observe(media.start()); await cameraRequested.promise; media.stop();
    const newMic = new Track("audio"), lateCamera = new Track("video");
    media.setMicEnabled(false);
    media.mediaDevices = { async getUserMedia(c) {
      if (c.audio) return new Stream([newMic]);
      throw new DOMException("new camera denied", "NotAllowedError");
    } };
    const replacement = await media.start(), state = media.getState(), published = [];
    media.on("local-stream", stream => published.push(stream));
    if (lateResult === "resolve") camera.resolve(new Stream([lateCamera]));
    else camera.reject(new DOMException("old camera denied", "NotAllowedError"));
    try {
      assert.deepEqual(await oldOutcome, { resolved: false, code: "CANCELLED" });
      assert.equal(mic.readyState, "ended");
      if (lateResult === "resolve") assert.equal(lateCamera.readyState, "ended");
      assert.equal(media.stream, replacement); assert.equal(media.prepared, true);
      assert.equal(newMic.readyState, "live"); assert.equal(newMic.enabled, false);
      assert.deepEqual(media.getState(), state); assert.deepEqual(published, []);
      assert.equal(await media.start(), replacement);
    } finally { media.stop(); }
  });

  test("review media: old camera " + lateResult + " cannot lose ownership of a pending replacement", async () => {
    const { media, camera, cameraRequested } = pendingCamera();
    const oldOutcome = observe(media.start()); await cameraRequested.promise; media.stop();
    const newMic = new Track("audio"), newCamera = deferred(), newCameraRequested = deferred();
    media.mediaDevices = { getUserMedia(c) {
      if (c.audio) return Promise.resolve(new Stream([newMic]));
      newCameraRequested.resolve(); return newCamera.promise;
    } };
    const newOutcome = observe(media.start()); await newCameraRequested.promise;
    const oldLateTrack = new Track("video");
    if (lateResult === "resolve") camera.resolve(new Stream([oldLateTrack]));
    else camera.reject(new Error("old camera failed"));
    assert.deepEqual(await oldOutcome, { resolved: false, code: "CANCELLED" });
    assert.equal(newMic.readyState, "live");
    media.stop(); const immediateState = newMic.readyState;
    const newLateTrack = new Track("video"); newCamera.resolve(new Stream([newLateTrack]));
    try {
      assert.equal(immediateState, "ended");
      assert.deepEqual(await newOutcome, { resolved: false, code: "CANCELLED" });
      assert.equal(newLateTrack.readyState, "ended"); assert.equal(media.stream, null);
    } finally { media.stop(); }
  });
}

test("review media: MeshClient.leave releases the acquired mic during prepareMedia", async () => {
  const hub = new Hub(), a = client(hub), { media, mic, camera, cameraRequested } = pendingCamera();
  a.media.mediaDevices = media.mediaDevices;
  const outcome = observe(a.mesh.prepareMedia()); await cameraRequested.promise;
  await a.mesh.leave(); const immediateState = mic.readyState;
  const lateCamera = new Track("video"); camera.resolve(new Stream([lateCamera]));
  try {
    assert.equal(immediateState, "ended");
    assert.deepEqual(await outcome, { resolved: false, code: "CANCELLED" });
    assert.equal(lateCamera.readyState, "ended"); assert.equal(a.media.stream, null);
    assert.equal(a.mesh.status, "idle"); assert.equal(a.mesh.roomId, null);
    assert.equal(a.mesh.peers.size, 0); assert.equal(hub.members.size, 0);
  } finally { a.mesh.dispose(); }
});
