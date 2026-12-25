import { WebSocketServer } from "ws";
import Redis from "ioredis";
import { Ball } from "./models.js";

export function createWsHub(server) {
  const wss = new WebSocketServer({ noServer: true });
  const rooms = new Map();
  let pub = null;
  let sub = null;

  // if (process.env.REDIS_URL) {
  //   pub = new Redis(process.env.REDIS_URL);
  //   sub = new Redis(process.env.REDIS_URL);
  const redisUrl = process.env.KV_URL || process.env.REDIS_URL;
  if (redisUrl) {
    pub = new Redis(redisUrl);
    sub = new Redis(redisUrl);
    sub.psubscribe("match:*");
    sub.on("pmessage", (_pattern, channel, raw) => {
      const matchId = channel.slice("match:".length);
      fanOutLocal(matchId, JSON.parse(raw));
    });
  }

  function fanOutLocal(matchId, payload) {
    const clients = rooms.get(matchId);
    if (!clients) return;
    const raw = JSON.stringify(payload);
    for (const client of clients) {
      if (client.readyState !== 1) continue;
      if (client._replaying) {
        client._buffer.push(payload);
      } else {
        client.send(raw);
      }
    }
  }

  function broadcast(matchId, payload) {
    if (pub) {
      pub.publish(`match:${matchId}`, JSON.stringify(payload));
    } else {
      fanOutLocal(matchId, payload);
    }
  }

  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (url.pathname !== "/ws") {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req, url);
    });
  });

  wss.on("connection", async (ws, _req, url) => {
    const matchId = url.searchParams.get("matchId") || "demo";
    const sinceParam = url.searchParams.get("since");
    const since =
      sinceParam !== null && !Number.isNaN(Number(sinceParam))
        ? Number(sinceParam)
        : null;

    ws._replaying = true;
    ws._buffer = [];

    if (!rooms.has(matchId)) rooms.set(matchId, new Set());
    rooms.get(matchId).add(ws);

    ws.on("close", () => {
      const set = rooms.get(matchId);
      if (set) {
        set.delete(ws);
        if (set.size === 0) rooms.delete(matchId);
      }
    });

    try {
      let lastSentSeq = since ?? -1;
      if (since !== null) {
        const missed = await Ball.find({ matchId, seq: { $gt: since } })
          .sort({ seq: 1 })
          .lean();
        for (const ball of missed) {
          if (ws.readyState !== 1) break;
          ws.send(JSON.stringify({ type: "ball", seq: ball.seq, ball }));
          lastSentSeq = Math.max(lastSentSeq, ball.seq);
        }
      }
      for (const item of ws._buffer) {
        if (ws.readyState !== 1) break;
        if (item.type === "ball" && item.seq <= lastSentSeq) continue;
        ws.send(JSON.stringify(item));
        if (item.type === "ball") lastSentSeq = Math.max(lastSentSeq, item.seq);
      }
    } finally {
      ws._buffer = [];
      ws._replaying = false;
    }
  });

  return { broadcast, wss };
}
