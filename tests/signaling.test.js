import test from "node:test";
import assert from "node:assert/strict";
import { SocketIoSignaling } from "../src/index.js";
import { deferred, tick } from "./helpers.js";

class Socket {
  connected = false;
  listeners = new Map();
  sent = [];
  on(event, fn) { const set = this.listeners.get(event) ?? new Set(); set.add(fn); this.listeners.set(event, set); }
  off(event, fn) { this.listeners.get(event)?.delete(fn); }
  dispatch(event, value) { for (const fn of [...(this.listeners.get(event) ?? [])]) fn(value); }
  connect() {}
  disconnect() { this.connected = false; this.dispatch("disconnect", "manual"); }
  timeout() { return this; }
  emitWithAck(event, payload) { this.sent.push({ event, payload }); return this.response?.(event, payload) ?? { ok: true }; }
  emit(event, payload) { this.sent.push({ event, payload }); }
}
test("ACK starts after socket connection; listeners are cleaned", async () => {
  const socket = new Socket(), signaling = new SocketIoSignaling(socket);
  const operation = signaling.joinRoom({ roomId: "ABCDEF", displayName: "A" });
  await tick(); assert.equal(socket.sent.length, 0);
  socket.connected = true; socket.dispatch("connect"); await operation;
  assert.equal(socket.sent[0].event, "room:join");
  assert.ok([...socket.listeners.values()].every(set => !set.size));
});
test("server errors retain their codes", async () => {
  const socket = new Socket(); socket.connected = true;
  socket.response = () => ({ ok: false, error: { code: "ROOM_FULL", message: "full" } });
  await assert.rejects(new SocketIoSignaling(socket).joinRoom({}), { code: "ROOM_FULL" });
});
test("ACK timeout and disconnect reject and remove listeners", async () => {
  const socket = new Socket(); socket.connected = true; socket.response = () => new Promise(() => {});
  const signaling = new SocketIoSignaling(socket, { ackTimeout: 10 });
  await assert.rejects(signaling.createRoom({}), { code: "ACK_TIMEOUT" });
  const pending = signaling.createRoom({}); await tick(); socket.disconnect();
  await assert.rejects(pending, { code: "SIGNALING_DISCONNECTED" });
  assert.ok([...socket.listeners.values()].every(set => !set.size));
});
test("abort cancels a pending connection without sending create", async () => {
  const socket = new Socket(), controller = new AbortController();
  const pending = new SocketIoSignaling(socket).createRoom({}, { signal: controller.signal });
  controller.abort(); await assert.rejects(pending, { code: "CANCELLED" });
  assert.equal(socket.sent.length, 0);
});
test("late ACK after abort cannot change request outcome", async () => {
  const socket = new Socket(), wait = deferred(), controller = new AbortController();
  socket.connected = true; socket.response = () => wait.promise;
  const pending = new SocketIoSignaling(socket).requestShare("ABCDEF", { signal: controller.signal });
  await tick(); controller.abort(); wait.resolve({ ok: true, token: "late" });
  await assert.rejects(pending, { code: "CANCELLED" });
});
