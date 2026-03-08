import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import fs from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { getOracleVerdict } from "./bridge.js";
import {
  PayoutFlowError,
  startPayout,
  completeOutgoingPayment,
  validateRecipientWallet,
  isLikelyWalletAddress,
  normalizeWalletAddress,
} from "./payout.server.js";

const execFileAsync = promisify(execFile);
const projectRootPath = fileURLToPath(new URL("../", import.meta.url));
const defaultBeforeDisasterRoot = join(projectRootPath, "before_disaster");
const defaultSharedEnvFile = join(projectRootPath, ".env");

const env = {
  port: Number(process.env.PORT || 4175),
  allowedOrigins: (process.env.ALLOWED_ORIGIN || "http://localhost:4174,http://localhost:4173")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean),
  openPaymentsEnabled: process.env.OPEN_PAYMENTS_ENABLED === "true",
  communityFundWalletAddress:
    process.env.COMMUNITY_FUND_WALLET_ADDRESS || "$ilp.interledger-test.dev/hack",
  mockDefaultWalletBalanceUsd: Number(process.env.MOCK_DEFAULT_WALLET_BALANCE_USD || 50),
  topupBaseUrl: process.env.TOPUP_BASE_URL || "https://ilp.interledger-test.dev/hack",
  mysqlEnabled: process.env.MYSQL_ENABLED === "true",
  mysqlHost: process.env.MYSQL_HOST || "127.0.0.1",
  mysqlPort: Number(process.env.MYSQL_PORT || 3306),
  mysqlUser: process.env.MYSQL_USER || "",
  mysqlPassword: process.env.MYSQL_PASSWORD || "",
  mysqlDatabase: process.env.MYSQL_DATABASE || "community_fund",
  beforeDisasterRoot:
    process.env.BEFORE_DISASTER_ROOT || defaultBeforeDisasterRoot,
  sharedEnvFile: process.env.SHARED_ENV_FILE || defaultSharedEnvFile,
  balanceBackendBaseUrl: process.env.BALANCE_BACKEND_BASE_URL || "http://localhost:3001",
  balanceMirrorTimeoutMs: Number(process.env.BALANCE_MIRROR_TIMEOUT_MS || 1200),
};

const contributions = new Map();
const walletBalances = new Map();
const usersDbFileUrl = new URL("./data/users.json", import.meta.url);
const transactionsDbFileUrl = new URL("./data/transactions.json", import.meta.url);
const prepDbFileUrl = new URL("./data/before-disaster.json", import.meta.url);
const mysqlState = { pool: null, failed: false };
const pendingPayouts = new Map();
let cachedMirroredBalance = null;
let cachedMirroredBalanceAt = 0;

