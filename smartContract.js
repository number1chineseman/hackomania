// ─── THIS IS YOUR SMART CONTRACT SIMULATION ───────────

// Contract State — this is your "blockchain state"
let contractState = {
  oracleVerified: false,
  confidenceScore: 0,
  sourcesCount: 0,
  voteYesPercent: 0,
  communityApproved: false,
  payoutExecuted: false,
  fundBalance: 80.76, // ← your REAL ILP wallet balance (SGD)
  disasterSeverity: null,
  activeMembers: [],
  auditLog: [],
};

// ─── LOCK 1: Oracle feeds data ─────────────────────────
function oracleFeedData(confidenceScore, sourcesCount, severity) {
  contractState.confidenceScore = confidenceScore;
  contractState.sourcesCount = sourcesCount;
  contractState.disasterSeverity = severity;

  // Smart contract rule: confidence > 85% AND sources >= 3
  const verified = confidenceScore > 85 && sourcesCount >= 3;
  contractState.oracleVerified = verified;

  logAudit(
    `ORACLE: confidence=${confidenceScore}% sources=${sourcesCount} → ${
      verified ? "VERIFIED ✅" : "REJECTED ❌"
    }`
  );

  return verified;
}

// ─── LOCK 2: Community vote feeds result ───────────────
function communityVoteFeed(yesPercent) {
  if (!contractState.oracleVerified) {
    logAudit("VOTE BLOCKED: Oracle not verified yet");
    return false;
  }

  contractState.voteYesPercent = yesPercent;
  const approved = yesPercent >= 60;
  contractState.communityApproved = approved;

  logAudit(`VOTE: ${yesPercent}% YES → ${approved ? "APPROVED ✅" : "REJECTED ❌"}`);

  // ─── LOCK 3: If both pass → AUTO EXECUTE ──────────
  if (approved) {
    executePayouts();
  }

  return approved;
}

// ─── LOCK 3: Auto payout execution ────────────────────
function executePayouts() {
  // Final smart contract check — ALL 3 conditions
  const allConditionsMet =
    contractState.confidenceScore > 85 && // Oracle rule
    contractState.sourcesCount >= 3 && // Sources rule
    contractState.voteYesPercent >= 60; // Vote rule

  if (!allConditionsMet) {
    logAudit("CONTRACT: Conditions not met — payout BLOCKED 🚫");
    return null;
  }

  // ─── DISTRIBUTION LOGIC ───────────────────────────
  const HOUSEHOLD = { "1": 1.0, "2-3": 1.5, "4+": 2.0 };
  const SEVERITY = { Minor: 1.0, Moderate: 1.5, Severe: 2.0 };

  // Read members from live active member state (fed from backend)
  const members = contractState.activeMembers;
  if (!Array.isArray(members) || members.length === 0) {
    logAudit("CONTRACT: No active members available — payout BLOCKED 🚫");
    return null;
  }

  // Calculate weighted scores
  const severity = contractState.disasterSeverity || "Moderate";
  const membersWithScores = members.map((m) => ({
    ...m,
    score: HOUSEHOLD[m.household] * SEVERITY[severity],
  }));

  const totalScore = membersWithScores.reduce((s, m) => s + m.score, 0);

  // Calculate each payout
  const payouts = membersWithScores.map((m) => ({
    ...m,
    payout: ((m.score / totalScore) * contractState.fundBalance).toFixed(2),
    share: ((m.score / totalScore) * 100).toFixed(1),
  }));

  contractState.payoutExecuted = true;

  logAudit(`CONTRACT EXECUTED: $${contractState.fundBalance} distributed to ${members.length} members`);
  payouts.forEach((p) => logAudit(`PAYOUT: ${p.name} → SGD ${p.payout} (${p.share}%)`));

  return payouts;
}

// ─── AUDIT LOGGER ──────────────────────────────────────
function logAudit(message) {
  const entry = {
    timestamp: new Date().toISOString(),
    message,
    blockHash: Math.random().toString(36).substring(2, 10).toUpperCase(),
  };
  contractState.auditLog.push(entry);
  console.log(`[${entry.timestamp}] ${message}`);
  return entry;
}

// ─── READ CONTRACT STATE ───────────────────────────────
function getContractState() {
  return contractState;
}

function setActiveMembers(members) {
  contractState.activeMembers = Array.isArray(members) ? members : [];
}

function setFundBalance(balance) {
  const value = Number(balance);
  if (Number.isFinite(value) && value >= 0) {
    contractState.fundBalance = value;
  }
}

export { oracleFeedData, communityVoteFeed, getContractState, setActiveMembers, setFundBalance };
