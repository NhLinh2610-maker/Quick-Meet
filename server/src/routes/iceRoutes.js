const express = require("express");
const config = require("../config");

const router = express.Router();

const DEFAULT_STUN = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" }
];

router.get("/", async (req, res) => {
  const { cloudflareTurnKeyId, cloudflareTurnApiToken, cloudflareTurnTtl } = config;

  // Nếu đã khai báo đủ 2 biến Cloudflare thì gọi API sinh credential tạm thời
  if (cloudflareTurnKeyId && cloudflareTurnApiToken) {
    try {
      const endpoint = `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(
        cloudflareTurnKeyId
      )}/credentials/generate-ice-servers`;

      const response = await fetch(endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${cloudflareTurnApiToken}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ ttl: cloudflareTurnTtl }),
        signal: AbortSignal.timeout(5000)
      });

      if (response.ok) {
        const data = await response.json();
        const cfServers = Array.isArray(data.iceServers)
          ? data.iceServers
          : data.iceServers
            ? [data.iceServers]
            : [];

        return res.json({
          ok: true,
          provider: "cloudflare",
          iceServers: [...DEFAULT_STUN, ...cfServers]
        });
      }

      const errText = await response.text();
      console.error(`[ICE] Cloudflare TURN lỗi HTTP ${response.status}:`, errText);
    } catch (err) {
      console.error("[ICE] Lỗi gọi Cloudflare TURN API:", err.message);
    }
  }

  // Fallback về STUN miễn phí của Google nếu chưa cấu hình TURN hoặc mất kết nối tới Cloudflare
  return res.json({
    ok: true,
    provider: "stun-fallback",
    iceServers: DEFAULT_STUN
  });
});

module.exports = router;
