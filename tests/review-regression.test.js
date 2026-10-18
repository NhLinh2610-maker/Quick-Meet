import test from "node:test";
import assert from "node:assert/strict";
import { MediaManager } from "../src/index.js";
import { Hub, client, TestPeer } from "./mesh-helpers.js";
import { Track, Stream, streamFactory, deferred } from "./helpers.js";

test("review: stop immediately releases mic while camera is pending", async () => {
  const camera = deferred();
  const cameraRequested = deferred();
  const mic = new Track("audio");
  const media = new MediaManager({
    createStream: streamFactory,
    mediaDevices: {
      getUserMedia(constraints) {
        if (constraints.audio) return Promise.resolve(new Stream([mic]));
        cameraRequested.resolve();
        return camera.promise;
      }
    }
  });
  const capture = media.start();
  // Observe rejection immediately, including implementations that cancel early.
  const outcome = capture.then(
    () => ({ resolved: true }),
    error => ({ resolved: false, code: error.code })
  );
  await cameraRequested.promise;
  media.stop();
  // Capture the state BEFORE unblocking camera; checking only afterward hides the bug.
  const micStateImmediatelyAfterStop = mic.readyState;
  const lateCamera = new Track("video");
  camera.resolve(new Stream([lateCamera]));
  try {
    assert.deepEqual(await outcome, { resolved: false, code: "CANCELLED" });
    assert.equal(micStateImmediatelyAfterStop, "ended");
    assert.equal(lateCamera.readyState, "ended");
    assert.equal(media.stream, null);
  } finally {
    media.stop();
  }
});

test("review: old peer failure cannot remove the peer after rejoin", async () => {
  const hub = new Hub();
  const a = client(hub);
  const b = client(hub);
  const oldBitrate = deferred();
  const oldBitrateStarted = deferred();
  let first = true;
  let oldPeer;
  let newPeer;
  a.mesh.createPeer = options => {
    const peer = new TestPeer(options);
    if (first) {
      first = false;
      oldPeer = peer;
      peer.setVideoBitrate = () => {
        oldBitrateStarted.resolve();
        return oldBitrate.promise;
      };
    }
    return peer;
  };
  try {
    await a.mesh.create({ displayName: "A" });
    await b.mesh.join({ roomId: "ABCDEF", displayName: "B" });
    await oldBitrateStarted.promise;
    const oldEvents = a.mesh.eventQueue;
    const peerId = b.mesh.selfId;
    await a.mesh.leave();
    await a.mesh.join({ roomId: "ABCDEF", displayName: "A again" });
    newPeer = a.mesh.peers.get(peerId);
    assert.ok(newPeer);
    const member = a.mesh.members.get(peerId), notifications = [];
    for (const event of ["participants", "session-state", "peer-state", "error"]) {
      a.mesh.on(event, value => notifications.push({ event, value }));
    }
    oldBitrate.reject(new Error("old sender failed after rejoin"));
    await oldEvents;
    assert.ok(a.mesh.peers.get(peerId) === newPeer);
    assert.equal(a.mesh.members.has(peerId), true);
    assert.equal(a.mesh.members.get(peerId), member);
    assert.equal(hub.members.size, 2);
    assert.equal(a.mesh.status, "joined");
    assert.equal(Boolean(newPeer.closed), false);
    assert.equal(oldPeer.closed, true);
    assert.deepEqual(notifications, []);
    await a.mesh.leave();
    assert.equal(newPeer.closed, true);
  } finally {
    a.mesh.dispose();
    b.mesh.dispose();
    // Also clean an orphan if the current implementation fails the assertion.
    newPeer?.close();
  }
});
