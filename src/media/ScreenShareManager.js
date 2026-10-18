import { Emitter } from "../utils/Emitter.js";
import { displayConstraints } from "../config/media.config.js";
import { coreError } from "../utils/errors.js";

export class ScreenShareManager extends Emitter {
  stream = null;
  #generation = 0;
  #pending = null;
  constructor({ mediaDevices } = {}) {
    super();
    this.mediaDevices = mediaDevices;
  }
  start() {
    if (this.stream) return Promise.resolve(this.stream);
    if (this.#pending) return this.#pending;
    const devices = this.mediaDevices ?? globalThis.navigator?.mediaDevices;
    if (!devices?.getDisplayMedia) return Promise.reject(coreError("SCREEN_UNAVAILABLE", "Trình duyệt chưa hỗ trợ chia sẻ màn hình."));
    const generation = this.#generation;
    // Call before any await: preserve the click's transient user activation.
    let capture;
    try { capture = devices.getDisplayMedia(displayConstraints); }
    catch (error) { return Promise.reject(error); }
    const operation = Promise.resolve(capture).then(stream => {
      const video = stream.getVideoTracks()[0];
      if (generation !== this.#generation || !video || video.readyState === "ended") {
        stream.getTracks().forEach(track => track.stop());
        throw coreError("CANCELLED", "Chia sẻ đã bị hủy hoặc nguồn đã kết thúc.");
      }
      this.stream = stream;
      video.addEventListener("ended", () => { if (this.stream === stream) this.stop(); }, { once: true });
      this.emit("screen-stream", stream);
      return stream;
    });
    this.#pending = operation;
    operation.finally(() => { if (this.#pending === operation) this.#pending = null; }).catch(() => {});
    return operation;
  }
  stop() {
    this.#generation++;
    this.#pending = null;
    const stream = this.stream;
    this.stream = null;
    for (const track of stream?.getTracks() ?? []) track.stop();
    if (stream) this.emit("screen-stream", null);
  }
}
