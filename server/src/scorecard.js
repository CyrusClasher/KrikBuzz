export const BUCKETS = ["0-5", "6-10", "11+"];

export function bucketForRuns(runs) {
  if (runs <= 5) return "0-5";
  if (runs <= 10) return "6-10";
  return "11+";
}

export function scorePrediction(predictedBucket, actualRuns) {
  const actualIdx = BUCKETS.indexOf(bucketForRuns(actualRuns));
  const predIdx = BUCKETS.indexOf(predictedBucket);
  if (actualIdx === -1 || predIdx === -1) return 0;
  if (actualIdx === predIdx) return 10;
  if (Math.abs(actualIdx - predIdx) === 1) return 3;
  return 0;
}

function formatBallBadge(b) {
  if (b.wicket) return "W";
  if (b.extraType === "wide")
    return b.totalRuns > 1 ? `${b.totalRuns}Wd` : "Wd";
  if (b.extraType === "noball")
    return b.totalRuns > 1 ? `${b.totalRuns}Nb` : "Nb";
  if (b.extraType === "bye") return `${b.totalRuns}B`;
  if (b.extraType === "legbye") return `${b.totalRuns}Lb`;
  return String(b.runsOffBat);
}

export function computeInningsStats(balls) {
  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;
  let extras = 0;
  let partnershipRuns = 0;
  let partnershipBalls = 0;
  let lastWicket = null;
  const batters = new Map();
  const bowlers = new Map();
  const overRuns = new Map();

  for (const b of balls) {
    runs += b.totalRuns;
    extras += b.extras;
    // if (b.wicket) wickets += 1;
    if (b.legal) legalBalls += 1;

    overRuns.set(b.over, (overRuns.get(b.over) || 0) + b.totalRuns);

    if (!batters.has(b.batsman)) {
      batters.set(b.batsman, {
        name: b.batsman,
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        out: false,
      });
    }
    if (b.nonStriker && !batters.has(b.nonStriker)) {
      batters.set(b.nonStriker, {
        name: b.nonStriker,
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        out: false,
      });
    }

    const bat = batters.get(b.batsman);
    bat.runs += b.runsOffBat;
    if (b.extraType !== "wide") bat.balls += 1;
    if (b.runsOffBat === 4) bat.fours += 1;
    if (b.runsOffBat === 6) bat.sixes += 1;
    if (b.wicket) bat.out = true;

    if (!bowlers.has(b.bowler)) {
      bowlers.set(b.bowler, {
        name: b.bowler,
        legalBalls: 0,
        runs: 0,
        wickets: 0,
      });
    }
    const bowl = bowlers.get(b.bowler);
    if (b.legal) bowl.legalBalls += 1;
    if (b.extraType !== "bye" && b.extraType !== "legbye")
      bowl.runs += b.totalRuns;
    if (b.wicket) bowl.wickets += 1;

    if (b.wicket) {
      wickets += 1;
      bat.out = true;
      lastWicket = {
        batsman: b.batsman,
        runs: bat.runs,
        balls: bat.balls,
        wicketType: b.wicketType || "out",
        bowler: b.bowler,
        scoreAtFall: `${runs}/${wickets}`,
        over: `${b.over}.${b.ballInOver}`,
      };
      partnershipRuns = 0;
      partnershipBalls = 0;
    } else {
      partnershipRuns += b.totalRuns;
      if (b.legal) partnershipBalls += 1;
    }
  }

  const overs = `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
  const runRate =
    legalBalls > 0 ? Number(((runs * 6) / legalBalls).toFixed(2)) : 0;

  const formattedBatters = Array.from(batters.values()).map((bt) => ({
    ...bt,
    sr: bt.balls > 0 ? Number(((bt.runs * 100) / bt.balls).toFixed(1)) : 0,
  }));

  const formattedBowlers = Array.from(bowlers.values()).map((bw) => ({
    ...bw,
    overs: `${Math.floor(bw.legalBalls / 6)}.${bw.legalBalls % 6}`,
    rw: `${bw.runs}-${bw.wickets}`,
    economy:
      bw.legalBalls > 0
        ? Number(((bw.runs * 6) / bw.legalBalls).toFixed(2))
        : 0,
  }));

  const lastBall = balls[balls.length - 1] || null;
  let currentBatters = [];
  if (lastBall) {
    const strikerObj = formattedBatters.find(
      (bt) => bt.name === lastBall.batsman && !bt.out,
    );
    const nonStrikerObj = formattedBatters.find(
      (bt) => bt.name === lastBall.nonStriker && !bt.out,
    );
    if (strikerObj) currentBatters.push({ ...strikerObj, onStrike: true });
    if (nonStrikerObj)
      currentBatters.push({ ...nonStrikerObj, onStrike: false });
  }

  const currentBowler = lastBall
    ? formattedBowlers.find((bw) => bw.name === lastBall.bowler) || null
    : null;

  const currentOverBalls = lastBall
    ? balls
        .filter((b) => b.over === lastBall.over)
        .map((b) => ({
          seq: b.seq,
          label: formatBallBadge(b),
          wicket: b.wicket,
          runsOffBat: b.runsOffBat,
          extraType: b.extraType,
        }))
    : [];

  return {
    runs,
    wickets,
    legalBalls,
    overs,
    runRate,
    extras,
    partnership: { runs: partnershipRuns, balls: partnershipBalls },
    lastWicket,
    currentBatters,
    currentBowler,
    currentOverBalls,
    batters: formattedBatters.sort((a, b) => b.runs - a.runs),
    // batters: Array.from(batters.values()).sort((a, b) => b.runs - a.runs),
    // bowlers: Array.from(bowlers.values())
    //   .map((bw) => ({
    //     ...bw,
    //     overs: `${Math.floor(bw.legalBalls / 6)}.${bw.legalBalls % 6}`,
    //     economy:
    //       bw.legalBalls > 0
    //         ? Number(((bw.runs * 6) / bw.legalBalls).toFixed(2))
    //         : 0,
    //   }))
    //   .sort((a, b) => b.wickets - a.wickets || a.runs - b.runs),
    bowlers: formattedBowlers.sort(
      (a, b) => b.wickets - a.wickets || a.runs - b.runs,
    ),
    overRuns: Object.fromEntries(overRuns),
  };
}

export function computeMatchScorecard(match, balls) {
  const inn1Balls = balls.filter((b) => b.innings === 1);
  const inn2Balls = balls.filter((b) => b.innings === 2);
  const inn1 = computeInningsStats(inn1Balls);
  const inn2 = computeInningsStats(inn2Balls);
  const active = match.currentInnings === 1 ? inn1 : inn2;
  const currentOver = Math.floor(active.legalBalls / 6);
  const nextPredictableOver =
    active.legalBalls % 6 === 0 &&
    !balls.some(
      (b) => b.innings === match.currentInnings && b.over === currentOver,
    )
      ? currentOver
      : currentOver + 1;
  const target = match.currentInnings === 2 ? inn1.runs + 1 : null;
  const totalBallsInInnings = match.maxOvers * 6;
  const ballsRemaining = Math.max(0, totalBallsInInnings - active.legalBalls);
  const runsNeeded = target !== null ? Math.max(0, target - inn2.runs) : null;
  const rrr =
    target !== null && ballsRemaining > 0
      ? Number(((runsNeeded * 6) / ballsRemaining).toFixed(2))
      : null;

  return {
    matchId: match.matchId,
    title: match.title,
    teamA: match.teamA,
    teamB: match.teamB,
    status: match.status,
    cycle: match.cycle,
    maxOvers: match.maxOvers,
    currentInnings: match.currentInnings,
    crr: active.runRate,
    target,
    runsNeeded,
    ballsRemaining,
    rrr,
    // target: match.currentInnings === 2 ? inn1.runs + 1 : null,
    nextPredictableOver:
      nextPredictableOver < match.maxOvers ? nextPredictableOver : null,
    innings1: { team: match.teamA, ...inn1 },
    innings2: { team: match.teamB, ...inn2 },
  };
}
