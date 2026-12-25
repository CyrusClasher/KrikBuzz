import { Match, Ball, Prediction } from "./models.js";
import {
  computeMatchScorecard,
  computeInningsStats,
  scorePrediction,
} from "./scorecard.js";
import { generateBallCommentary, generateInningsSummary } from "./ai.js";

const TEAMS = {
  IND: [
    "R. Sharma",
    "Y. Jaiswal",
    "V. Kohli",
    "S. Yadav",
    "H. Pandya",
    "R. Pant",
    "R. Jadeja",
    "A. Patel",
    "J. Bumrah",
    "A. Singh",
    "M. Siraj",
  ],
  AUS: [
    "T. Head",
    "M. Marsh",
    "S. Smith",
    "G. Maxwell",
    "M. Stoinis",
    "T. David",
    "J. Inglis",
    "P. Cummins",
    "M. Starc",
    "A. Zampa",
    "J. Hazlewood",
  ],
};

const OUTCOMES = [
  {
    runsOffBat: 0,
    extras: 0,
    extraType: "none",
    wicket: false,
    legal: true,
    weight: 28,
  },
  {
    runsOffBat: 1,
    extras: 0,
    extraType: "none",
    wicket: false,
    legal: true,
    weight: 32,
  },
  {
    runsOffBat: 2,
    extras: 0,
    extraType: "none",
    wicket: false,
    legal: true,
    weight: 10,
  },
  {
    runsOffBat: 4,
    extras: 0,
    extraType: "none",
    wicket: false,
    legal: true,
    weight: 12,
  },
  {
    runsOffBat: 6,
    extras: 0,
    extraType: "none",
    wicket: false,
    legal: true,
    weight: 6,
  },
  {
    runsOffBat: 0,
    extras: 1,
    extraType: "wide",
    wicket: false,
    legal: false,
    weight: 4,
  },
  {
    runsOffBat: 1,
    extras: 1,
    extraType: "noball",
    wicket: false,
    legal: false,
    weight: 2,
  },
  {
    runsOffBat: 0,
    extras: 0,
    extraType: "none",
    wicket: true,
    wicketType: "caught",
    legal: true,
    weight: 6,
  },
];

function pickOutcome() {
  const total = OUTCOMES.reduce((s, o) => s + o.weight, 0);
  let r = Math.random() * total;
  for (const o of OUTCOMES) {
    r -= o.weight;
    if (r <= 0) return o;
  }
  return OUTCOMES[0];
}

export async function ensureDemoMatch() {
  let match = await Match.findOne({ matchId: "demo" });
  if (!match) {
    match = await Match.create({
      matchId: "demo",
      title: "IND vs AUS — Live T5 Thriller",
      teamA: "IND",
      teamB: "AUS",
      maxOvers: 5,
      status: "live",
      cycle: 1,
      currentInnings: 1,
      lastSeq: 0,
    });
  }
  return match;
}

async function settleOverPredictions(matchId, cycle, innings, over, wsHub) {
  const overBalls = await Ball.find({ matchId, cycle, innings, over }).lean();
  const actualRuns = overBalls.reduce((s, b) => s + b.totalRuns, 0);
  const preds = await Prediction.find({
    matchId,
    cycle,
    innings,
    over,
    scored: false,
  });
  if (preds.length === 0) return;

  for (const p of preds) {
    p.points = scorePrediction(p.bucket, actualRuns);
    p.scored = true;
    await p.save();
  }
  wsHub.broadcast(matchId, {
    type: "leaderboard_updated",
    innings,
    over,
    actualRuns,
  });
}

function resolveCreaseBatters(innBalls, lineup) {
  if (innBalls.length === 0) {
    return { striker: lineup[0], nonStriker: lineup[1] };
  }
  const prev = innBalls[innBalls.length - 1];
  const wicketsSoFar = innBalls.filter((b) => b.wicket).length;
  let striker = prev.batsman;
  let nonStriker = prev.nonStriker || lineup[1];

  if (prev.wicket) {
    striker = lineup[Math.min(wicketsSoFar + 1, lineup.length - 1)];
  } else {
    const runsCrossed =
      prev.extraType === "bye" || prev.extraType === "legbye"
        ? prev.totalRuns
        : prev.runsOffBat;
    if (runsCrossed % 2 === 1) {
      [striker, nonStriker] = [nonStriker, striker];
    }
  }

  if (prev.legal && prev.ballInOver === 6) {
    [striker, nonStriker] = [nonStriker, striker];
  }

  return { striker, nonStriker };
}

