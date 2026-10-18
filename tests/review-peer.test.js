import test from "node:test";
import assert from "node:assert/strict";
import { Hub, client, TestPeer } from "./mesh-helpers.js";
import { deferred } from "./helpers.js";

for (const stage of ["initialize", "camera"]) {
  test("review peer: obsolete " + stage + " completion cannot configure or notify the new session", async () => {
    const hub = new Hub(), a = client(hub), b = client(hub), pending = deferred(), started = deferred();
    let oldPeer; const oldBitrateCalls = [];
    a.mesh.createPeer = options => {
      const peer = new TestPeer(options);
      if (!oldPeer) {
        oldPeer = peer;
        if (stage === "initialize") peer.initialize = () => { started.resolve(); return pending.promise; };
        peer.setVideoBitrate = (value, { source }) => {
          oldBitrateCalls.push(source);
          if (stage === "camera") { started.resolve(); return pending.promise; }
          return Promise.resolve();
        };
      }
      return peer;
    };
    let newPeer;
    try {
      await a.mesh.create({ displayName: "A" }); await b.mesh.join({ roomId: "ABCDEF", displayName: "B" });
      await started.promise; const oldEvents = a.mesh.eventQueue, peerId = b.mesh.selfId;
      await a.mesh.leave(); await a.mesh.join({ roomId: "ABCDEF", displayName: "A again" });
      newPeer = a.mesh.peers.get(peerId); const member = a.mesh.members.get(peerId), notifications = [];
      for (const event of ["participants", "session-state", "peer-state", "error"]) a.mesh.on(event, value => notifications.push({ event, value }));
      pending.resolve(); await oldEvents;
      assert.deepEqual(oldBitrateCalls, stage === "camera" ? ["camera"] : []);
      assert.deepEqual(notifications, []);
      assert.equal(a.mesh.peers.get(peerId), newPeer); assert.equal(a.mesh.members.get(peerId), member);
      assert.equal(oldPeer.closed, true); assert.equal(Boolean(newPeer.closed), false);
      assert.equal(a.mesh.status, "joined"); await a.mesh.leave(); assert.equal(newPeer.closed, true);
    } finally { pending.resolve(); a.mesh.dispose(); b.mesh.dispose(); newPeer?.close(); }
  });
}

for (const stage of ["initialize", "camera", "screen"]) {
  test("review peer: current-session " + stage + " failure still closes, removes and reports the peer", async () => {
    const hub = new Hub(), a = client(hub), b = client(hub), errors = [];
    const failure = Object.assign(new Error("current " + stage + " failed"), { code: "TEST_PEER_FAILURE" });
    let failedPeer;
    a.mesh.on("error", value => errors.push(value));
    a.mesh.createPeer = options => {
      const peer = failedPeer = new TestPeer(options);
      if (stage === "initialize") peer.initialize = async () => { throw failure; };
      else peer.setVideoBitrate = async (value, { source }) => { if (source === stage) throw failure; };
      return peer;
    };
    try {
      await a.mesh.create({ displayName: "A" }); await b.mesh.join({ roomId: "ABCDEF", displayName: "B" });
      await a.mesh.eventQueue;
      assert.equal(failedPeer.closed, true); assert.equal(a.mesh.peers.size, 0); assert.equal(a.mesh.members.size, 0);
      assert.equal(a.mesh.status, "joined");
      assert.deepEqual(errors, [{ code: failure.code, message: failure.message }]);
    } finally { a.mesh.dispose(); b.mesh.dispose(); }
  });
}
