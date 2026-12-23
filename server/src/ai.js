import { GoogleGenAI } from "@google/genai";

const apiKey = process.env.GEMINI_API_KEY?.trim();
const ai = apiKey ? new GoogleGenAI({ apiKey }) : null;
const MODEL = "gemini-3.5-flash-lite";
const BLOCKED_REGEX =
  /\b(idiot|moron|stupid|hate|kill|slur|abuse|trash|shut up|fuck|shit|bitch|bastard|asshole)\b/i;

function fallbackCommentary(ball) {
  if (ball.wicket)
    return `${ball.over}.${ball.ballInOver} OUT! ${ball.bowler} removes ${ball.batsman} (${ball.wicketType || "wicket"}).`;
  if (ball.runsOffBat === 6)
    return `${ball.over}.${ball.ballInOver} SIX! ${ball.batsman} launches ${ball.bowler} into the stands.`;
  if (ball.runsOffBat === 4)
    return `${ball.over}.${ball.ballInOver} FOUR! ${ball.batsman} pierces the gap off ${ball.bowler}.`;
  if (ball.extraType !== "none")
    return `${ball.over}.${ball.ballInOver} ${ball.extraType.toUpperCase()} by ${ball.bowler}, ${ball.totalRuns} run(s) added.`;
  return `${ball.over}.${ball.ballInOver} ${ball.bowler} to ${ball.batsman}, ${ball.totalRuns} run(s).`;
}

export async function generateBallCommentary(ball) {
  if (!ai) return fallbackCommentary(ball);
  try {
    const prompt = `Write exactly ONE energetic cricket commentary line (max 18 words) using ONLY this ball JSON. Never invent scores, partnerships, or facts not in the JSON.\n${JSON.stringify(
      {
        over: ball.over,
        ballInOver: ball.ballInOver,
        batsman: ball.batsman,
        bowler: ball.bowler,
        runsOffBat: ball.runsOffBat,
        extras: ball.extras,
        extraType: ball.extraType,
        totalRuns: ball.totalRuns,
        wicket: ball.wicket,
        wicketType: ball.wicketType,
      },
    )}`;
    const res = await ai.models.generateContent({
      model: MODEL,
      contents: prompt,
    });
    const text = res.text?.trim().replace(/\n+/g, " ");
    return text || fallbackCommentary(ball);
  } catch {
    return fallbackCommentary(ball);
  }
}

export async function moderateChatMessage(text) {
  if (BLOCKED_REGEX.test(text))
    return { allowed: false, reason: "Abusive language detected" };
  if (!ai) return { allowed: true };
  try {
    const prompt = `Classify this live sports fan chat message. Reply ONLY with JSON {"allowed": true} or {"allowed": false, "reason": "short reason"}. Block hate speech, harassment, slurs, threats, or explicit abuse. Allow normal sports banter.\nMessage: ${JSON.stringify(text)}`;
    const res = await ai.models.generateContent({
      model: MODEL,
      contents: prompt,
    });
    const match = res.text?.match(/\{[\s\S]*\}/);
    if (match) {
      const parsed = JSON.parse(match[0]);
      if (typeof parsed.allowed === "boolean") return parsed;
    }
    return { allowed: true };
  } catch {
    return { allowed: true };
  }
}

export async function answerMatchQuestion(question, matchData) {
  if (!ai) {
    const active =
      matchData.currentInnings === 1 ? matchData.innings1 : matchData.innings2;
    const top = active.batters[0];
    if (/top scorer|most runs/i.test(question) && top) {
      return `${top.name} is the top scorer in innings ${matchData.currentInnings} with ${top.runs} runs off ${top.balls} balls.`;
    }
    if (/score|runs|wickets/i.test(question)) {
      return `${active.team} are ${active.runs}/${active.wickets} in ${active.overs} overs (RR ${active.runRate}).`;
    }
    return "I can only answer using the stored match scorecard data, and I don't have enough data to answer that.";
  }
  try {
    const prompt = `You are Krikbuzz Match Assistant. Answer the user's question strictly using ONLY the JSON match data below.
Rules:
1. Never invent, estimate, or extrapolate any number, player, or event not explicitly present in the JSON.
2. If the JSON does not contain the information needed to answer, respond concisely that the current match data cannot answer that question.
3. Keep the answer concise (1-3 sentences).

MATCH DATA:
${JSON.stringify(matchData)}

QUESTION: ${question}`;
    const res = await ai.models.generateContent({
      model: MODEL,
      contents: prompt,
    });
    return (
      res.text?.trim() ||
      "The current match data does not contain enough information to answer that."
    );
  } catch {
    return "Unable to query match assistant right now.";
  }
}

export async function generateInningsSummary(
  inningsNumber,
  teamName,
  inningsStats,
) {
  if (!ai) {
    const topBat = inningsStats.batters[0];
    const topBowl = inningsStats.bowlers[0];
    return [
      `${teamName} finished on ${inningsStats.runs}/${inningsStats.wickets} in ${inningsStats.overs} overs (RR ${inningsStats.runRate}).`,
      topBat
        ? `Top batter: ${topBat.name} with ${topBat.runs} (${topBat.balls}).`
        : "No batting highlights recorded.",
      topBowl
        ? `Top bowler: ${topBowl.name} with ${topBowl.wickets}/${topBowl.runs}.`
        : "No bowling highlights recorded.",
    ];
  }
  try {
    const prompt = `Produce exactly 3 short bullet highlights (JSON string array of 3 strings) for Innings ${inningsNumber} (${teamName}) using ONLY this data. Never invent stats.\n${JSON.stringify(inningsStats)}`;
    const res = await ai.models.generateContent({
      model: MODEL,
      contents: prompt,
    });
    const match = res.text?.match(/\[[\s\S]*\]/);
    if (match) {
      const arr = JSON.parse(match[0]);
      if (Array.isArray(arr) && arr.length > 0) return arr.slice(0, 3);
    }
  } catch {}
  return [
    `${teamName} posted ${inningsStats.runs}/${inningsStats.wickets} in ${inningsStats.overs} overs.`,
  ];
}