const server = createServer(async (req, res) => {
  setCorsHeaders(req, res);

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method === "GET" && req.url === "/health") {
    return sendJson(res, 200, { ok: true, service: "community-fund-api" });
  }

  if (req.method === "GET" && req.url === "/api/fund/balance") {
    try {
      const wallet = env.communityFundWalletAddress;
      const balanceUsd = await readWalletBalance(wallet);
      return sendJson(res, 200, {
        ok: true,
        wallet,
        balanceUsd,
        currency: "USD",
        mode: env.openPaymentsEnabled ? "live" : "mock",
      });
    } catch (error) {
      return sendJson(res, 500, {
        ok: false,
        error: "Failed to fetch fund balance",
        detail: error instanceof Error ? error.message : "unknown error",
      });
    }
  }

  if (req.method === "POST" && req.url === "/api/oracle/scan") {
    try {
      const body = await readJson(req);
      const keyword = String(body?.keyword || "West Java earthquake").trim();
      const result = await runBeforeDisasterOracle(keyword);
      return sendJson(res, 200, { ok: true, data: result });
    } catch (error) {
      return sendJson(res, 500, {
        ok: false,
        error: "Oracle scan failed",
        detail: error instanceof Error ? error.message : "unknown error",
      });
    }
  }

  if (req.method === "GET" && req.url === "/api/before-disaster/dashboard") {
    try {
      const db = await readPrepDb();
      return sendJson(res, 200, { ok: true, data: db });
    } catch (error) {
      return sendJson(res, 500, {
        ok: false,
        error: "Failed to load before-disaster dashboard",
        detail: error instanceof Error ? error.message : "unknown error",
      });
    }
  }

  if (req.method === "GET" && req.url?.startsWith("/api/before-disaster/public")) {
    try {
      const url = new URL(req.url, `http://${req.headers.host || `localhost:${env.port}`}`);
      const memberName = String(url.searchParams.get("memberName") || "").trim();
      const db = await readPrepDb();
      return sendJson(res, 200, { ok: true, data: getPublicCommunityData(db, memberName) });
    } catch (error) {
      return sendJson(res, 500, {
        ok: false,
        error: "Failed to load public community dashboard",
        detail: error instanceof Error ? error.message : "unknown error",
      });
    }
  }

  if (req.method === "POST" && req.url === "/api/before-disaster/refresh") {
    try {
      const body = await readJson(req);
      const db = await readPrepDb();
      const keyword = String(body?.keyword || "earthquake west java").trim();
      const communityName = String(body?.communityName || "").trim();
      const disasterTypeInput = String(body?.disasterType || "").trim();
      const locationInput = String(body?.location || "").trim();
      const updated = await refreshBeforeDisasterState(db, {
        keyword,
        communityName,
        disasterTypeInput,
        locationInput,
      });
      await writePrepDb(updated);
      return sendJson(res, 200, { ok: true, data: updated });
    } catch (error) {
      return sendJson(res, 500, {
        ok: false,
        error: "Failed to refresh before-disaster signals",
        detail: error instanceof Error ? error.message : "unknown error",
      });
    }
  }

  if (req.method === "POST" && req.url === "/api/before-disaster/join") {
    try {
      const body = await readJson(req);
      const name = String(body?.name || "").trim();
      if (!name) return sendJson(res, 400, { ok: false, error: "name is required" });

      const db = await readPrepDb();
      const existing = db.members.find((m) => m.name.toLowerCase() === name.toLowerCase());
      if (existing) {
        return sendJson(res, 200, { ok: true, duplicate: true, data: db });
      }

      db.members.push({
        id: randomUUID(),
        name,
        joinedAt: new Date().toISOString(),
        totalContributed: 0,
        monthsPaid: 0,
        isActive: false,
      });
      db.timeline.unshift({
        id: randomUUID(),
        time: new Date().toISOString(),
        event: "member_joined",
        detail: `${name} joined the response community.`,
      });
      db.audit.unshift({
        id: randomUUID(),
        time: new Date().toISOString(),
        actor: "member",
        action: "join",
        detail: `${name} joined community.`,
      });
      await writePrepDb(db);
      return sendJson(res, 201, { ok: true, data: db });
    } catch (error) {
      return sendJson(res, 500, {
        ok: false,
        error: "Failed to join community",
        detail: error instanceof Error ? error.message : "unknown error",
      });
    }
  }

  if (req.method === "POST" && req.url === "/api/before-disaster/contribute") {
    try {
      const body = await readJson(req);
      const memberId = String(body?.memberId || "").trim();
      const amount = Number(body?.amount || 0);
      if (!memberId || !(amount > 0)) {
        return sendJson(res, 400, { ok: false, error: "memberId and amount are required" });
      }

      const db = await readPrepDb();
      const member = db.members.find((m) => m.id === memberId);
      if (!member) return sendJson(res, 404, { ok: false, error: "Member not found" });

      member.totalContributed = round2(Number(member.totalContributed || 0) + amount);
      member.monthsPaid = Number(member.monthsPaid || 0) + 1;
      member.lastContributedAt = new Date().toISOString();
      member.isActive = amount >= Number(db.governance.minimumContribution || 10);

      db.fund.totalContributed = round2(Number(db.fund.totalContributed || 0) + amount);
      db.fund.available = round2(Number(db.fund.available || 0) + amount);
      db.contributions.unshift({
        id: randomUUID(),
        memberId,
        memberName: member.name,
        amount: round2(amount),
        createdAt: new Date().toISOString(),
      });
      db.timeline.unshift({
        id: randomUUID(),
        time: new Date().toISOString(),
        event: "contribution",
        detail: `${member.name} contributed SGD ${round2(amount).toFixed(2)}.`,
      });
      db.audit.unshift({
        id: randomUUID(),
        time: new Date().toISOString(),
        actor: member.name,
        action: "contribute",
        detail: `Contributed SGD ${round2(amount).toFixed(2)}.`,
      });
      await writePrepDb(db);
      return sendJson(res, 201, { ok: true, data: db });
    } catch (error) {
      return sendJson(res, 500, {
        ok: false,
        error: "Failed to record contribution",
        detail: error instanceof Error ? error.message : "unknown error",
      });
    }
  }

  if (req.method === "POST" && req.url === "/api/before-disaster/claims") {
    try {
      const body = await readJson(req);
      const memberName = String(body?.memberName || "").trim();
      const reason = String(body?.reason || "").trim();
      const amount = Number(body?.amount || 0);
      const privateDetails = String(body?.privateDetails || "").trim();
      if (!memberName || !reason || !(amount > 0)) {
        return sendJson(res, 400, { ok: false, error: "memberName, reason, amount are required" });
      }

      const db = await readPrepDb();
      const claim = {
        id: randomUUID(),
        memberName,
        reason,
        amount: round2(amount),
        privateDetails,
        status: "pending",
        reviewer: null,
        createdAt: new Date().toISOString(),
      };
      db.claims.unshift(claim);
      db.timeline.unshift({
        id: randomUUID(),
        time: new Date().toISOString(),
        event: "claim_submitted",
        detail: `Private aid claim submitted by ${memberName}.`,
      });
      db.audit.unshift({
        id: randomUUID(),
        time: new Date().toISOString(),
        actor: memberName,
        action: "claim_submit",
        detail: "Submitted private aid claim.",
      });
      await writePrepDb(db);
      return sendJson(res, 201, { ok: true, claimId: claim.id, data: db });
    } catch (error) {
      return sendJson(res, 500, {
        ok: false,
        error: "Failed to submit claim",
        detail: error instanceof Error ? error.message : "unknown error",
      });
    }
  }

  if (req.method === "POST" && req.url === "/api/before-disaster/claims/review") {
    try {
      const body = await readJson(req);
      const claimId = String(body?.claimId || "").trim();
      const action = String(body?.action || "").trim().toLowerCase();
      const reviewer = String(body?.reviewer || "admin").trim();
      const publicSummary = String(body?.publicSummary || "").trim();
      if (!claimId || !["approve", "reject"].includes(action)) {
        return sendJson(res, 400, { ok: false, error: "claimId and action(approve|reject) are required" });
      }

      const db = await readPrepDb();
      const claim = db.claims.find((c) => c.id === claimId);
      if (!claim) return sendJson(res, 404, { ok: false, error: "Claim not found" });
      claim.status = action === "approve" ? "approved" : "rejected";
      claim.reviewer = reviewer;
      claim.reviewedAt = new Date().toISOString();
      claim.publicSummary = publicSummary || claim.reason;

      db.audit.unshift({
        id: randomUUID(),
        time: new Date().toISOString(),
        actor: reviewer,
        action: `claim_${claim.status}`,
        detail: `Claim ${claim.id} ${claim.status}.`,
      });
      db.timeline.unshift({
        id: randomUUID(),
        time: new Date().toISOString(),
        event: `claim_${claim.status}`,
        detail: `${reviewer} ${claim.status} a claim for ${claim.memberName}.`,
      });
      await writePrepDb(db);
      return sendJson(res, 200, { ok: true, data: db });
    } catch (error) {
      return sendJson(res, 500, {
        ok: false,
        error: "Failed to review claim",
        detail: error instanceof Error ? error.message : "unknown error",
      });
    }
  }

  if (req.method === "POST" && req.url === "/api/before-disaster/disburse") {
    try {
      const body = await readJson(req);
      const claimId = String(body?.claimId || "").trim();
      const approvedBy = String(body?.approvedBy || "admin").trim();
      if (!claimId) return sendJson(res, 400, { ok: false, error: "claimId is required" });

      const db = await readPrepDb();
      const claim = db.claims.find((c) => c.id === claimId);
      if (!claim) return sendJson(res, 404, { ok: false, error: "Claim not found" });
      if (claim.status !== "approved") {
        return sendJson(res, 400, { ok: false, error: "Claim must be approved before disbursement" });
      }
      if (claim.disbursedAt) {
        return sendJson(res, 200, { ok: true, duplicate: true, data: db });
      }
      if (Number(db.fund.available || 0) < Number(claim.amount || 0)) {
        return sendJson(res, 400, { ok: false, error: "Insufficient pooled funds for disbursement" });
      }

      db.fund.available = round2(Number(db.fund.available || 0) - Number(claim.amount || 0));
      claim.disbursedAt = new Date().toISOString();
      claim.disbursedBy = approvedBy;
      db.disbursements.unshift({
        id: randomUUID(),
        claimId: claim.id,
        recipient: claim.memberName,
        amount: round2(Number(claim.amount || 0)),
        reason: claim.publicSummary || claim.reason,
        approvedBy,
        approvalStatus: "approved",
        createdAt: claim.disbursedAt,
      });
      db.audit.unshift({
        id: randomUUID(),
        time: new Date().toISOString(),
        actor: approvedBy,
        action: "disburse",
        detail: `Disbursed SGD ${Number(claim.amount || 0).toFixed(2)} to ${claim.memberName}.`,
      });
      db.timeline.unshift({
        id: randomUUID(),
        time: new Date().toISOString(),
        event: "aid_disbursed",
        detail: `Aid disbursed to ${claim.memberName}.`,
      });
      await writePrepDb(db);
      return sendJson(res, 201, { ok: true, data: db });
    } catch (error) {
      return sendJson(res, 500, {
        ok: false,
        error: "Failed to disburse aid",
        detail: error instanceof Error ? error.message : "unknown error",
      });
    }
  }

  if (req.method === "POST" && req.url === "/api/before-disaster/governance") {
    try {
      const body = await readJson(req);
      const mode = String(body?.mode || "").trim();
      const minimumContribution = Number(body?.minimumContribution);
      if (!mode || !["equal", "weighted", "hybrid"].includes(mode)) {
        return sendJson(res, 400, { ok: false, error: "mode must be equal, weighted, or hybrid" });
      }
      if (!Number.isFinite(minimumContribution) || minimumContribution <= 0) {
        return sendJson(res, 400, { ok: false, error: "minimumContribution must be > 0" });
      }

      const db = await readPrepDb();
      db.governance.mode = mode;
      db.governance.minimumContribution = round2(minimumContribution);
      db.governance.updatedAt = new Date().toISOString();
      db.audit.unshift({
        id: randomUUID(),
        time: new Date().toISOString(),
        actor: "admin",
        action: "governance_update",
        detail: `Governance set to ${mode}, minimum SGD ${db.governance.minimumContribution.toFixed(2)}.`,
      });
      await writePrepDb(db);
      return sendJson(res, 200, { ok: true, data: db });
    } catch (error) {
      return sendJson(res, 500, {
        ok: false,
        error: "Failed to update governance",
        detail: error instanceof Error ? error.message : "unknown error",
      });
    }
  }

  if (req.method === "POST" && req.url === "/api/execute-payout") {
    try {
      const body = await readJson(req);
      const members = Array.isArray(body?.members) ? body.members : null;
      if (!members || members.length === 0) {
        return sendJson(res, 400, { ok: false, error: "members array is required" });
      }

      const sanitizedMembers = members.map((member) => ({
        name: String(member?.name || "").trim(),
        wallet: String(member?.wallet || member?.ilpAddress || member?.interledgerAddress || "").trim(),
        payout: Number(member?.payout || 0),
      }));

      const invalid = sanitizedMembers.find(
        (m) => !m.name || !m.wallet || !(m.payout > 0)
      );
      if (invalid) {
        return sendJson(res, 400, {
          ok: false,
          error: "Each member must include name, wallet (or ilpAddress), and payout > 0",
        });
      }

      console.log(`Payout triggered for ${sanitizedMembers.length} members`);
      const results = [];
      for (const member of sanitizedMembers) {
        const amountCents = Math.round(member.payout * 100);
        const wallet = normalizeWalletAddress(member.wallet);
        if (!isLikelyWalletAddress(wallet)) {
          results.push({
            member: member.name,
            amount: member.payout,
            status: "failed",
            error: `Invalid wallet address: ${member.wallet}`,
            manualSendUrl: buildManualSendUrl(member.wallet, member.payout),
          });
          continue;
        }

        try {
          const payout = await startPayout(wallet, amountCents, "SGD", "");
          results.push({
            member: member.name,
            amount: member.payout,
            status: payout.status,
            mode: payout.mode,
            paymentId: payout.paymentId || "",
            manualSendUrl: buildManualSendUrl(wallet, member.payout),
          });
        } catch (error) {
          const httpStatus = error instanceof PayoutFlowError ? error.httpStatus : 500;
          const detail = error instanceof PayoutFlowError
            ? `${error.message}${error.detail ? ` | ${error.detail}` : ""}`
            : (error instanceof Error ? error.message : "unknown error");

          results.push({
            member: member.name,
            amount: member.payout,
            status: "failed",
            httpStatus,
            error: detail,
            manualSendUrl: buildManualSendUrl(wallet, member.payout),
          });
        }
      }

      return sendJson(res, 200, {
        ok: true,
        success: true,
        results,
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      return sendJson(res, 500, {
        ok: false,
        success: false,
        error: "Failed to execute payout",
        detail: error instanceof Error ? error.message : "unknown error",
      });
    }
  }

  if (req.method === "POST" && req.url === "/api/payout/start") {
    try {
      const body = await readJson(req);
      const memberWallet = String(body?.memberWallet || "").trim();
      const amountSGD = Number(body?.amountSGD || 0);
      if (!memberWallet || !(amountSGD > 0)) {
        return sendJson(res, 400, { ok: false, error: "memberWallet and amountSGD are required" });
      }
      const normalizedWallet = normalizeWalletAddress(memberWallet);
      if (!isLikelyWalletAddress(normalizedWallet)) {
        return sendJson(res, 400, {
          ok: false,
          error: `Invalid wallet address: ${memberWallet}`,
          manualSendUrl: buildManualSendUrl(memberWallet, amountSGD),
        });
      }

      const amountCents = Math.round(amountSGD * 100);
      const payoutId = randomUUID();
      const host = String(req.headers.host || `localhost:${env.port}`);
      const callbackUrl = `http://${host}/api/payout/callback?payoutId=${encodeURIComponent(payoutId)}`;
      const payout = await startPayout(normalizedWallet, amountCents, "SGD", callbackUrl);

      if (payout.status === "sent") {
        return sendJson(res, 200, {
          ok: true,
          status: "sent",
          mode: "automatic",
          paymentId: payout.paymentId || "",
          amountSGD,
          memberWallet: normalizedWallet,
        });
      }

      pendingPayouts.set(payoutId, {
        continueUri: payout.continueUri,
        continueToken: payout.continueToken,
        incomingPaymentUrl: payout.incomingPaymentUrl,
        amountCents,
      });

      return sendJson(res, 200, {
        ok: true,
        status: "approval_required",
        mode: "interactive",
        payoutId,
        redirectUrl: payout.redirectUrl,
      });
    } catch (error) {
      const httpStatus = error instanceof PayoutFlowError ? error.httpStatus : 500;
      const detail = error instanceof PayoutFlowError
        ? `${error.message}${error.detail ? ` | ${error.detail}` : ""}`
        : (error instanceof Error ? error.message : "unknown error");
      return sendJson(res, httpStatus, {
        ok: false,
        error: "Failed to start payout approval",
        detail,
        manualFlowHint: "Use the wallet send page URL returned by admin UI when API payout fails.",
      });
    }
  }

  if (req.method === "POST" && req.url === "/api/payout/validate") {
    try {
      const body = await readJson(req);
      const wallets = Array.isArray(body?.wallets) ? body.wallets : [];
      if (wallets.length === 0) {
        return sendJson(res, 400, { ok: false, error: "wallets array is required" });
      }

      const results = [];
      for (const row of wallets) {
        const name = String(row?.name || "").trim();
        const wallet = String(row?.wallet || row?.ilpAddress || "").trim();
        const amount = Number(row?.amount || row?.payout || 0);

        const validation = await validateRecipientWallet(wallet);
        results.push({
          name,
          wallet,
          amount,
          valid: validation.ok === true,
          error: validation.ok ? "" : validation.error || "Wallet validation failed",
        });
      }

      const validCount = results.filter((r) => r.valid).length;
      return sendJson(res, 200, {
        ok: true,
        count: results.length,
        validCount,
        invalidCount: results.length - validCount,
        results,
      });
    } catch (error) {
      return sendJson(res, 500, {
        ok: false,
        error: "Failed to validate payout wallets",
        detail: error instanceof Error ? error.message : "unknown error",
      });
    }
  }

  if (req.method === "GET" && req.url?.startsWith("/api/payout/callback")) {
    try {
      const url = new URL(req.url, `http://${req.headers.host || `localhost:${env.port}`}`);
      const payoutId = String(url.searchParams.get("payoutId") || "").trim();
      const interactRef = String(url.searchParams.get("interact_ref") || "").trim();
      if (!payoutId || !interactRef) {
        return sendHtml(res, 400, "<h3>Missing payoutId or interact_ref</h3>");
      }

      const pending = pendingPayouts.get(payoutId);
      if (!pending) {
        return sendHtml(res, 404, "<h3>Payout session not found or expired</h3>");
      }

      const payment = await completeOutgoingPayment(
        pending.continueUri,
        pending.continueToken,
        pending.incomingPaymentUrl,
        pending.amountCents,
        "SGD",
        interactRef
      );
      pendingPayouts.delete(payoutId);

      return sendHtml(
        res,
        200,
        `<html><body><h3>Payout ${payment.state || "completed"}</h3><p>You can close this tab.</p></body></html>`
      );
    } catch (error) {
      return sendHtml(
        res,
        500,
        `<html><body><h3>Payout callback failed</h3><p>${error instanceof Error ? error.message : "unknown error"}</p></body></html>`
      );
    }
  }

  if (req.method === "GET" && req.url === "/admin/users") {
    return sendHtml(res, 200, buildUsersAdminPageHtml());
  }

  if (req.method === "GET" && req.url === "/admin/members") {
    return sendHtml(res, 200, buildMembersAdminPageHtml());
  }

  if (req.method === "POST" && req.url === "/api/users") {
    try {
      const body = await readJson(req);
      const validation = validateUserProfile(body);
      if (!validation.ok) {
        return sendJson(res, 400, { ok: false, error: validation.error });
      }

      const record = {
        id: randomUUID(),
        createdAt: new Date().toISOString(),
        name: body.name.trim(),
        email: body.email.trim(),
        interledgerAddress: body.ilp.trim(),
        household: {
          size: Number(body.householdSize),
          dependents: Number(body.dependents),
          address: body.address.trim(),
          postalCode: body.postalCode.trim(),
          city: body.city.trim(),
          state: body.state.trim(),
          country: body.country.trim(),
        },
      };

      await saveUserRecord(record);
      await createAutoSuccessTransactionForUser(record);

      return sendJson(res, 201, { ok: true, userId: record.id, createdAt: record.createdAt });
    } catch (error) {
      return sendJson(res, 500, {
        ok: false,
        error: "Failed to save user profile",
        detail: error instanceof Error ? error.message : "unknown error",
      });
    }
  }

  if (req.method === "GET" && req.url === "/api/users") {
    try {
      const users = await listUserRecords();
      const usersWithStats = await enrichUsersWithTransactionStats(users);
      const activeCount = usersWithStats.filter((u) => u.isActiveMember).length;
      return sendJson(res, 200, {
        ok: true,
        count: usersWithStats.length,
        activeCount,
        data: usersWithStats,
      });
    } catch (error) {
      return sendJson(res, 500, {
        ok: false,
        error: "Failed to load users",
        detail: error instanceof Error ? error.message : "unknown error",
      });
    }
  }

  if (req.method === "POST" && req.url === "/api/transactions/confirm") {
    try {
      const body = await readJson(req);
      const validation = validateTransactionConfirmation(body);
      if (!validation.ok) {
        return sendJson(res, 400, { ok: false, error: validation.error });
      }

      const confirmationToken = String(body.confirmationToken || "").trim();
      const db = await readTransactionsDb();

      if (confirmationToken) {
        const existing = db.transactions.find((tx) => tx.confirmationToken === confirmationToken);
        if (existing) {
          return sendJson(res, 200, { ok: true, transactionId: existing.id, duplicate: true });
        }
      }

      const record = {
        id: randomUUID(),
        createdAt: new Date().toISOString(),
        status: "succeeded",
        userId: String(body.userId || "").trim() || null,
        name: String(body.name || "").trim(),
        email: String(body.email || "").trim(),
        ilp: String(body.ilp || "").trim(),
        communityWallet: String(body.communityWallet || "").trim(),
        confirmationToken: confirmationToken || null,
      };

      db.transactions.unshift(record);
      await writeTransactionsDb(db);

      return sendJson(res, 201, { ok: true, transactionId: record.id });
    } catch (error) {
      return sendJson(res, 500, {
        ok: false,
        error: "Failed to confirm transaction",
        detail: error instanceof Error ? error.message : "unknown error",
      });
    }
  }

  if (req.method === "GET" && req.url === "/api/transactions") {
    try {
      const db = await readTransactionsDb();
      return sendJson(res, 200, { ok: true, count: db.transactions.length, data: db.transactions });
    } catch (error) {
      return sendJson(res, 500, {
        ok: false,
        error: "Failed to load transactions",
        detail: error instanceof Error ? error.message : "unknown error",
      });
    }
  }

  if (req.method === "GET" && req.url === "/api/members/count") {
    try {
      const users = await listUserRecords();
      const usersWithStats = await enrichUsersWithTransactionStats(users);
      const activeCount = usersWithStats.filter((u) => u.isActiveMember).length;
      return sendJson(res, 200, { ok: true, count: activeCount });
    } catch (error) {
      return sendJson(res, 500, {
        ok: false,
        error: "Failed to compute active members",
        detail: error instanceof Error ? error.message : "unknown error",
      });
    }
  }

  if (req.method === "GET" && req.url === "/api/members") {
    try {
      const members = await listActiveMembers();
      return sendJson(res, 200, { ok: true, count: members.length, data: members });
    } catch (error) {
      return sendJson(res, 500, {
        ok: false,
        error: "Failed to load active members",
        detail: error instanceof Error ? error.message : "unknown error",
      });
    }
  }

  if (req.method === "GET" && req.url?.startsWith("/api/wallet/balance")) {
    const query = new URL(req.url, "http://localhost").searchParams;
    const wallet = String(query.get("wallet") || "").trim();
    if (!wallet) {
      return sendJson(res, 400, { ok: false, error: "Missing wallet query param" });
    }
    const balanceUsd = await readWalletBalance(wallet);
    return sendJson(res, 200, { ok: true, wallet, balanceUsd, currency: "USD", mode: env.openPaymentsEnabled ? "live" : "mock" });
  }

  if (req.method === "GET" && req.url?.startsWith("/api/wallet/topup-link")) {
    const query = new URL(req.url, "http://localhost").searchParams;
    const wallet = String(query.get("wallet") || "").trim();
    if (!wallet) {
      return sendJson(res, 400, { ok: false, error: "Missing wallet query param" });
    }
    const link = `${env.topupBaseUrl}?wallet=${encodeURIComponent(wallet)}`;
    return sendJson(res, 200, { ok: true, wallet, topupUrl: link, mode: env.openPaymentsEnabled ? "live" : "mock" });
  }

  if (req.method === "POST" && req.url === "/api/wallet/topup") {
    const body = await readJson(req);
    const wallet = String(body?.wallet || "").trim();
    const amount = Number(body?.amount || 0);
    if (!wallet) {
      return sendJson(res, 400, { ok: false, error: "Missing wallet" });
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      return sendJson(res, 400, { ok: false, error: "Top-up amount must be greater than 0" });
    }

    if (env.openPaymentsEnabled) {
      return sendJson(res, 400, { ok: false, error: "Live top-up must be completed in wallet provider UI" });
    }

    const current = ensureWalletBalance(wallet);
    const updated = round2(current + amount);
    walletBalances.set(wallet, updated);
    return sendJson(res, 200, { ok: true, wallet, balanceUsd: updated, addedUsd: round2(amount), mode: "mock" });
  }

  if (req.method === "POST" && req.url === "/api/contributions") {
    try {
      const body = await readJson(req);
      const validation = validateContribution(body);
      if (!validation.ok) {
        return sendJson(res, 400, { ok: false, error: validation.error });
      }

      const payerWallet = body.ilp.trim();
      const amountUsd = Number(body.amount);
      const balanceUsd = await readWalletBalance(payerWallet);
      if (balanceUsd < amountUsd) {
        return sendJson(res, 402, {
          ok: false,
          error: "Insufficient wallet balance. Please top up before sending.",
          topupRequired: true,
          wallet: payerWallet,
          balanceUsd,
          requiredUsd: amountUsd,
          shortfallUsd: round2(amountUsd - balanceUsd),
        });
      }

      const contributionId = randomUUID();
      const baseRecord = {
        id: contributionId,
        createdAt: new Date().toISOString(),
        status: "processing",
        payer: {
          name: body.name.trim(),
          email: body.email.trim(),
          interledgerAddress: payerWallet,
        },
        amountUsd,
        household: {
          size: Number(body.householdSize),
          dependents: Number(body.dependents),
          address: body.address.trim(),
          postalCode: body.postalCode.trim(),
          city: body.city.trim(),
          state: body.state.trim(),
          country: body.country.trim(),
        },
        communityFundWalletAddress: env.communityFundWalletAddress,
      };

      contributions.set(contributionId, baseRecord);

      const transferResult = env.openPaymentsEnabled
        ? await sendViaOpenPayments(baseRecord)
        : await sendViaMockInterledger(baseRecord);

      const finalRecord = {
        ...baseRecord,
        status: "succeeded",
        network: "interledger",
        txId: transferResult.txId,
        connector: transferResult.connector,
        mode: transferResult.mode,
      };

      contributions.set(contributionId, finalRecord);

      if (!env.openPaymentsEnabled) {
        const updatedBalance = round2(readMockWalletBalance(payerWallet) - amountUsd);
        walletBalances.set(payerWallet, Math.max(0, updatedBalance));
      }

      return sendJson(res, 201, {
        ok: true,
        contributionId: finalRecord.id,
        status: finalRecord.status,
        network: finalRecord.network,
        txId: finalRecord.txId,
        connector: finalRecord.connector,
        mode: finalRecord.mode,
        communityFundWalletAddress: finalRecord.communityFundWalletAddress,
      });
    } catch (error) {
      return sendJson(res, 500, {
        ok: false,
        error: "Failed to create contribution",
        detail: error instanceof Error ? error.message : "unknown error",
      });
    }
  }

  if (req.method === "GET" && req.url?.startsWith("/api/contributions/")) {
    const id = req.url.split("/").pop();
    if (!id || !contributions.has(id)) {
      return sendJson(res, 404, { ok: false, error: "Contribution not found" });
    }
    return sendJson(res, 200, { ok: true, data: contributions.get(id) });
  }

  sendJson(res, 404, { ok: false, error: "Not found" });
});

server.listen(env.port, () => {
  console.log(`community-fund-api listening on http://localhost:${env.port}`);
  console.log(`Open Payments mode: ${env.openPaymentsEnabled ? "enabled" : "mock"}`);
  console.log(`Community fund wallet: ${env.communityFundWalletAddress}`);
  console.log(`User storage: ${env.mysqlEnabled ? "mysql (with json fallback)" : "json file"}`);
});

function setCorsHeaders(req, res) {
  const origin = req.headers.origin;
  const allowOrigin = origin && env.allowedOrigins.includes(origin) ? origin : env.allowedOrigins[0] || "*";
  res.setHeader("Access-Control-Allow-Origin", allowOrigin);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
}

function sendJson(res, status, payload) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

function sendHtml(res, status, html) {
  res.writeHead(status, { "Content-Type": "text/html; charset=utf-8" });
  res.end(html);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8") || "{}";
        resolve(JSON.parse(raw));
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
  });
}

