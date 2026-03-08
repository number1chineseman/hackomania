import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

// bridge.js — connects before_disaster to your main app
export async function getOracleVerdict() {
  const runDir =
    process.env.BEFORE_DISASTER_RUN_DIR || "/Users/hkp/Downloads/before_disaster";
  const runScript = process.env.BEFORE_DISASTER_RUN_SCRIPT || "before_disaster/run_all.js";

  // Run your existing run_all.js
  const { stdout } = await execFileAsync("node", [runScript], {
    cwd: runDir,
    env: process.env,
    maxBuffer: 10 * 1024 * 1024,
  });

  const result = JSON.parse(String(stdout || "{}").trim());

  // Extract what your Oracle screen needs
  const combined = result.combined_result || {};
  const summary = result.summary || {};

  return {
    // For your Oracle screen display
    confidence_score: Number(combined.final_score || 0),
    verified: combined.oracle_status === "oracle_verified",
    severity: deriveSeverity(Number(combined.final_score || 0)),
    location: "West Java, Indonesia",
    sources_count: Number(combined.credible_source_count || 0),
    summary: summary.verdict || "No summary",
    manipulation_risk: Number(combined.credible_source_count || 0) >= 3 ? "Low" : "Medium",

    // Extra detail for audit trail
    news_confidence: Number(combined.news_confidence || 0),
    model_probability: Number(combined.model_probability || 0),
    agent_decision: summary.agent_decision || "",
    model_label: summary.model_label || "",
    agent_reason: summary.agent_reason || "",
  };
}

// Map score to severity for payout calculation
function deriveSeverity(score) {
  if (score >= 80) return "Severe";
  if (score >= 60) return "Moderate";
  return "Minor";
}
