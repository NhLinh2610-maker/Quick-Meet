import { MediaManager, ScreenShareManager, MeshClient, SocketIoSignaling } from "../src/index.js";

const $ = id => document.getElementById(id);
let client, socket, busy = false;
const remote = new Map();
const message = text => { $("message").textContent = text; };
function refresh() {
  const state = client?.getState(), joined = state?.status === "joined", prepared = state?.status === "ready";
  $("prepare").disabled = busy || Boolean(client && state.status !== "idle");
  for (const id of ["create", "join"]) $(id).disabled = busy || !prepared;
  for (const id of ["mic", "camera"]) $(id).disabled = busy || !(joined || prepared);
  $("share").disabled = busy || !joined || Boolean(state.shareState.ownerId);
  $("stopShare").disabled = busy || !joined || !state.mediaState.sharing;
  $("stats").disabled = busy || !joined;
  $("leave").disabled = !client || state.status === "idle";
  $("server").disabled = Boolean(client && state.status !== "idle");
  $("mic").textContent = state?.mediaState.micEnabled ? "Tắt mic" : "Bật mic";
  $("camera").textContent = state?.mediaState.cameraEnabled ? "Tắt camera" : "Bật camera";
  $("session").textContent = state ? state.status + (state.roomId ? " · " + state.roomId : "") : "Chưa chuẩn bị";
  $("participants").textContent = state?.participants.map(p => p.displayName + (p.self ? " (Bạn)" : "") +
    (p.mediaState?.micEnabled === false ? " [mic tắt]" : "")).join(" · ") ?? "";
}
async function loadSocketIo(server) {
  const url = new URL(server);
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("Signaling URL cần HTTP hoặc HTTPS.");
  await new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = new URL("/socket.io/socket.io.js", url).href;
    script.onload = resolve; script.onerror = () => { script.remove(); reject(new Error("Không tải được Socket.IO client. Kiểm tra backend đã chạy và serveClient được bật.")); };
    document.head.append(script);
  });
  return window.io(url.origin, { autoConnect: false, reconnection: false });
}
function removePeer(peerId) {
  for (const [key, item] of remote) if (item.peerId === peerId) {
    item.element.pause(); item.element.srcObject = null; item.container.remove(); remote.delete(key);
  }
}
async function initialize() {
  client?.dispose(); socket?.disconnect();
  for (const item of [...remote.values()]) removePeer(item.peerId);
  socket = await loadSocketIo($("server").value);
  client = new MeshClient({ signaling: new SocketIoSignaling(socket), media: new MediaManager(), screen: new ScreenShareManager() });
  client.on("local-stream", stream => { $("local").srcObject = stream; });
  client.on("screen-stream", stream => { $("localScreen").srcObject = stream; });
  for (const event of ["session-state", "participants", "media-state", "share-state"]) client.on(event, refresh);
  for (const event of ["error", "warning"]) client.on(event, value => message(value.code + ": " + value.message));
  client.on("left", () => { for (const item of [...remote.values()]) removePeer(item.peerId); });
  client.on("peer-left", ({ peerId }) => removePeer(peerId));
  client.on("remote-stream", ({ peerId, source, stream }) => {
    const key = peerId + ":" + source;
    let item = remote.get(key);
    if (!stream) { if (item) { item.element.srcObject = null; item.container.hidden = true; } return; }
    if (!item) {
      const video = ["camera", "screen"].includes(source);
      const element = document.createElement(video ? "video" : "audio"); element.autoplay = true; element.playsInline = true; element.muted = video;
      const container = document.createElement(video ? "figure" : "div"); container.append(element);
      if (video) { const caption = document.createElement("figcaption"); caption.textContent = peerId + " · " + source; container.append(caption); }
      $(video ? "videos" : "audio").append(container);
      item = { peerId, element, container }; remote.set(key, item);
    }
    item.container.hidden = false; item.element.srcObject = stream;
    item.element.play().catch(() => message("Bấm Phát âm thanh cuộc gọi để bật tự phát."));
  });
}
function action(id, fn) {
  $(id).addEventListener("click", async () => {
    busy = true; refresh();
    try { await fn(); } catch (error) { message((error.code ?? error.name) + ": " + error.message); }
    finally { busy = false; refresh(); }
  });
}
action("prepare", async () => { await initialize(); await client.prepareMedia(); message("Đã chuẩn bị: " + JSON.stringify(client.getState().mediaState.availability)); });
action("create", async () => { const state = await client.create({ displayName: $("name").value }); $("room").value = state.roomId; });
action("join", () => client.join({ roomId: $("room").value, displayName: $("name").value }));
action("mic", () => client.setMicEnabled(!client.getState().mediaState.micEnabled));
action("camera", () => client.setCameraEnabled(!client.getState().mediaState.cameraEnabled));
action("share", () => client.startScreenShare());
action("stopShare", () => client.stopScreenShare());
action("leave", () => client.leave());
action("stats", async () => { $("statistics").textContent = JSON.stringify(await client.sampleStats(), null, 2); });
action("play", () => Promise.all([...remote.values()].map(item => item.element.play())));
window.addEventListener("pagehide", () => client?.dispose());
refresh();
