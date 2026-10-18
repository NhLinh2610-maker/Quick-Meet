import test from "node:test";
import assert from "node:assert/strict";
import { StatsSampler } from "../src/index.js";

const input = (bytesSent, timestamp, peerId = "A") => [{ peerId, sources: [{ source: "camera", report: new Map([
  ["out", { id: "out", type: "outbound-rtp", bytesSent, timestamp }],
  ["in", { id: "in", type: "inbound-rtp", bytesSent: 999999, timestamp }]
]) }] }];
test("stats use timestamp deltas in ms, exclude inbound, and detect counter resets", () => {
  const sampler = new StatsSampler();
  assert.equal(sampler.sample(input(1000, 1000)).totalBitsPerSecond, null);
  assert.equal(sampler.sample(input(201000, 3000)).totalBitsPerSecond, 800000);
  assert.equal(sampler.sample(input(1000, 4000)).totalBitsPerSecond, null);
  assert.equal(sampler.sample(input(9000, 5000, "new-peer")).totalBitsPerSecond, null);
  assert.equal(sampler.sample([]).rows.length, 0);
  sampler.reset(); assert.equal(sampler.previous.size, 0);
});
