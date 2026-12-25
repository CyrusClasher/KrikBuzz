import express from "express";
import cors from "cors";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { User, Match, Ball, Prediction, ChatMessage } from "./models.js";
import { BUCKETS, computeMatchScorecard } from "./scorecard.js";
import { moderateChatMessage, answerMatchQuestion } from "./ai.js";
import { bowlNextBall } from "./simulator.js";

const JWT_SECRET = process.env.JWT_SECRET || "dev-secret";
const chatRateBuckets = new Map();

function signToken(user) {
  return jwt.sign(
    {
      sub: user._id.toString(),
      role: user.role,
      name: user.name,
      email: user.email,
    },
    JWT_SECRET,
    { expiresIn: "7d" },
  );
}

function requireAuth(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: "Missing bearer token" });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ error: "Invalid token" });
  }
}

function requireAdmin(req, res, next) {
  if (req.user?.role !== "admin")
    return res.status(403).json({ error: "Admin role required" });
  next();
}

function checkChatRateLimit(userId) {
  const now = Date.now();
  const windowMs = 10_000;
  const stamps = (chatRateBuckets.get(userId) || []).filter(
    (t) => now - t < windowMs,
  );
  if (stamps.length >= 5) {
    chatRateBuckets.set(userId, stamps);
    return false;
  }
  stamps.push(now);
  chatRateBuckets.set(userId, stamps);
  return true;
}

