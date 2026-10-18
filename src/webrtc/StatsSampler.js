// Sender reports exclude received audio/video, so totals do not double count them.
export class StatsSampler {
  previous = new Map();
  sample(peers) {
    const next = new Map(), rows = [];
    for (const { peerId, sources } of peers) for (const { source, report } of sources) {
      for (const stat of report.values()) {
        if (stat.type !== "outbound-rtp" || stat.isRemote || !Number.isFinite(stat.bytesSent)) continue;
        const key = JSON.stringify([peerId, source, stat.id]);
        const previous = this.previous.get(key);
        const elapsed = previous ? stat.timestamp - previous.timestamp : 0;
        const delta = previous ? stat.bytesSent - previous.bytesSent : -1;
        const bitsPerSecond = elapsed > 0 && delta >= 0 ? delta * 8000 / elapsed : null;
        next.set(key, { timestamp: stat.timestamp, bytesSent: stat.bytesSent });
        rows.push({ peerId, source, bytesSent: stat.bytesSent, bitsPerSecond,
          packetsSent: stat.packetsSent ?? null, framesPerSecond: stat.framesPerSecond ?? null,
          qualityLimitationReason: stat.qualityLimitationReason ?? null });
      }
    }
    this.previous = next;
    return { rows, totalBitsPerSecond: rows.some(row => row.bitsPerSecond !== null)
      ? rows.reduce((sum, row) => sum + (row.bitsPerSecond ?? 0), 0) : null };
  }
  reset() { this.previous.clear(); }
}
