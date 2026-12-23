import "dotenv/config";
import http from "http";
import mongoose from "mongoose";
import { createWsHub } from "./wsHub.js";
import { createApp } from "./app.js";
import { ensureDemoMatch, startDemoSimulator } from "./simulator.js";

const PORT = process.env.PORT || 4000;
const MONGO_URI = process.env.MONGO_URI || "mongodb://127.0.0.1:27017/krikbuzz";

async function main() {
  await mongoose.connect(MONGO_URI);
  await ensureDemoMatch();

  const server = http.createServer();
  const wsHub = createWsHub(server);
  const app = createApp(wsHub);
  server.on("request", app);

  startDemoSimulator(wsHub, 3000);

  server.listen(PORT, () => {
    console.log(`Krikbuzz Live listening on http://localhost:${PORT}`);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
