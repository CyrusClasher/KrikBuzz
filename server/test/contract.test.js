import { describe, it, expect, beforeAll, afterAll } from "vitest";
import http from "http";
import mongoose from "mongoose";
import request from "supertest";
import WebSocket from "ws";
import { createWsHub } from "../src/wsHub.js";
import { createApp } from "../src/app.js";
import { ensureDemoMatch } from "../src/simulator.js";
import { scorePrediction } from "../src/scorecard.js";

let server;
let baseUrl;
let wsUrl;
let fanToken;
let adminToken;

beforeAll(async () => {
  process.env.ADMIN_SECRET = "test-admin";
  await mongoose.connect(
    process.env.MONGO_URI || "mongodb://127.0.0.1:27017/krikbuzz_test",
  );
  await mongoose.connection.dropDatabase();
  await ensureDemoMatch();

  server = http.createServer();
  const wsHub = createWsHub(server);
  const app = createApp(wsHub);
  server.on("request", app);

  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
  wsUrl = `ws://127.0.0.1:${port}/ws`;
});

afterAll(async () => {
  server.close();
  await mongoose.disconnect();
});

describe("Krikbuzz Live Contract", () => {
  it("health check returns ok", async () => {
    const res = await request(baseUrl).get("/api/health");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok" });
  });

  it("enforces auth and admin role on /simulate", async () => {
    const fan = await request(baseUrl)
      .post("/api/auth/signup")
      .send({ email: "fan@test.com", password: "pw", name: "Fan" });
    expect(fan.status).toBe(201);
    fanToken = fan.body.token;

    const admin = await request(baseUrl)
      .post("/api/auth/signup")
      .set("x-admin-secret", "test-admin")
      .send({ email: "admin@test.com", password: "pw", name: "Admin" });
    expect(admin.body.user.role).toBe("admin");
    adminToken = admin.body.token;

    const forbidden = await request(baseUrl)
      .post("/api/matches/demo/simulate")
      .set("Authorization", `Bearer ${fanToken}`);
    expect(forbidden.status).toBe(403);
  });

  it("fans out balls to 50 clients in <1s and replays missed balls on reconnect", async () => {
    const clients = await Promise.all(
      Array.from(
        { length: 50 },
        () =>
          new Promise((resolve) => {
            const ws = new WebSocket(`${wsUrl}?matchId=demo`);
            ws.on("open", () => resolve(ws));
          }),
      ),
    );

    const start = Date.now();
    const received = clients.map(
      (ws) =>
        new Promise((resolve) => {
          ws.once("message", (raw) => resolve(JSON.parse(raw.toString())));
        }),
    );

    await request(baseUrl)
      .post("/api/matches/demo/simulate")
      .set("Authorization", `Bearer ${adminToken}`)
      .expect(201);
    const msgs = await Promise.all(received);
    expect(Date.now() - start).toBeLessThan(1000);
    expect(msgs.every((m) => m.type === "ball" && m.seq === 1)).toBe(true);
    clients.forEach((ws) => ws.close());

    await request(baseUrl)
      .post("/api/matches/demo/simulate")
      .set("Authorization", `Bearer ${adminToken}`)
      .expect(201);
    const replay = await new Promise((resolve) => {
      const ws = new WebSocket(`${wsUrl}?matchId=demo&since=1`);
      ws.once("message", (raw) => {
        ws.close();
        resolve(JSON.parse(raw.toString()));
      });
    });
    expect(replay.type).toBe("ball");
    expect(replay.seq).toBe(2);
  });

  it("blocks abusive chat with 422 and enforces 5 msg/10s rate limit", async () => {
    const abusive = await request(baseUrl)
      .post("/api/matches/demo/chat")
      .set("Authorization", `Bearer ${fanToken}`)
      .send({ text: "You are an idiot" });
    expect(abusive.status).toBe(422);

    for (let i = 0; i < 5; i++) {
      await request(baseUrl)
        .post("/api/matches/demo/chat")
        .set("Authorization", `Bearer ${fanToken}`)
        .send({ text: `Go India ${i}` })
        .expect(201);
    }
    const limited = await request(baseUrl)
      .post("/api/matches/demo/chat")
      .set("Authorization", `Bearer ${fanToken}`)
      .send({ text: "One too many" });
    expect(limited.status).toBe(429);
  });

  it("scores prediction buckets accurately", () => {
    expect(scorePrediction("0-5", 4)).toBe(10);
    expect(scorePrediction("6-10", 4)).toBe(3);
    expect(scorePrediction("11+", 4)).toBe(0);
  });
});