function validateContribution(body) {
  const requiredText = [
    "name",
    "email",
    "ilp",
    "address",
    "postalCode",
    "city",
    "state",
    "country",
  ];

  for (const field of requiredText) {
    if (!body?.[field] || String(body[field]).trim().length === 0) {
      return { ok: false, error: `Missing required field: ${field}` };
    }
  }

  const amount = Number(body.amount);
  const householdSize = Number(body.householdSize);
  const dependents = Number(body.dependents);

  if (!Number.isFinite(amount) || amount <= 0) {
    return { ok: false, error: "Amount must be greater than 0" };
  }
  if (!Number.isInteger(householdSize) || householdSize <= 0) {
    return { ok: false, error: "Household size must be a positive integer" };
  }
  if (!Number.isInteger(dependents) || dependents < 0) {
    return { ok: false, error: "Dependents must be 0 or more" };
  }

  return { ok: true };
}

function validateUserProfile(body) {
  const requiredText = [
    "name",
    "email",
    "ilp",
    "address",
    "postalCode",
    "city",
    "state",
    "country",
  ];

  for (const field of requiredText) {
    if (!body?.[field] || String(body[field]).trim().length === 0) {
      return { ok: false, error: `Missing required field: ${field}` };
    }
  }

  const householdSize = Number(body.householdSize);
  const dependents = Number(body.dependents);

  if (!Number.isInteger(householdSize) || householdSize <= 0) {
    return { ok: false, error: "Household size must be a positive integer" };
  }
  if (!Number.isInteger(dependents) || dependents < 0) {
    return { ok: false, error: "Dependents must be 0 or more" };
  }

  return { ok: true };
}

