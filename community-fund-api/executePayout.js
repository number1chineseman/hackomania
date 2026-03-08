import { createAuthenticatedClient } from "@interledger/open-payments";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import util from "node:util";

// Community fund wallet (sender)
const FUND_WALLET = process.env.FUND_WALLET || "https://ilp.interledger-test.dev/hack";
const KEY_ID = process.env.KEY_ID || "41a3db9e-3f52-46d4-ad37-00f2e3e8a4ed";
const PRIVATE_KEY_RAW = process.env.PRIVATE_KEY || "";
const PRIVATE_KEY = normalizePrivateKey(PRIVATE_KEY_RAW);

// Demo fallback members
const MEMBERS = [
  { name: "killer", wallet: "https://ilp.interledger-test.dev/c1b1df5f", payout: 40.0 },
  { name: "Mysql Ready", wallet: "https://ilp.interledger-test.dev/member2", payout: 25.0 },
  { name: "Test Save", wallet: "https://ilp.interledger-test.dev/member3", payout: 15.76 },
];

function normalizeWalletAddress(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  if (text.startsWith("https://")) return text;
  if (text.startsWith("$")) return `https://${text.slice(1)}`;
  return text;
}

function toMinorUnits(amount, scale = 2) {
  const num = Number(amount || 0);
  const factor = 10 ** scale;
  return String(Math.round(num * factor));
}

function requireAuthConfig() {
  if (!PRIVATE_KEY) {
    throw new Error("Missing PRIVATE_KEY in environment");
  }
  if (!KEY_ID) {
    throw new Error("Missing KEY_ID in environment");
  }
  if (!FUND_WALLET) {
    throw new Error("Missing FUND_WALLET in environment");
  }
}

function normalizePrivateKey(raw) {
  const text = String(raw || "").replace(/\\n/g, "\n").trim();
  if (!text) return "";
  if (text.includes("BEGIN PRIVATE KEY")) return text;
  return `-----BEGIN PRIVATE KEY-----\n${text}\n-----END PRIVATE KEY-----`;
}

function formatOpenPaymentsError(err) {
  if (!(err instanceof Error)) return "Unknown error";
  const anyErr = err;
  const parts = [err.message];

  const status = anyErr?.cause?.response?.status || anyErr?.response?.status;
  if (status) parts.push(`status=${status}`);

  const detail =
    anyErr?.cause?.response?.data?.detail ||
    anyErr?.response?.data?.detail ||
    anyErr?.cause?.response?.data?.error ||
    anyErr?.response?.data?.error;
  if (detail) parts.push(String(detail));

  return parts.join(" | ");
}

// ─── MAIN PAYOUT FUNCTION ─────────────────────────────
export async function executePayouts(members = MEMBERS) {
  requireAuthConfig();

  // SDK needs path to private key
  const keyPath = path.join(os.tmpdir(), "community-fund-private.key");
  fs.writeFileSync(keyPath, PRIVATE_KEY, "utf8");

  const senderWallet = normalizeWalletAddress(FUND_WALLET);

  // Step 1: Authenticated client with fund wallet keys
  const client = await createAuthenticatedClient({
    walletAddressUrl: senderWallet,
    keyId: KEY_ID,
    privateKey: keyPath,
  });
  const senderWalletAddress = await client.walletAddress.get({ url: senderWallet });

  const results = [];

  // Step 2: Loop members and send payout
  for (const member of members) {
    const memberWallet = normalizeWalletAddress(member.wallet);
    const payoutAmount = Number(member.payout || 0);

    try {
      if (!memberWallet) throw new Error("Missing member wallet address");
      if (!(payoutAmount > 0)) throw new Error("Payout must be greater than 0");

      console.log(`Sending SGD ${payoutAmount.toFixed(2)} to ${member.name}...`);

      const memberWalletAddress = await client.walletAddress.get({ url: memberWallet });

      // 2a: Request incoming-payment grant on receiver wallet
      const incomingGrant = await client.grant.request(
        { url: memberWalletAddress.authServer },
        {
          access_token: {
            access: [
              {
                type: "incoming-payment",
                actions: ["create", "read"],
              },
            ],
          },
        }
      );

      // 2b: Create incoming payment on member wallet
      const incomingPayment = await client.incomingPayment.create(
        {
          url: memberWalletAddress.resourceServer,
          accessToken: incomingGrant.access_token.value,
        },
        {
          walletAddress: memberWalletAddress.id,
          incomingAmount: {
            value: toMinorUnits(payoutAmount, 2),
            assetCode: "SGD",
            assetScale: 2,
          },
          metadata: {
            description: "CommunityShield disaster relief payout",
            recipient: member.name,
          },
          expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
        }
      );

      // 2c: Grant from sender wallet for outgoing payment
      const grant = await client.grant.request(
        { url: senderWalletAddress.authServer },
        {
          access_token: {
            access: [
              {
                type: "outgoing-payment",
                actions: ["create"],
                identifier: senderWalletAddress.id,
                limits: {
                  debitAmount: {
                    value: toMinorUnits(payoutAmount, 2),
                    assetCode: "SGD",
                    assetScale: 2,
                  },
                },
              },
            ],
          },
        }
      );

      // 2d: Send from fund wallet to member incoming payment
      const payment = await client.outgoingPayment.create(
        {
          url: senderWalletAddress.resourceServer,
          accessToken: grant.access_token.value,
        },
        {
          walletAddress: senderWalletAddress.id,
          receiver: incomingPayment.id,
          debitAmount: {
            value: toMinorUnits(payoutAmount, 2),
            assetCode: "SGD",
            assetScale: 2,
          },
          metadata: { recipient: member.name },
        }
      );

      results.push({
        member: member.name,
        amount: payoutAmount,
        status: "sent",
        paymentId: payment.id,
      });

      console.log(`Sent to ${member.name}: SGD ${payoutAmount.toFixed(2)}`);
    } catch (err) {
      const message = formatOpenPaymentsError(err);
      results.push({
        member: member.name,
        amount: payoutAmount,
        status: "failed",
        error: message,
      });
      console.error(`Failed for ${member.name}:`, message);
      console.error("OpenPayments error raw:", util.inspect(err, { depth: 6 }));
    }
  }

  return results;
}

export { MEMBERS };
