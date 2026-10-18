import test from "node:test";
import assert from "node:assert/strict";
import { Hub, client } from "./mesh-helpers.js";
import { tick, deferred, Stream, Track } from "./helpers.js";

test("seven clients form complete mesh; capacity rejection cleans eighth capture", async () => {
  const hub = new Hub(), clients = Array.from({ length: 8 }, () => client(hub));
  for (let i = 0; i < 7; i++) await clients[i].mesh.join({ roomId: "abcdef", displayName: " Same name " });
  await tick();
  for (const { mesh } of clients.slice(0, 7)) {
    assert.equal(mesh.peers.size, 6); assert.equal(mesh.getState().participants.length, 7);
    assert.equal(mesh.displayName, "Same name");
  }
  await assert.rejects(clients[7].mesh.join({ roomId: "ABCDEF", displayName: "eighth" }), { code: "ROOM_FULL" });
  assert.equal(clients[7].media.stream, null);
  await Promise.all(clients.map(({ mesh }) => mesh.leave()));
});
test("events before ACK are replayed; foreign room/unknown sender cannot create peers", async () => {
  const hub = new Hub(), a = client(hub), b = client(hub), pending = deferred();
  const original = a.signaling.joinRoom;
  a.signaling.joinRoom = async p => { const ack = await original(p); await pending.promise; return ack; };
  const entering = a.mesh.join({ roomId: "ABCDEF", displayName: "A" }); await tick();
  await b.mesh.join({ roomId: "ABCDEF", displayName: "B" }); pending.resolve(); await entering;
  assert.equal(a.mesh.peers.size, 1);
  a.signaling.emit("webrtc:signal", { roomId: "OTHERX", from: b.mesh.selfId, payload: {} });
  a.signaling.emit("webrtc:signal", { roomId: "ABCDEF", from: "stranger", payload: {} });
  await tick(); assert.equal(a.mesh.peers.size, 1); assert.equal([...a.mesh.peers.values()][0].signals.length, 0);
  a.mesh.dispose(); b.mesh.dispose();
});
test("leave cancels a pending join and ignores its late ACK", async () => {
  const hub = new Hub(), a = client(hub), pending = deferred();
  a.signaling.joinRoom = () => pending.promise;
  const operation = a.mesh.join({ roomId: "ABCDEF", displayName: "A" }); await tick();
  await a.mesh.leave(); pending.resolve({ ok: true, roomId: "ABCDEF", selfId: "late", peers: [] });
  await assert.rejects(operation, { code: "CANCELLED" });
  assert.equal(a.mesh.roomId, null); assert.equal(a.media.stream, null); assert.equal(a.signaling.connected, false);
});
test("repeated leave/rejoin has no duplicate listeners or peers", async () => {
  const hub = new Hub(), a = client(hub), b = client(hub);
  await b.mesh.create({ displayName: "B" });
  for (let i = 0; i < 3; i++) {
    await a.mesh.join({ roomId: "ABCDEF", displayName: "A" }); await tick();
    assert.equal(b.mesh.peers.size, 1); await a.mesh.leave(); await tick(); assert.equal(b.mesh.peers.size, 0);
  }
  b.mesh.dispose(); a.mesh.dispose();
});
test("media changes publish presence and disconnect tears down all peers", async () => {
  const hub = new Hub(), a = client(hub), b = client(hub);
  await a.mesh.create({ displayName: "A" }); await b.mesh.join({ roomId: "ABCDEF", displayName: "B" });
  a.mesh.setMicEnabled(false); await tick();
  assert.equal(b.mesh.members.get(a.mesh.selfId).mediaState.micEnabled, false);
  const peers = [...a.mesh.peers.values()]; a.signaling.disconnect();
  assert.equal(a.mesh.status, "idle"); assert.equal(a.media.stream, null); assert.ok(peers.every(p => p.closed)); b.mesh.dispose();
});
test("exclusive screen share keeps camera, supports late join and releases on browser stop", async () => {
  const hub = new Hub(), a = client(hub), b = client(hub), c = client(hub);
  await a.mesh.create({ displayName: "A" }); await b.mesh.join({ roomId: "ABCDEF", displayName: "B" });
  const camera = a.media.stream.getVideoTracks()[0]; a.mesh.setCameraEnabled(false);
  await a.mesh.startScreenShare(); await tick();
  await assert.rejects(b.mesh.startScreenShare(), { code: "SHARE_BUSY" });
  await c.mesh.join({ roomId: "ABCDEF", displayName: "C" }); await tick();
  const latePeer = a.mesh.peers.get(c.mesh.selfId);
  assert.ok(latePeer.sources[0].screen); assert.equal(camera.enabled, false);
  a.screen.stream.getVideoTracks()[0].end(); await tick(); await tick();
  assert.equal(hub.ownerId, null); assert.equal(camera.readyState, "live"); assert.equal(camera.enabled, false);
  a.mesh.dispose(); b.mesh.dispose(); c.mesh.dispose();
});
test("simultaneous share requests grant one owner and stop losing capture", async () => {
  const hub = new Hub(), a = client(hub), b = client(hub);
  await a.mesh.create({ displayName: "A" }); await b.mesh.join({ roomId: "ABCDEF", displayName: "B" }); await tick();
  const results = await Promise.allSettled([a.mesh.startScreenShare(), b.mesh.startScreenShare()]);
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  assert.equal([a.screen.stream, b.screen.stream].filter(Boolean).length, 1);
  a.mesh.dispose(); b.mesh.dispose();
});
test("no server share lock is held while capture picker is pending; stop discards late capture", async () => {
  const hub = new Hub(), pending = deferred(), a = client(hub, { capture: () => pending.promise });
  await a.mesh.create({ displayName: "A" });
  const operation = a.mesh.startScreenShare(); assert.equal(hub.ownerId, null);
  await a.mesh.stopScreenShare(); const track = new Track("video"); pending.resolve(new Stream([track]));
  await assert.rejects(operation, { code: "CANCELLED" }); assert.equal(track.readyState, "ended"); a.mesh.dispose();
});
test("one sender failure rolls back all sharing and releases the token", async () => {
  const hub = new Hub(), a = client(hub), b = client(hub);
  await a.mesh.create({ displayName: "A" }); await b.mesh.join({ roomId: "ABCDEF", displayName: "B" }); await tick();
  a.mesh.peers.get(b.mesh.selfId).failSources = true;
  await assert.rejects(a.mesh.startScreenShare());
  assert.equal(a.screen.stream, null); assert.equal(hub.ownerId, null); a.mesh.dispose(); b.mesh.dispose();
});

