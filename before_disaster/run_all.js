import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const CREDIBLE_SOURCES = new Set([
  "Indonesia Seismic Wire",
  "Civic Safety Bulletin",
  "Bandung Research Monitor",
  "Regional Alert News",
  "West Java Daily"
]);

async function runAgent() {
  const { stdout, stderr } = await execFileAsync("node", ["before_disaster/agent.js"], {
    env: process.env,
  });

  if (stderr && stderr.trim()) {
    console.warn("agent.js stderr:", stderr.trim());
  }

  const text = stdout.trim();

  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`Could not parse agent.js output as JSON.\nOutput was:\n${text}`);
  }
}

function parsePredictOutput(stdout) {
  const probMatch = stdout.match(/probability:\s*([0-9.]+)/);
  const predMatch = stdout.match(/prediction:\s*([01])/);
  const labelMatch = stdout.match(/label:\s*'([^']+)'/);

  if (!probMatch) {
    throw new Error(`Could not find probability in predict.js output.\nOutput was:\n${stdout}`);
  }

  return {
    probability: Number(probMatch[1]),
    prediction: predMatch ? Number(predMatch[1]) : null,
    label: labelMatch ? labelMatch[1] : null,
  };
}

async function runPredict() {
  const { stdout, stderr } = await execFileAsync(
    "node",
    ["before_disaster/predict.js", "before_disaster/model_file/west_java_logreg_model.json", "before_disaster/input_data.json"],
    { env: process.env }
  );

  if (stderr && stderr.trim()) {
    console.warn("predict.js stderr:", stderr.trim());
  }

  return parsePredictOutput(stdout);
}

function countCredibleSources(agentResult) {
  const relevantArticles = agentResult.relevant_articles || [];
  return relevantArticles.filter((article) =>
    CREDIBLE_SOURCES.has(article.source || "")
  ).length;
}

function combineRisk(newsConfidence, modelProbability, credibleSourceCount) {
  const modelScore = modelProbability * 100;
  const finalScore = 0.6 * newsConfidence + 0.4 * modelScore;

  let status = "low";
  let oracle_status = "oracle_unverified";

  if (finalScore >= 70 && credibleSourceCount >= 3) {
    status = "alert";
    oracle_status = "oracle_verified";
  } else if (finalScore >= 50) {
    status = "watch_closely";
    oracle_status = "oracle_unverified";
  }

  return {
    news_confidence: Number(newsConfidence.toFixed(2)),
    model_probability: Number(modelProbability.toFixed(4)),
    model_score: Number(modelScore.toFixed(2)),
    credible_source_count: credibleSourceCount,
    final_score: Number(finalScore.toFixed(2)),
    status,
    oracle_status,
  };
}

function buildSummary(agentResult, predictResult, combined) {
  const relevantCount = agentResult.relevant_articles?.length || 0;
  const ignoredCount = agentResult.ignored_articles?.length || 0;

  let verdict = "Low current concern.";
  if (combined.status === "watch_closely") {
    verdict = "Some concerning signals detected. Monitor closely.";
  } else if (combined.status === "alert") {
    verdict = "Multiple signals from credible sources suggest elevated near-term risk.";
  }

  return {
    verdict,
    relevant_article_count: relevantCount,
    ignored_article_count: ignoredCount,
    credible_source_count: combined.credible_source_count,
    oracle_status: combined.oracle_status,
    agent_decision: agentResult.decision,
    model_label: predictResult.label,
    agent_reason: agentResult.reason,
  };
}

async function main() {
  const agentResult = await runAgent();
  const predictResult = await runPredict();

  const credibleSourceCount = countCredibleSources(agentResult);

  const combined = combineRisk(
    agentResult.confidence_score,
    predictResult.probability,
    credibleSourceCount
  );

  const finalOutput = {
    agent_result: agentResult,
    predict_result: predictResult,
    combined_result: combined,
    summary: buildSummary(agentResult, predictResult, combined),
  };

  console.log(JSON.stringify(finalOutput, null, 2));
}

main().catch((err) => {
  console.error("run_all.js failed:");
  console.error(err.message);
  process.exit(1);
});