import mongoose from "mongoose";

const userSchema = new mongoose.Schema(
  {
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },
    passwordHash: { type: String, required: true },
    name: { type: String, required: true, trim: true },
    role: { type: String, enum: ["fan", "admin"], default: "fan" },
  },
  { timestamps: true },
);

const matchSchema = new mongoose.Schema(
  {
    matchId: { type: String, required: true, unique: true, index: true },
    title: { type: String, required: true },
    teamA: { type: String, required: true },
    teamB: { type: String, required: true },
    maxOvers: { type: Number, default: 5 },
    status: { type: String, enum: ["live", "completed"], default: "live" },
    cycle: { type: Number, default: 1 },
    currentInnings: { type: Number, default: 1 },
    lastSeq: { type: Number, default: 0 },
  },
  { timestamps: true },
);

const ballSchema = new mongoose.Schema(
  {
    matchId: { type: String, required: true, index: true },
    cycle: { type: Number, required: true, default: 1 },
    seq: { type: Number, required: true },
    innings: { type: Number, required: true },
    over: { type: Number, required: true },
    ballInOver: { type: Number, required: true },
    legal: { type: Boolean, required: true },
    batsman: { type: String, required: true },
    nonStriker: { type: String, default: "" },
    bowler: { type: String, required: true },
    runsOffBat: { type: Number, default: 0 },
    extras: { type: Number, default: 0 },
    extraType: {
      type: String,
      enum: ["none", "wide", "noball", "bye", "legbye"],
      default: "none",
    },
    totalRuns: { type: Number, required: true },
    wicket: { type: Boolean, default: false },
    wicketType: { type: String, default: "" },
    commentary: { type: String, default: "" },
  },
  { timestamps: true },
);
ballSchema.index({ matchId: 1, seq: 1 }, { unique: true });
ballSchema.index({ matchId: 1, cycle: 1, innings: 1, over: 1 });

const predictionSchema = new mongoose.Schema(
  {
    matchId: { type: String, required: true, index: true },
    cycle: { type: Number, required: true, default: 1 },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    userName: { type: String, required: true },
    innings: { type: Number, required: true },
    over: { type: Number, required: true },
    bucket: { type: String, enum: ["0-5", "6-10", "11+"], required: true },
    scored: { type: Boolean, default: false },
    points: { type: Number, default: 0 },
  },
  { timestamps: true },
);
predictionSchema.index(
  { matchId: 1, cycle: 1, userId: 1, innings: 1, over: 1 },
  { unique: true },
);

const chatSchema = new mongoose.Schema(
  {
    matchId: { type: String, required: true, index: true },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    userName: { type: String, required: true },
    text: { type: String, required: true },
  },
  { timestamps: true },
);

export const User = mongoose.model("User", userSchema);
export const Match = mongoose.model("Match", matchSchema);
export const Ball = mongoose.model("Ball", ballSchema);
export const Prediction = mongoose.model("Prediction", predictionSchema);
export const ChatMessage = mongoose.model("ChatMessage", chatSchema);