export async function bowlNextBall(matchId, wsHub, customOutcome = null) {
  const match = await Match.findOne({ matchId });
  if (!match) throw new Error("Match not found");

  const cycleBalls = await Ball.find({ matchId, cycle: match.cycle })
    .sort({ seq: 1 })
    .lean();
  const innBalls = cycleBalls.filter((b) => b.innings === match.currentInnings);
  const innStats = computeInningsStats(innBalls);
  const inn1Stats =
    match.currentInnings === 2
      ? computeInningsStats(cycleBalls.filter((b) => b.innings === 1))
      : null;

  const targetReached = inn1Stats && innStats.runs > inn1Stats.runs;
  const inningsDone =
    innStats.wickets >= 10 ||
    innStats.legalBalls >= match.maxOvers * 6 ||
    targetReached;

  if (inningsDone) {
    if (match.currentInnings === 1) {
      match.currentInnings = 2;
      await match.save();
      generateInningsSummary(1, match.teamA, innStats).then((highlights) => {
        wsHub.broadcast(matchId, {
          type: "innings_summary",
          innings: 1,
          team: match.teamA,
          highlights,
        });
      });
    } else {
      generateInningsSummary(2, match.teamB, innStats).then((highlights) => {
        wsHub.broadcast(matchId, {
          type: "innings_summary",
          innings: 2,
          team: match.teamB,
          highlights,
        });
      });
      match.cycle += 1;
      match.currentInnings = 1;
      match.status = "live";
      await match.save();
    }
    return bowlNextBall(matchId, wsHub, customOutcome);
  }

  const battingTeam = match.currentInnings === 1 ? match.teamA : match.teamB;
  const bowlingTeam = match.currentInnings === 1 ? match.teamB : match.teamA;
  const batters = TEAMS[battingTeam] || TEAMS.IND;
  const bowlers = TEAMS[bowlingTeam] || TEAMS.AUS;

  const over = Math.floor(innStats.legalBalls / 6);
  const outcome = customOutcome || pickOutcome();
  const ballInOver = outcome.legal
    ? (innStats.legalBalls % 6) + 1
    : innStats.legalBalls % 6;
  // const batsman = batters[Math.min(innStats.wickets, batters.length - 1)];
  const { striker, nonStriker } = resolveCreaseBatters(innBalls, batters);
  const bowler = bowlers[bowlers.length - 1 - (over % 5)];

  const updatedMatch = await Match.findOneAndUpdate(
    { matchId },
    { $inc: { lastSeq: 1 } },
    { new: true },
  );

  const ballDoc = await Ball.create({
    matchId,
    cycle: updatedMatch.cycle,
    seq: updatedMatch.lastSeq,
    innings: updatedMatch.currentInnings,
    over,
    ballInOver,
    legal: outcome.legal,
    batsman: striker,
    nonStriker,
    bowler,
    runsOffBat: outcome.runsOffBat,
    extras: outcome.extras,
    extraType: outcome.extraType,
    totalRuns: outcome.runsOffBat + outcome.extras,
    wicket: outcome.wicket,
    wicketType: outcome.wicketType || "",
    commentary: "",
  });

  const ball = ballDoc.toObject();
  const allBallsNow = [...cycleBalls, ball];
  const scorecard = computeMatchScorecard(updatedMatch, allBallsNow);

  wsHub.broadcast(matchId, { type: "ball", seq: ball.seq, ball, scorecard });

  if (outcome.legal && ballInOver === 6) {
    settleOverPredictions(
      matchId,
      updatedMatch.cycle,
      updatedMatch.currentInnings,
      over,
      wsHub,
    ).catch(() => {});
  }

  generateBallCommentary(ball)
    .then(async (commentary) => {
      await Ball.updateOne({ _id: ball._id }, { $set: { commentary } });
      wsHub.broadcast(matchId, {
        type: "commentary",
        seq: ball.seq,
        commentary,
      });
    })
    .catch(() => {});

  return { ball, scorecard };
}

export function startDemoSimulator(wsHub, intervalMs = 3000) {
  let busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      await bowlNextBall("demo", wsHub);
    } catch (err) {
      console.error("Simulator error:", err.message);
    } finally {
      busy = false;
    }
  }, intervalMs);
  return () => clearInterval(timer);
}