function validateTransactionConfirmation(body) {
  const name = String(body?.name || "").trim();
  const email = String(body?.email || "").trim();
  const ilp = String(body?.ilp || "").trim();
  if (!name) return { ok: false, error: "Missing required field: name" };
  if (!email) return { ok: false, error: "Missing required field: email" };
  if (!ilp) return { ok: false, error: "Missing required field: ilp" };
  return { ok: true };
}

async function sendViaMockInterledger(record) {
  await delay(900);
  const token = Math.random().toString(16).slice(2, 14).toUpperCase();
  return {
    txId: `0x${token.slice(0, 6)}...${token.slice(-4)}`,
    connector: "mock-ilp-connector",
    mode: "mock",
    receiver: record.communityFundWalletAddress,
  };
}

async function sendViaOpenPayments(_record) {
  throw new Error(
    "OPEN_PAYMENTS_ENABLED=true but real Open Payments flow is not configured yet. Add wallet auth/grant logic in sendViaOpenPayments()."
  );
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readWalletBalance(wallet) {
  const mirrored = await readMirroredBalanceOrNull();
  if (mirrored !== null) return mirrored;

  if (env.openPaymentsEnabled) {
    throw new Error("Live wallet balance lookup is not configured yet.");
  }
  return readMockWalletBalance(wallet);
}

async function readMirroredBalanceOrNull() {
  const cacheTtlMs = 10_000;
  if (cachedMirroredBalance !== null && Date.now() - cachedMirroredBalanceAt < cacheTtlMs) {
    return cachedMirroredBalance;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), env.balanceMirrorTimeoutMs);
  try {
    const response = await fetch(`${env.balanceBackendBaseUrl}/api/balance`, {
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const payload = await response.json();
    if (!payload || payload.success !== true) return null;
    const value = Number(payload.balance);
    if (!Number.isFinite(value)) return null;
    cachedMirroredBalance = value;
    cachedMirroredBalanceAt = Date.now();
    return value;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function readMockWalletBalance(wallet) {
  return ensureWalletBalance(wallet);
}

function ensureWalletBalance(wallet) {
  if (!walletBalances.has(wallet)) {
    walletBalances.set(wallet, env.mockDefaultWalletBalanceUsd);
  }
  return walletBalances.get(wallet);
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

async function readPrepDb() {
  try {
    const raw = await readFile(prepDbFileUrl, "utf8");
    const parsed = JSON.parse(raw);
    return normalizePrepDb(parsed);
  } catch (error) {
    const code = error && typeof error === "object" ? error.code : "";
    if (code === "ENOENT") {
      const initial = createInitialPrepDb();
      await writePrepDb(initial);
      return initial;
    }
    throw error;
  }
}

async function writePrepDb(db) {
  const normalized = normalizePrepDb(db);
  const dirPath = dirname(fileURLToPath(prepDbFileUrl));
  await mkdir(dirPath, { recursive: true });
  await writeFile(prepDbFileUrl, JSON.stringify(normalized, null, 2), "utf8");
}

function createInitialPrepDb() {
  return normalizePrepDb({
    community: {
      id: randomUUID(),
      name: "West Java Earthquake Readiness Circle",
      location: "West Java, Indonesia",
      disasterType: "earthquake",
      joinLink: "https://communityshield.local/join/west-java",
      statusBadge: "Monitoring",
    },
    risk: {
      predictionScore: 0,
      newsConfidence: 0,
      combinedScore: 0,
      status: "Low/Moderate Risk",
      recommendation: "Monitor Situation",
      thresholds: { prediction: 0.75, news: 0.7 },
      modelSignal: false,
      newsSignal: false,
      synced: false,
      keyword: "earthquake west java",
      updatedAt: new Date().toISOString(),
    },
    governance: {
      mode: "equal",
      minimumContribution: 10,
      options: ["equal", "weighted", "hybrid"],
      updatedAt: new Date().toISOString(),
    },
    fund: { totalContributed: 0, available: 0 },
    members: [],
    contributions: [],
    claims: [],
    disbursements: [],
    news: [],
    timeline: [],
    audit: [],
  });
}

function normalizePrepDb(db) {
  const base = createInitialPrepDbBase();
  return {
    ...base,
    ...db,
    community: { ...base.community, ...(db?.community || {}) },
    risk: { ...base.risk, ...(db?.risk || {}) },
    governance: { ...base.governance, ...(db?.governance || {}) },
    fund: { ...base.fund, ...(db?.fund || {}) },
    members: Array.isArray(db?.members) ? db.members : [],
    contributions: Array.isArray(db?.contributions) ? db.contributions : [],
    claims: Array.isArray(db?.claims) ? db.claims : [],
    disbursements: Array.isArray(db?.disbursements) ? db.disbursements : [],
    news: Array.isArray(db?.news) ? db.news : [],
    timeline: Array.isArray(db?.timeline) ? db.timeline : [],
    audit: Array.isArray(db?.audit) ? db.audit : [],
  };
}

function createInitialPrepDbBase() {
  return {
    community: {
      id: randomUUID(),
      name: "West Java Earthquake Readiness Circle",
      location: "West Java, Indonesia",
      disasterType: "earthquake",
      joinLink: "https://communityshield.local/join/west-java",
      statusBadge: "Monitoring",
    },
    risk: {
      predictionScore: 0,
      newsConfidence: 0,
      combinedScore: 0,
      status: "Low/Moderate Risk",
      recommendation: "Monitor Situation",
      thresholds: { prediction: 0.75, news: 0.7 },
      modelSignal: false,
      newsSignal: false,
      synced: false,
      keyword: "earthquake west java",
      updatedAt: new Date().toISOString(),
    },
    governance: {
      mode: "equal",
      minimumContribution: 10,
      options: ["equal", "weighted", "hybrid"],
      updatedAt: new Date().toISOString(),
    },
    fund: { totalContributed: 0, available: 0 },
    members: [],
    contributions: [],
    claims: [],
    disbursements: [],
    news: [],
    timeline: [],
    audit: [],
  };
}

async function refreshBeforeDisasterState(db, options) {
  const keyword = options.keyword || db.risk.keyword || "earthquake west java";
  let oracle;
  try {
    oracle = await runBeforeDisasterOracle(keyword);
  } catch {
    oracle = buildFallbackOracle(keyword, db.community.location, db.community.disasterType);
  }
  const input = await readBeforeDisasterInputOrFallback();
  const modelProbability = Number(oracle?.model_probability ?? oracle?.predict_result?.probability ?? 0);
  const predictionFromInput = computePredictionScoreFromInput(input);
  const predictionScore = clamp((modelProbability + predictionFromInput) / 2, 0, 1);
  const newsConfidence = clamp(Number(oracle.news_confidence || oracle.confidence_score || 0) / 100, 0, 1);
  const modelSignal = predictionScore >= 0.75;
  const newsSignal = newsConfidence >= 0.7;
  const synced = modelSignal && newsSignal;
  const combinedScore = clamp((predictionScore + newsConfidence) / 2, 0, 1);

  const disasterType = String(options.disasterTypeInput || oracle.disaster_type || db.community.disasterType || "earthquake").trim();
  const location = String(options.locationInput || oracle.location || db.community.location || "West Java, Indonesia").trim();
  const communityName = String(options.communityName || db.community.name || `${location} ${disasterType} Readiness Circle`).trim();

  db.community.name = communityName;
  db.community.location = location;
  db.community.disasterType = disasterType;
  db.community.joinLink = `https://communityshield.local/join/${encodeURIComponent(location.toLowerCase().replace(/\s+/g, "-"))}`;
  db.community.statusBadge = synced ? "Action Needed" : "Monitoring";

  db.risk.keyword = keyword;
  db.risk.predictionScore = Number(predictionScore.toFixed(4));
  db.risk.newsConfidence = Number(newsConfidence.toFixed(4));
  db.risk.combinedScore = Number(combinedScore.toFixed(4));
  db.risk.modelSignal = modelSignal;
  db.risk.newsSignal = newsSignal;
  db.risk.synced = synced;
  db.risk.status = synced ? "High Risk" : "Low/Moderate Risk";
  db.risk.recommendation = synced ? "Community Action Recommended" : "Monitor Situation";
  db.risk.updatedAt = new Date().toISOString();

  db.news = buildPrepNewsFromOracle(oracle, location, disasterType, synced);
  db.timeline.unshift({
    id: randomUUID(),
    time: new Date().toISOString(),
    event: synced ? "community_triggered" : "monitoring_update",
    detail: synced
      ? `Prediction and news agree on elevated ${disasterType} risk for ${location}.`
      : `Signals do not fully agree yet for ${location}.`,
  });
  db.audit.unshift({
    id: randomUUID(),
    time: new Date().toISOString(),
    actor: "system",
    action: "risk_refresh",
    detail: `Risk refresh completed. Combined score ${(combinedScore * 100).toFixed(1)}%.`,
  });

  return db;
}

function buildFallbackOracle(keyword, location, disasterType) {
  const key = String(keyword || "").toLowerCase();
  const isEarthquake = key.includes("quake") || key.includes("earthquake") || key.includes("seismic");
  const isFlood = key.includes("flood");
  const guessType = isEarthquake ? "earthquake" : isFlood ? "flood" : (disasterType || "other");
  const confidence = isEarthquake ? 82 : isFlood ? 69 : 58;
  const newsConfidence = isEarthquake ? 79 : isFlood ? 66 : 54;
  const modelProb = isEarthquake ? 0.81 : isFlood ? 0.62 : 0.55;
  return {
    confidence_score: confidence,
    disaster_type: guessType,
    location: location || "West Java, Indonesia",
    summary: "Fallback risk signal generated from local keyword rules.",
    reason: "run_all.js unavailable in current runtime, using local POC fallback.",
    sources_count: isEarthquake ? 4 : 3,
    news_confidence: newsConfidence,
    model_probability: modelProb,
  };
}

async function readBeforeDisasterInputOrFallback() {
  try {
    const inputPath = join(env.beforeDisasterRoot, "input_data.json");
    const raw = await readFile(inputPath, "utf8");
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function computePredictionScoreFromInput(input) {
  const quakeCount30 = Number(input?.quake_count_last_30d || 0);
  const maxMagnitude30 = Number(input?.max_magnitude_last_30d || 0);
  const shallowCount30 = Number(input?.shallow_quake_count_last_30d || 0);
  const daysSinceM5 = Number(input?.days_since_last_m5 || 365);
  const energy30 = Number(input?.rolling_energy_30d || 0);

  // POC heuristic: combines recent frequency, intensity, and recency into a normalized score.
  const freqScore = clamp(quakeCount30 / 60, 0, 1);
  const magnitudeScore = clamp((maxMagnitude30 - 4) / 3, 0, 1);
  const shallowScore = clamp(shallowCount30 / 30, 0, 1);
  const recencyScore = clamp((30 - daysSinceM5) / 30, 0, 1);
  const energyScore = clamp(energy30 / 3_000_000, 0, 1);

  const score =
    freqScore * 0.24 +
    magnitudeScore * 0.26 +
    shallowScore * 0.16 +
    recencyScore * 0.2 +
    energyScore * 0.14;

  return Number(clamp(score, 0, 1).toFixed(4));
}

function buildPrepNewsFromOracle(oracle, location, disasterType, synced) {
  return [
    {
      id: randomUUID(),
      source: "run_all.js",
      title: `${disasterType} risk scan for ${location}`,
      summary: oracle.summary || "Risk scan completed.",
      confidence: Number(oracle.news_confidence || 0),
      updatedAt: new Date().toISOString(),
    },
    {
      id: randomUUID(),
      source: "CommunityShield",
      title: synced ? "Signals aligned" : "Signals mixed",
      summary: synced
        ? "Prediction and news both indicate elevated risk."
        : "Prediction/news mismatch; keep monitoring updates.",
      confidence: Number(oracle.confidence_score || 0),
      updatedAt: new Date().toISOString(),
    },
  ];
}

function getPublicCommunityData(db, memberName) {
  const safeMemberName = String(memberName || "").trim().toLowerCase();
  const members = Array.isArray(db.members) ? db.members : [];
  const disbursements = Array.isArray(db.disbursements) ? db.disbursements : [];
  const claims = Array.isArray(db.claims) ? db.claims : [];
  const timeline = Array.isArray(db.timeline) ? db.timeline : [];
  const news = Array.isArray(db.news) ? db.news : [];
  const contributions = Array.isArray(db.contributions) ? db.contributions : [];
  const governance = db.governance || {};
  const fund = db.fund || {};
  const risk = db.risk || {};
  const community = db.community || {};

  const memberRecord = members.find(
    (member) => String(member.name || "").trim().toLowerCase() === safeMemberName
  );

  const myContributions = memberRecord
    ? contributions.filter((row) => row.memberId === memberRecord.id)
    : [];

  const myClaims = claims
    .filter((claim) => {
      if (!safeMemberName) return false;
      return String(claim.memberName || "").trim().toLowerCase() === safeMemberName;
    })
    .map((claim) => ({
      id: claim.id,
      reason: claim.reason,
      amount: round2(Number(claim.amount || 0)),
      status: claim.status,
      createdAt: claim.createdAt,
      reviewedAt: claim.reviewedAt || null,
      disbursedAt: claim.disbursedAt || null,
    }));

  const publicEvents = new Set([
    "member_joined",
    "contribution",
    "community_triggered",
    "monitoring_update",
    "aid_disbursed",
    "claim_approved",
    "public_rule_updated",
  ]);

  const publicActivity = timeline
    .filter((row) => publicEvents.has(String(row.event || "")))
    .slice(0, 12)
    .map((row) => ({
      id: row.id,
      time: row.time,
      event: row.event,
      detail: row.detail,
    }));

  const publicAid = disbursements.slice(0, 12).map((row) => ({
    id: row.id,
    amount: round2(Number(row.amount || 0)),
    reason: row.reason,
    date: row.createdAt,
    status: row.approvalStatus || "approved",
  }));

  const notifications = buildPublicNotifications({
    risk,
    governance,
    hasMember: Boolean(memberRecord),
    isActive: Boolean(memberRecord?.isActive),
    fund,
    disbursementCount: publicAid.length,
  });

  return {
    community: {
      name: community.name || "Community",
      location: community.location || "Unknown",
      disasterType: community.disasterType || "other",
      joinLink: community.joinLink || "",
      status: community.statusBadge || "Monitoring",
      supportStatus: risk.recommendation || "Monitor Situation",
      membership: memberRecord
        ? {
            joined: true,
            status: memberRecord.isActive ? "Active Member" : "Joined - Pending Minimum Contribution",
            joinedAt: memberRecord.joinedAt || null,
          }
        : { joined: false, status: "Not Joined", joinedAt: null },
    },
    user: {
      name: memberRecord?.name || memberName || "",
      totalContributed: round2(Number(memberRecord?.totalContributed || 0)),
      contributionCount: myContributions.length,
      isActive: Boolean(memberRecord?.isActive),
      claims: myClaims,
    },
    contribution: {
      minimumContribution: round2(Number(governance.minimumContribution || 0)),
      totalFund: round2(Number(fund.totalContributed || 0)),
      activeContributors: members.filter((member) => member.isActive).length,
      membersTotal: members.length,
    },
    preparedness: {
      status: risk.status || "Low/Moderate Risk",
      recommendation: risk.recommendation || "Monitor Situation",
      updatedAt: risk.updatedAt || null,
    },
    notifications,
    rules: {
      votingModel: governance.mode || "equal",
      votingMechanisms: ["equal", "weighted", "hybrid", "quorum_supermajority"],
      minimumContribution: round2(Number(governance.minimumContribution || 0)),
      participation:
        "Contribute at least the minimum monthly amount to remain an active member.",
      conduct: "Members support each other respectfully and use funds for community-approved relief.",
    },
    publicNews: news.slice(0, 8).map((item) => ({
      id: item.id,
      title: item.title,
      summary: item.summary,
      source: item.source,
      updatedAt: item.updatedAt || null,
    })),
    publicActivity,
    publicAid,
    publicMembers: members.slice(0, 20).map((member) => ({
      id: member.id,
      name: member.name,
      totalContributed: round2(Number(member.totalContributed || 0)),
      isActive: Boolean(member.isActive),
    })),
  };
}

function buildPublicNotifications(input) {
  const notifications = [];
  if (input.risk?.recommendation === "Community Action Recommended") {
    notifications.push({
      id: randomUUID(),
      type: "alert",
      message: "Disaster risk is elevated. Community action is recommended.",
    });
  } else {
    notifications.push({
      id: randomUUID(),
      type: "info",
      message: "Risk is currently being monitored.",
    });
  }

  if (!input.hasMember) {
    notifications.push({
      id: randomUUID(),
      type: "info",
      message: "Join the community to receive updates and contribute.",
    });
  } else if (!input.isActive) {
    notifications.push({
      id: randomUUID(),
      type: "warn",
      message: `Contribute at least SGD ${round2(Number(input.governance?.minimumContribution || 0)).toFixed(2)} to stay active.`,
    });
  } else {
    notifications.push({
      id: randomUUID(),
      type: "ok",
      message: "Your membership is active.",
    });
  }

  if (input.disbursementCount > 0) {
    notifications.push({
      id: randomUUID(),
      type: "info",
      message: `${input.disbursementCount} public aid distribution updates are available.`,
    });
  }

  return notifications;
}

function buildManualSendUrl(walletAddress, amount) {
  const raw = String(walletAddress || "").trim();
  const normalized = raw.startsWith("$") ? `https://${raw.slice(1)}` : raw;
  const receiver = encodeURIComponent(normalized);
  return `https://pay.interledger-test.dev/payment-choice?receiver=${receiver}`;
}

function toMysqlDateTime(isoString) {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return isoString;
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  const hours = String(date.getUTCHours()).padStart(2, "0");
  const minutes = String(date.getUTCMinutes()).padStart(2, "0");
  const seconds = String(date.getUTCSeconds()).padStart(2, "0");
  return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`;
}

async function readUsersDb() {
  try {
    const raw = await readFile(usersDbFileUrl, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.users)) {
      return { users: [] };
    }
    return parsed;
  } catch (error) {
    const code = error && typeof error === "object" ? error.code : "";
    if (code === "ENOENT") {
      await ensureUsersDbDir();
      const initial = { users: [] };
      await writeFile(usersDbFileUrl, JSON.stringify(initial, null, 2), "utf8");
      return initial;
    }
    throw error;
  }
}

async function writeUsersDb(db) {
  await ensureUsersDbDir();
  await writeFile(usersDbFileUrl, JSON.stringify(db, null, 2), "utf8");
}

async function ensureUsersDbDir() {
  const dirPath = dirname(fileURLToPath(usersDbFileUrl));
  await mkdir(dirPath, { recursive: true });
}

async function readTransactionsDb() {
  try {
    const raw = await readFile(transactionsDbFileUrl, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.transactions)) {
      return { transactions: [] };
    }
    return parsed;
  } catch (error) {
    const code = error && typeof error === "object" ? error.code : "";
    if (code === "ENOENT") {
      await ensureTransactionsDbDir();
      const initial = { transactions: [] };
      await writeFile(transactionsDbFileUrl, JSON.stringify(initial, null, 2), "utf8");
      return initial;
    }
    throw error;
  }
}

async function writeTransactionsDb(db) {
  await ensureTransactionsDbDir();
  await writeFile(transactionsDbFileUrl, JSON.stringify(db, null, 2), "utf8");
}

async function ensureTransactionsDbDir() {
  const dirPath = dirname(fileURLToPath(transactionsDbFileUrl));
  await mkdir(dirPath, { recursive: true });
}

function deriveMemberKey(tx) {
  if (tx.userId) return `user:${tx.userId}`;
  const email = String(tx.email || "").trim().toLowerCase();
  const ilp = String(tx.ilp || "").trim().toLowerCase();
  if (email && ilp) return `pair:${email}|${ilp}`;
  if (email) return `email:${email}`;
  if (ilp) return `ilp:${ilp}`;
  return "";
}

async function listActiveMembers() {
  const statsMap = await buildTransactionStatsMap();
  return [...statsMap.values()].map((member) => ({
    memberKey: member.memberKey,
    userId: member.userId,
    name: member.name,
    email: member.email,
    ilp: member.ilp,
    successfulTransactions: member.successfulTransactions,
    latestSuccessAt: member.latestSuccessAt,
  }));
}

async function enrichUsersWithTransactionStats(users) {
  const statsMap = await buildTransactionStatsMap();
  return users.map((user) => {
    const key = deriveMemberKey({
      userId: user.id,
      email: user.email,
      ilp: user.interledgerAddress,
    });
    const stats = statsMap.get(key);
    return {
      ...user,
      successfulTransactions: stats ? stats.successfulTransactions : 0,
      latestSuccessAt: stats ? stats.latestSuccessAt : null,
      isActiveMember: Boolean(stats && stats.successfulTransactions > 0),
    };
  });
}

async function buildTransactionStatsMap() {
  const db = await readTransactionsDb();
  const map = new Map();
  for (const tx of db.transactions) {
    if (tx.status !== "succeeded") continue;
    const key = deriveMemberKey(tx);
    if (!key) continue;
    if (!map.has(key)) {
      map.set(key, {
        memberKey: key,
        userId: tx.userId || null,
        name: tx.name || "",
        email: tx.email || "",
        ilp: tx.ilp || "",
        successfulTransactions: 0,
        latestSuccessAt: tx.createdAt || "",
      });
    }
    const member = map.get(key);
    member.successfulTransactions += 1;
    if (!member.latestSuccessAt || String(tx.createdAt) > String(member.latestSuccessAt)) {
      member.latestSuccessAt = tx.createdAt;
    }
  }
  return map;
}

async function createAutoSuccessTransactionForUser(userRecord) {
  const db = await readTransactionsDb();
  const existing = db.transactions.find((tx) => String(tx.userId || "") === String(userRecord.id));
  if (existing) return existing.id;

  const txRecord = {
    id: randomUUID(),
    createdAt: new Date().toISOString(),
    status: "succeeded",
    userId: userRecord.id,
    name: userRecord.name,
    email: userRecord.email,
    ilp: userRecord.interledgerAddress,
    communityWallet: env.communityFundWalletAddress,
    confirmationToken: `auto-user-${userRecord.id}`,
  };

  db.transactions.unshift(txRecord);
  await writeTransactionsDb(db);
  return txRecord.id;
}

async function saveUserRecord(record) {
  const mysqlPool = await getMysqlPoolOrNull();
  if (mysqlPool) {
    await mysqlPool.execute(
      `INSERT INTO users
       (id, created_at, name, email, interledger_address, household_size, dependents, address, postal_code, city, state, country)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        record.id,
        toMysqlDateTime(record.createdAt),
        record.name,
        record.email,
        record.interledgerAddress,
        record.household.size,
        record.household.dependents,
        record.household.address,
        record.household.postalCode,
        record.household.city,
        record.household.state,
        record.household.country,
      ]
    );
    return;
  }

  const db = await readUsersDb();
  db.users.unshift(record);
  await writeUsersDb(db);
}

async function listUserRecords() {
  const mysqlPool = await getMysqlPoolOrNull();
  if (mysqlPool) {
    const [rows] = await mysqlPool.execute(
      `SELECT
         id,
         created_at AS createdAt,
         name,
         email,
         interledger_address AS interledgerAddress,
         household_size AS householdSize,
         dependents,
         address,
         postal_code AS postalCode,
         city,
         state,
         country
       FROM users
       ORDER BY created_at DESC`
    );

    return rows.map((row) => ({
      id: row.id,
      createdAt: row.createdAt,
      name: row.name,
      email: row.email,
      interledgerAddress: row.interledgerAddress,
      household: {
        size: Number(row.householdSize),
        dependents: Number(row.dependents),
        address: row.address,
        postalCode: row.postalCode,
        city: row.city,
        state: row.state,
        country: row.country,
      },
    }));
  }

  const db = await readUsersDb();
  return db.users;
}

async function getMysqlPoolOrNull() {
  if (!env.mysqlEnabled || mysqlState.failed) return null;
  if (mysqlState.pool) return mysqlState.pool;

  try {
    const mysql = await import("mysql2/promise");
    const pool = mysql.createPool({
      host: env.mysqlHost,
      port: env.mysqlPort,
      user: env.mysqlUser,
      password: env.mysqlPassword,
      database: env.mysqlDatabase,
      waitForConnections: true,
      connectionLimit: 10,
      namedPlaceholders: false,
    });

    await pool.execute(
      `CREATE TABLE IF NOT EXISTS users (
        id VARCHAR(64) PRIMARY KEY,
        created_at DATETIME NOT NULL,
        name VARCHAR(255) NOT NULL,
        email VARCHAR(255) NOT NULL,
        interledger_address VARCHAR(255) NOT NULL,
        household_size INT NOT NULL,
        dependents INT NOT NULL,
        address VARCHAR(255) NOT NULL,
        postal_code VARCHAR(64) NOT NULL,
        city VARCHAR(128) NOT NULL,
        state VARCHAR(128) NOT NULL,
        country VARCHAR(128) NOT NULL
      )`
    );

    mysqlState.pool = pool;
    console.log("MySQL user storage is active.");
    return mysqlState.pool;
  } catch (error) {
    mysqlState.failed = true;
    console.warn(
      `MySQL unavailable, falling back to JSON storage. ${error instanceof Error ? error.message : "unknown error"}`
    );
    return null;
  }
}

async function runBeforeDisasterOracle(keyword) {
  const fileEnv = loadSimpleEnvFile(env.sharedEnvFile);
  const previousEnv = {};
  for (const [k, v] of Object.entries(fileEnv)) {
    previousEnv[k] = process.env[k];
    process.env[k] = v;
  }
  process.env.BEFORE_DISASTER_RUN_DIR =
    process.env.BEFORE_DISASTER_RUN_DIR || env.beforeDisasterRoot;
  process.env.BEFORE_DISASTER_RUN_SCRIPT =
    process.env.BEFORE_DISASTER_RUN_SCRIPT || "before_disaster/run_all.js";
  process.env.ORACLE_KEYWORD = keyword;

  const verdict = await getOracleVerdict();
  const adjusted = applyKeywordSignal(keyword, verdict);

  for (const [k, oldValue] of Object.entries(previousEnv)) {
    if (typeof oldValue === "undefined") delete process.env[k];
    else process.env[k] = oldValue;
  }

  return {
    confidence_score: Number(adjusted.confidence_score || 0),
    disaster_confirmed: Boolean(adjusted.disaster_confirmed),
    disaster_type: adjusted.disaster_type || "other",
    location: adjusted.location || "Unknown",
    severity: adjusted.severity || "Minor",
    sources_count: Number(adjusted.sources_count || 0),
    sources_agree: Number(adjusted.sources_count || 0) >= 3,
    manipulation_risk: adjusted.manipulation_risk || "Medium",
    summary: verdict.summary || "Seismic risk assessment completed",
    reason:
      verdict.agent_reason ||
      adjusted.reason ||
      "Combined agent + model output from run_all.js",
    combined_result: {
      news_confidence: adjusted.news_confidence,
      model_probability: adjusted.model_probability,
      final_score: adjusted.confidence_score,
      credible_source_count: adjusted.sources_count,
      oracle_status: adjusted.disaster_confirmed ? "oracle_verified" : "oracle_unverified",
    },
    agent_result: {
      decision: verdict.agent_decision || "",
      reason: verdict.agent_reason || "",
    },
    predict_result: {
      label: verdict.model_label || "",
      probability: verdict.model_probability || 0,
    },
    scanned_at: new Date().toISOString(),
  };
}

function applyKeywordSignal(keyword, verdict) {
  const q = String(keyword || "").trim().toLowerCase();
  const baseConfidence = Number(verdict.confidence_score || 0);
  const baseSources = Number(verdict.sources_count || 0);
  const modelProb = Number(verdict.model_probability || 0);

  let disasterType = "other";
  let location = "West Java, Indonesia";
  let confidenceDelta = 0;
  let sourcesDelta = 0;

  if (q.includes("earthquake") || q.includes("quake") || q.includes("seismic")) {
    disasterType = "earthquake";
    location = "West Java, Indonesia";
    confidenceDelta = 2;
    sourcesDelta = 1;
  } else if (q.includes("flood")) {
    disasterType = "flood";
    location = "Kedah, Malaysia";
    confidenceDelta = -18;
    sourcesDelta = -1;
  } else if (q.includes("storm") || q.includes("cyclone") || q.includes("typhoon")) {
    disasterType = "storm";
    location = "Northern Malaysia";
    confidenceDelta = -12;
    sourcesDelta = -1;
  } else if (q.includes("fire") || q.includes("wildfire")) {
    disasterType = "fire";
    location = "Sumatra, Indonesia";
    confidenceDelta = -22;
    sourcesDelta = -2;
  } else {
    disasterType = "other";
    location = "Southeast Asia";
    confidenceDelta = -28;
    sourcesDelta = -2;
  }

  const jitter = keywordJitter(q);
  const confidence = clamp(baseConfidence + confidenceDelta + jitter, 5, 99.9);
  const sources = clampInt(baseSources + sourcesDelta + Math.sign(jitter), 1, 7);
  const severity = deriveSeverityFromScore(confidence);
  const confirmed = confidence >= 70 && sources >= 3;
  const manipulationRisk = sources >= 4 ? "Low" : sources >= 3 ? "Medium" : "High";

  return {
    confidence_score: Number(confidence.toFixed(2)),
    sources_count: sources,
    severity,
    disaster_type: disasterType,
    location,
    disaster_confirmed: confirmed,
    manipulation_risk: manipulationRisk,
    news_confidence: Number(clamp(confidence - modelProb * 20, 0, 100).toFixed(2)),
    model_probability: Number(clamp(modelProb, 0, 1).toFixed(4)),
    reason: `Keyword signal "${keyword}" adjusted baseline risk based on matched disaster context.`,
  };
}

function keywordJitter(text) {
  let hash = 0;
  for (let i = 0; i < text.length; i++) {
    hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
  }
  return (hash % 11) - 5; // -5..+5
}

function deriveSeverityFromScore(score) {
  if (score >= 80) return "Severe";
  if (score >= 60) return "Moderate";
  return "Minor";
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function clampInt(value, min, max) {
  return Math.trunc(clamp(value, min, max));
}

function loadSimpleEnvFile(filePath) {
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const lines = raw.split(/\r?\n/);
    const out = {};
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const idx = trimmed.indexOf("=");
      if (idx <= 0) continue;
      const key = trimmed.slice(0, idx).trim();
      const value = trimmed.slice(idx + 1).trim();
      if (key) out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

function buildUsersAdminPageHtml() {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Users Admin</title>
    <style>
      body { font-family: Arial, sans-serif; margin: 24px; background: #f7fafc; color: #0f172a; }
      .box { background: #fff; border: 1px solid #dbe4ee; border-radius: 12px; padding: 16px; }
      h1 { margin: 0 0 10px; }
      .meta { color: #475569; margin-bottom: 14px; }
      table { width: 100%; border-collapse: collapse; font-size: 14px; }
      th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid #e2e8f0; vertical-align: top; }
      th { background: #f8fafc; }
      .muted { color: #64748b; }
      .err { color: #b91c1c; font-weight: 600; }
      .wrap { white-space: pre-wrap; word-break: break-word; max-width: 260px; }
      button { padding: 8px 10px; border-radius: 8px; border: 1px solid #cbd5e1; background: #fff; cursor: pointer; }
    </style>
  </head>
  <body>
    <div class="box">
      <h1>Saved Users</h1>
      <div class="meta" id="meta">Loading...</div>
      <button id="refresh">Refresh</button>
      <p class="err" id="err"></p>
      <table>
        <thead>
          <tr>
            <th>Created</th>
            <th>Name</th>
            <th>Email</th>
            <th>Interledger Address</th>
            <th>Household</th>
            <th>Location</th>
            <th>Success Tx</th>
            <th>Active Member</th>
            <th>Action</th>
          </tr>
        </thead>
        <tbody id="rows"></tbody>
      </table>
    </div>

    <script>
      const rows = document.getElementById("rows");
      const meta = document.getElementById("meta");
      const err = document.getElementById("err");
      document.getElementById("refresh").addEventListener("click", loadUsers);

      async function loadUsers() {
        err.textContent = "";
        meta.textContent = "Loading...";
        rows.innerHTML = "";
        try {
          const res = await fetch("/api/users");
          const payload = await res.json();
          if (!res.ok || !payload.ok) throw new Error(payload.error || "Failed to load");

          meta.textContent = "Total entries: " + payload.count + " | Active members: " + (payload.activeCount ?? 0);
          if (!payload.data.length) {
            rows.innerHTML = '<tr><td colspan="9" class="muted">No users saved yet.</td></tr>';
            return;
          }

          for (const user of payload.data) {
            const tr = document.createElement("tr");
            const action = user.isActiveMember
              ? "Active"
              : "<button data-id='" + escapeHtml(user.id || "") + "' data-name='" + escapeHtml(user.name || "") + "' data-email='" + escapeHtml(user.email || "") + "' data-ilp='" + escapeHtml(user.interledgerAddress || "") + "' class='mark-success'>Mark Success</button>";
            tr.innerHTML =
              "<td>" + escapeHtml(user.createdAt || "") + "</td>" +
              "<td>" + escapeHtml(user.name || "") + "</td>" +
              "<td>" + escapeHtml(user.email || "") + "</td>" +
              "<td class='wrap'>" + escapeHtml(user.interledgerAddress || "") + "</td>" +
              "<td>" + escapeHtml(String(user.household?.size ?? "")) + " / deps " + escapeHtml(String(user.household?.dependents ?? "")) + "</td>" +
              "<td class='wrap'>" +
              escapeHtml([user.household?.address, user.household?.postalCode, user.household?.city, user.household?.state, user.household?.country].filter(Boolean).join(", ")) +
              "</td>" +
              "<td>" + escapeHtml(String(user.successfulTransactions ?? 0)) + "</td>" +
              "<td>" + (user.isActiveMember ? "YES" : "NO") + "</td>" +
              "<td>" + action + "</td>";
            rows.appendChild(tr);
          }

          document.querySelectorAll(".mark-success").forEach((button) => {
            button.addEventListener("click", () => markSuccess(button));
          });
        } catch (e) {
          meta.textContent = "Failed";
          err.textContent = e instanceof Error ? e.message : "Unknown error";
        }
      }

      async function markSuccess(button) {
        const payload = {
          userId: button.dataset.id || "",
          name: button.dataset.name || "",
          email: button.dataset.email || "",
          ilp: button.dataset.ilp || "",
          communityWallet: "${env.communityFundWalletAddress}",
          confirmationToken: "admin-" + (button.dataset.id || "") + "-" + Date.now(),
        };
        const res = await fetch("/api/transactions/confirm", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          err.textContent = data.error || "Failed to mark success";
          return;
        }
        loadUsers();
      }

      function escapeHtml(value) {
        return String(value)
          .replaceAll("&", "&amp;")
          .replaceAll("<", "&lt;")
          .replaceAll(">", "&gt;")
          .replaceAll('"', "&quot;")
          .replaceAll("'", "&#039;");
      }

      loadUsers();
    </script>
  </body>
</html>`;
}

function buildMembersAdminPageHtml() {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Active Members Admin</title>
    <style>
      body { font-family: Arial, sans-serif; margin: 24px; background: #f7fafc; color: #0f172a; }
      .box { background: #fff; border: 1px solid #dbe4ee; border-radius: 12px; padding: 16px; }
      h1 { margin: 0 0 10px; }
      .meta { color: #475569; margin-bottom: 14px; }
      table { width: 100%; border-collapse: collapse; font-size: 14px; }
      th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid #e2e8f0; vertical-align: top; }
      th { background: #f8fafc; }
      .muted { color: #64748b; }
      .err { color: #b91c1c; font-weight: 600; }
      .wrap { white-space: pre-wrap; word-break: break-word; max-width: 260px; }
      button { padding: 8px 10px; border-radius: 8px; border: 1px solid #cbd5e1; background: #fff; cursor: pointer; }
      a { color: #0369a1; text-decoration: none; }
    </style>
  </head>
  <body>
    <div class="box">
      <h1>Active Members (Counted)</h1>
      <div class="meta" id="meta">Loading...</div>
      <p><a href="/api/members" target="_blank" rel="noreferrer">View raw JSON</a></p>
      <button id="refresh">Refresh</button>
      <p class="err" id="err"></p>
      <table>
        <thead>
          <tr>
            <th>Name</th>
            <th>Email</th>
            <th>ILP</th>
            <th>Success Tx</th>
            <th>Latest Success</th>
            <th>Member Key</th>
          </tr>
        </thead>
        <tbody id="rows"></tbody>
      </table>
    </div>

    <script>
      const rows = document.getElementById("rows");
      const meta = document.getElementById("meta");
      const err = document.getElementById("err");
      document.getElementById("refresh").addEventListener("click", loadMembers);

      async function loadMembers() {
        err.textContent = "";
        meta.textContent = "Loading...";
        rows.innerHTML = "";
        try {
          const res = await fetch("/api/members");
          const payload = await res.json();
          if (!res.ok || !payload.ok) throw new Error(payload.error || "Failed to load");
          meta.textContent = "Active members counted: " + payload.count;
          if (!payload.data.length) {
            rows.innerHTML = '<tr><td colspan="6" class="muted">No successful members yet.</td></tr>';
            return;
          }
          for (const member of payload.data) {
            const tr = document.createElement("tr");
            tr.innerHTML =
              "<td>" + escapeHtml(member.name || "") + "</td>" +
              "<td>" + escapeHtml(member.email || "") + "</td>" +
              "<td class='wrap'>" + escapeHtml(member.ilp || "") + "</td>" +
              "<td>" + escapeHtml(String(member.successfulTransactions || 0)) + "</td>" +
              "<td>" + escapeHtml(member.latestSuccessAt || "") + "</td>" +
              "<td class='wrap'>" + escapeHtml(member.memberKey || "") + "</td>";
            rows.appendChild(tr);
          }
        } catch (e) {
          meta.textContent = "Failed";
          err.textContent = e instanceof Error ? e.message : "Unknown error";
        }
      }

      function escapeHtml(value) {
        return String(value)
          .replaceAll("&", "&amp;")
          .replaceAll("<", "&lt;")
          .replaceAll(">", "&gt;")
          .replaceAll('"', "&quot;")
          .replaceAll("'", "&#039;");
      }

      loadMembers();
    </script>
  </body>
</html>`;
}
