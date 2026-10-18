import { Emitter } from "../utils/Emitter.js";
import { mediaConstraints } from "../config/media.config.js";
import { coreError, errorPayload } from "../utils/errors.js";

export class MediaManager extends Emitter {
  stream = null;
  micEnabled = true;
  cameraEnabled = true;
  availability = { microphone: false, camera: false };
  deviceErrors = {};
  prepared = false;
  #generation = 0;
  #pending = null;
  #captureTask = null;

  constructor({ mediaDevices, createStream } = {}) {
    super();
    this.mediaDevices = mediaDevices;
    this.createStream = createStream ?? (tracks => new MediaStream(tracks));
  }
  start(constraints = mediaConstraints) {
    if (this.prepared) return Promise.resolve(this.stream);
    if (this.#pending) return this.#pending;
    const task = { generation: this.#generation, tracks: [] };
    this.#captureTask = task;
    const operation = this.#capture(constraints, task);
    this.#pending = operation;
    operation.finally(() => { if (this.#pending === operation) this.#pending = null; }).catch(() => {});
    return operation;
  }
  async #capture(constraints, task) {
    const devices = this.mediaDevices ?? globalThis.navigator?.mediaDevices;
    const { generation, tracks } = task;
    const availability = { microphone: false, camera: false };
    const errors = {};
    try {
      // Separate requests allow the other device to work when one is denied/missing.
      for (const [kind, source] of [["audio", "microphone"], ["video", "camera"]]) {
        if (!constraints[kind]) continue;
        try {
          if (!devices?.getUserMedia) throw coreError("MEDIA_UNAVAILABLE", "Camera/micro cần localhost hoặc HTTPS và trình duyệt hỗ trợ.");
          const stream = await devices.getUserMedia({ audio: false, video: false, [kind]: constraints[kind] });
          if (generation !== this.#generation) {
            stream.getTracks().forEach(track => track.stop());
            throw coreError("CANCELLED", "Đã hủy chuẩn bị thiết bị.");
          }
          const expected = stream.getTracks().filter(track => track.kind === kind && track.readyState !== "ended");
          stream.getTracks().filter(track => !expected.includes(track)).forEach(track => track.stop());
          tracks.push(...expected);
          availability[source] = expected.length > 0;
        } catch (error) {
          if (generation !== this.#generation) throw coreError("CANCELLED", "Đã hủy chuẩn bị thiết bị.");
          errors[source] = errorPayload(error, error.name ?? "MEDIA_UNAVAILABLE");
        }
      }
      if (generation !== this.#generation) throw coreError("CANCELLED", "Đã hủy chuẩn bị thiết bị.");
      this.stream = tracks.length ? this.createStream(tracks) : null;
      this.availability = availability;
      this.deviceErrors = errors;
      this.prepared = true;
      for (const track of tracks) {
        track.enabled = track.kind === "audio" ? this.micEnabled : this.cameraEnabled;
        track.addEventListener("ended", () => {
          if (generation !== this.#generation) return;
          this.availability[track.kind === "audio" ? "microphone" : "camera"] = false;
          this.emit("media-state", this.getState());
        }, { once: true });
      }
      this.emit("local-stream", this.stream);
      this.emit("media-state", this.getState());
      return this.stream;
    } catch (error) {
      tracks.forEach(track => track.stop());
      throw error;
    } finally {
      // A late result may belong to a cancelled capture, never to its replacement.
      if (this.#captureTask === task) this.#captureTask = null;
    }
  }
  setMicEnabled(enabled) {
    this.micEnabled = Boolean(enabled);
    for (const track of this.stream?.getAudioTracks() ?? []) track.enabled = this.micEnabled;
    this.emit("media-state", this.getState());
  }
  setCameraEnabled(enabled) {
    this.cameraEnabled = Boolean(enabled);
    for (const track of this.stream?.getVideoTracks() ?? []) track.enabled = this.cameraEnabled;
    this.emit("media-state", this.getState());
  }
  getState() {
    return {
      micEnabled: this.micEnabled && this.availability.microphone,
      cameraEnabled: this.cameraEnabled && this.availability.camera,
      availability: { ...this.availability }, deviceErrors: { ...this.deviceErrors }
    };
  }
  stop() {
    this.#generation++;
    this.#pending = null;
    // Release already acquired devices even while the next native prompt is pending.
    for (const track of this.#captureTask?.tracks ?? []) track.stop();
    this.#captureTask = null;
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    this.stream = null;
    this.prepared = false;
    this.availability = { microphone: false, camera: false };
    this.deviceErrors = {};
    this.emit("local-stream", null);
    this.emit("media-state", this.getState());
  }
}