export function createApp(wsHub) {
  const app = express();
  app.use(cors());
  app.use(express.json());

  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  app.post("/api/auth/signup", async (req, res) => {
    try {
      const { email, password, name } = req.body || {};
      if (!email || !password || !name)
        return res
          .status(400)
          .json({ error: "email, password, and name are required" });
      const existing = await User.findOne({
        email: email.toLowerCase().trim(),
      });
      if (existing)
        return res.status(409).json({ error: "Email already registered" });

      const isAdminSecretValid =
        process.env.ADMIN_SECRET &&
        req.headers["x-admin-secret"] === process.env.ADMIN_SECRET;
      const role = isAdminSecretValid ? "admin" : "fan";
      const passwordHash = await bcrypt.hash(password, 10);
      const user = await User.create({ email, passwordHash, name, role });
      const token = signToken(user);
      res
        .status(201)
        .json({
          token,
          user: {
            id: user._id,
            email: user.email,
            name: user.name,
            role: user.role,
          },
        });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/auth/login", async (req, res) => {
    try {
      const { email, password } = req.body || {};
      if (!email || !password)
        return res
          .status(400)
          .json({ error: "email and password are required" });
      const user = await User.findOne({ email: email.toLowerCase().trim() });
      if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
        return res.status(401).json({ error: "Invalid credentials" });
      }
      const token = signToken(user);
      res.json({
        token,
        user: {
          id: user._id,
          email: user.email,
          name: user.name,
          role: user.role,
        },
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/matches", async (_req, res) => {
    const matches = await Match.find().lean();
    const enriched = await Promise.all(
      matches.map(async (m) => {
        const balls = await Ball.find({ matchId: m.matchId, cycle: m.cycle })
          .sort({ seq: 1 })
          .lean();
        return { ...m, scorecard: computeMatchScorecard(m, balls) };
      }),
    );
    res.json({ matches: enriched });
  });

  app.get("/api/matches/:id/balls", async (req, res) => {
    const since = Number(req.query.since ?? 0);
    const safeSince = Number.isNaN(since) ? 0 : since;
    const balls = await Ball.find({
      matchId: req.params.id,
      seq: { $gt: safeSince },
    })
      .sort({ seq: 1 })
      .lean();
    res.json({ balls });
  });

  app.post("/api/matches/:id/predictions", requireAuth, async (req, res) => {
    try {
      const { innings, over, bucket } = req.body || {};
      if (
        ![1, 2].includes(Number(innings)) ||
        typeof over !== "number" ||
        over < 0 ||
        !BUCKETS.includes(bucket)
      ) {
        return res
          .status(400)
          .json({
            error:
              "Valid innings (1|2), over (>=0), and bucket (0-5|6-10|11+) required",
          });
      }
      const match = await Match.findOne({ matchId: req.params.id }).lean();
      if (!match) return res.status(404).json({ error: "Match not found" });

      const overStarted = await Ball.exists({
        matchId: match.matchId,
        cycle: match.cycle,
        innings,
        over,
      });
      if (
        innings < match.currentInnings ||
        overStarted ||
        over >= match.maxOvers
      ) {
        return res
          .status(409)
          .json({ error: "Predictions are locked for this over" });
      }

      const pred = await Prediction.create({
        matchId: match.matchId,
        cycle: match.cycle,
        userId: req.user.sub,
        userName: req.user.name,
        innings,
        over,
        bucket,
      });
      res.status(201).json({ prediction: pred });
    } catch (err) {
      if (err.code === 11000)
        return res
          .status(409)
          .json({ error: "Already predicted for this over" });
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/matches/:id/leaderboard", async (req, res) => {
    const rows = await Prediction.aggregate([
      { $match: { matchId: req.params.id } },
      {
        $group: {
          _id: "$userId",
          name: { $first: "$userName" },
          points: { $sum: "$points" },
          predictions: { $sum: 1 },
        },
      },
      { $sort: { points: -1, predictions: -1 } },
      { $limit: 50 },
    ]);
    res.json({
      leaderboard: rows.map((r) => ({
        userId: r._id,
        name: r.name,
        points: r.points,
        predictions: r.predictions,
      })),
    });
  });

  app.get("/api/matches/:id/chat", async (req, res) => {
    const messages = await ChatMessage.find({ matchId: req.params.id })
      .sort({ createdAt: -1 })
      .limit(50)
      .lean();
    res.json({ messages: messages.reverse() });
  });

  app.post("/api/matches/:id/chat", requireAuth, async (req, res) => {
    const text = String(req.body?.text || "").trim();
    if (!text || text.length > 280)
      return res
        .status(400)
        .json({ error: "Message must be 1-280 characters" });
    if (!checkChatRateLimit(req.user.sub)) {
      return res
        .status(429)
        .json({ error: "Rate limit exceeded: max 5 messages per 10 seconds" });
    }
    const mod = await moderateChatMessage(text);
    if (!mod.allowed) {
      return res
        .status(422)
        .json({
          error: "Message blocked by moderation",
          reason: mod.reason || "Policy violation",
        });
    }
    const msg = await ChatMessage.create({
      matchId: req.params.id,
      userId: req.user.sub,
      userName: req.user.name,
      text,
    });
    const payload = {
      id: msg._id,
      userName: msg.userName,
      text: msg.text,
      createdAt: msg.createdAt,
    };
    wsHub.broadcast(req.params.id, { type: "chat", message: payload });
    res.status(201).json({ message: payload });
  });

  app.post("/api/matches/:id/ask", async (req, res) => {
    const question = String(req.body?.question || "").trim();
    if (!question)
      return res.status(400).json({ error: "question is required" });
    const match = await Match.findOne({ matchId: req.params.id }).lean();
    if (!match) return res.status(404).json({ error: "Match not found" });

    const balls = await Ball.find({
      matchId: match.matchId,
      cycle: match.cycle,
    })
      .sort({ seq: 1 })
      .lean();
    const scorecard = computeMatchScorecard(match, balls);
    const answer = await answerMatchQuestion(question, scorecard);
    res.json({ answer });
  });

  app.post(
    "/api/matches/:id/simulate",
    requireAuth,
    requireAdmin,
    async (req, res) => {
      try {
        const result = await bowlNextBall(
          req.params.id,
          wsHub,
          req.body?.outcome || null,
        );
        res.status(201).json(result);
      } catch (err) {
        res.status(404).json({ error: err.message });
      }
    },
  );

  return app;
}

let vercelApp;
let mongoConnection;

export default async function handler(req, res) {
  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) {
    throw new Error("MONGO_URI must be configured in the Vercel environment");
  }

  if (mongoose.connection.readyState !== 1) {
    if (!mongoConnection) {
      mongoConnection = mongoose.connect(mongoUri).catch((error) => {
        mongoConnection = null;
        throw error;
      });
    }
    await mongoConnection;
  }

  if (!vercelApp) {
    vercelApp = createApp({
      // Vercel Functions cannot host the persistent WebSocket hub.
      broadcast() {},
    });
  }

  return vercelApp(req, res);
}