test("leave tears down synchronously but blocks rejoin until leave ACK", async () => {
  const hub = new Hub(), a = client(hub), pending = deferred();
  await a.mesh.create({ displayName: "A" });
  a.signaling.leaveRoom = () => pending.promise;
  const leaving = a.mesh.leave();
  assert.equal(a.media.stream, null); assert.equal(a.mesh.peers.size, 0);
  await assert.rejects(a.mesh.join({ roomId: "ABCDEF", displayName: "A" }), { code: "INVALID_STATE" });
  pending.resolve({ ok: true }); await leaving; a.mesh.dispose();
});
test("late grant after stop is released without sending screen", async () => {
  const hub = new Hub(), a = client(hub), pending = deferred();
  await a.mesh.create({ displayName: "A" });
  const grant = a.signaling.requestShare;
  a.signaling.requestShare = async () => { const ack = await grant(); await pending.promise; return ack; };
  const operation = a.mesh.startScreenShare(); await tick();
  assert.equal(hub.ownerId, a.mesh.selfId);
  await a.mesh.stopScreenShare(); pending.resolve();
  await assert.rejects(operation, { code: "CANCELLED" });
  assert.equal(hub.ownerId, null); assert.equal(a.screen.stream, null); assert.equal(a.mesh.status, "joined"); a.mesh.dispose();
});
test("ambiguous share ACK discards socket membership to clear orphan ownership", async () => {
  const hub = new Hub(), a = client(hub);
  await a.mesh.create({ displayName: "A" });
  const grant = a.signaling.requestShare;
  a.signaling.requestShare = async () => { await grant(); throw Object.assign(new Error("lost ACK"), { code: "ACK_TIMEOUT" }); };
  await assert.rejects(a.mesh.startScreenShare(), { code: "ACK_TIMEOUT" }); await tick();
  assert.equal(a.signaling.connected, false); assert.equal(hub.ownerId, null); assert.equal(a.media.stream, null); a.mesh.dispose();
});
test("cancelled screen picker keeps the camera and never asks for ownership", async () => {
  const hub = new Hub(), a = client(hub, { capture: () => Promise.reject(new DOMException("cancel", "NotAllowedError")) });
  await a.mesh.create({ displayName: "A" }); const stream = a.media.stream;
  await assert.rejects(a.mesh.startScreenShare(), { name: "NotAllowedError" });
  assert.equal(a.media.stream, stream); assert.equal(hub.revision, 0); assert.equal(a.mesh.status, "joined"); a.mesh.dispose();
});

test("source update from an old session cannot follow peers into the next session", async () => {
  const hub = new Hub(), a = client(hub), b = client(hub), pending = deferred();
  await a.mesh.create({ displayName: "A" }); await b.mesh.join({ roomId: "ABCDEF", displayName: "B" }); await tick();
  const oldPeer = a.mesh.peers.get(b.mesh.selfId); oldPeer.setSources = () => pending.promise;
  const operation = a.mesh.startScreenShare(); await tick(); await a.mesh.leave({ disconnect: true });
  pending.resolve(); await assert.rejects(operation, { code: "CANCELLED" });
  assert.equal(a.mesh.peers.size, 0); assert.equal(a.screen.stream, null); a.mesh.dispose(); b.mesh.dispose();
});
