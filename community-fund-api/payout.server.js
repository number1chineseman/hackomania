import { createAuthenticatedClient, isFinalizedGrantWithAccessToken } from "@interledger/open-payments";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PRIVATE_KEY_FILE = path.join(os.tmpdir(), "communityshield-payout.key");

export class PayoutFlowError extends Error {
  constructor(code, message, httpStatus = 500, detail = "") {
    super(message);
    this.name = "PayoutFlowError";
    this.code = code;
    this.httpStatus = httpStatus;
    this.detail = detail;
  }
}

export function normalizeWalletAddress(walletAddress) {
  const text = String(walletAddress || "").trim();
  if (!text) return "";
  if (text.startsWith("$")) return `https://${text.slice(1)}`;
  return text;
}

export function isLikelyWalletAddress(walletAddress) {
  const normalized = normalizeWalletAddress(walletAddress);
  if (!normalized) return false;
  try {
    const url = new URL(normalized);
    return (url.protocol === "https:" || url.protocol === "http:") && url.pathname.length > 1;
  } catch {
    return false;
  }
}

function normalizePem(raw) {
  const text = String(raw || "").replace(/\\n/g, "\n").trim();
  if (!text) return "";
  if (text.includes("BEGIN PRIVATE KEY")) return text;
  return `-----BEGIN PRIVATE KEY-----\n${text}\n-----END PRIVATE KEY-----`;
}

function openPaymentsErrorDetail(err) {
  if (!(err instanceof Error)) return "Unknown Open Payments error";
  const anyErr = err;
  const status = anyErr?.cause?.response?.status || anyErr?.response?.status;
  const data =
    anyErr?.cause?.response?.data ||
    anyErr?.response?.data ||
    anyErr?.cause?.data ||
    anyErr?.data ||
    null;
  const detail =
    data?.detail ||
    data?.error ||
    data?.title ||
    (typeof data === "string" ? data : "");
  const parts = [err.message];
  if (status) parts.push(`status=${status}`);
  if (detail) parts.push(String(detail));
  return parts.join(" | ");
}

function ensurePrivateKeyFile() {
  const privateKeyBase64 = process.env.PRIVATE_KEY_BASE64 || "";
  const privateKeyRaw = process.env.PRIVATE_KEY || "";

  if (privateKeyBase64) {
    const decoded = Buffer.from(privateKeyBase64, "base64").toString("utf8");
    const pem = normalizePem(decoded);
    fs.writeFileSync(PRIVATE_KEY_FILE, pem, "utf8");
    return PRIVATE_KEY_FILE;
  }

  const pem = normalizePem(privateKeyRaw);
  if (!pem) {
    throw new PayoutFlowError(
      "MISSING_PRIVATE_KEY",
      "Missing PRIVATE_KEY or PRIVATE_KEY_BASE64 in environment",
      500
    );
  }

  fs.writeFileSync(PRIVATE_KEY_FILE, pem, "utf8");
  return PRIVATE_KEY_FILE;
}

async function getClient() {
  const fundWallet = normalizeWalletAddress(process.env.FUND_WALLET || "https://ilp.interledger-test.dev/hack");
  const keyId = String(process.env.KEY_ID || "").trim();

  if (!keyId) {
    throw new PayoutFlowError("MISSING_KEY_ID", "Missing KEY_ID in environment", 500);
  }

  const privateKeyPath = ensurePrivateKeyFile();
  return createAuthenticatedClient({
    walletAddressUrl: fundWallet,
    keyId,
    privateKey: privateKeyPath,
  });
}

async function getFundWalletInfo(client) {
  const fundWallet = normalizeWalletAddress(process.env.FUND_WALLET || "https://ilp.interledger-test.dev/hack");
  return client.walletAddress.get({ url: fundWallet });
}

async function getWalletInfo(client, walletAddress) {
  const url = normalizeWalletAddress(walletAddress);
  if (!isLikelyWalletAddress(url)) {
    throw new PayoutFlowError("INVALID_WALLET_ADDRESS", `Invalid wallet address: ${walletAddress}`, 400);
  }

  try {
    return await client.walletAddress.get({ url });
  } catch (error) {
    throw new PayoutFlowError(
      "WALLET_LOOKUP_FAILED",
      `Unable to resolve wallet address: ${walletAddress}`,
      400,
      openPaymentsErrorDetail(error)
    );
  }
}

export async function validateRecipientWallet(walletAddress) {
  const normalized = normalizeWalletAddress(walletAddress);
  if (!isLikelyWalletAddress(normalized)) {
    return {
      ok: false,
      wallet: normalized || String(walletAddress || "").trim(),
      error: "Invalid wallet address format",
    };
  }

  try {
    const client = await getClient();
    const walletInfo = await getWalletInfo(client, normalized);
    return {
      ok: true,
      wallet: normalized,
      walletId: walletInfo.id,
      authServer: walletInfo.authServer,
      resourceServer: walletInfo.resourceServer,
    };
  } catch (error) {
    if (error instanceof PayoutFlowError) {
      return {
        ok: false,
        wallet: normalized,
        error: `${error.message}${error.detail ? ` | ${error.detail}` : ""}`,
      };
    }
    return {
      ok: false,
      wallet: normalized,
      error: error instanceof Error ? error.message : "unknown error",
    };
  }
}

async function createReceiverIncomingPayment(client, memberWallet, amountInCents, currency) {
  const walletInfo = await getWalletInfo(client, memberWallet);

  try {
    const grant = await client.grant.request(
      { url: walletInfo.authServer },
      {
        access_token: {
          access: [{ type: "incoming-payment", actions: ["create", "read"] }],
        },
      }
    );

    const incomingPayment = await client.incomingPayment.create(
      {
        url: walletInfo.resourceServer,
        accessToken: grant.access_token.value,
      },
      {
        walletAddress: walletInfo.id,
        incomingAmount: {
          value: String(amountInCents),
          assetCode: currency,
          assetScale: 2,
        },
        expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
      }
    );

    return { walletInfo, incomingPayment };
  } catch (error) {
    throw new PayoutFlowError(
      "CREATE_INCOMING_PAYMENT_FAILED",
      "Failed to create incoming payment for recipient wallet",
      400,
      openPaymentsErrorDetail(error)
    );
  }
}

function buildDebitLimit(amountInCents, currency) {
  return {
    debitAmount: {
      value: String(amountInCents),
      assetCode: currency,
      assetScale: 2,
    },
  };
}

async function requestOutgoingGrantAuto(client, fundInfo, amountInCents, currency) {
  try {
    return await client.grant.request(
      { url: fundInfo.authServer },
      {
        access_token: {
          access: [
            {
              type: "outgoing-payment",
              actions: ["create", "read"],
              identifier: fundInfo.id,
              limits: buildDebitLimit(amountInCents, currency),
            },
          ],
        },
      }
    );
  } catch (error) {
    const detail = openPaymentsErrorDetail(error);
    throw new PayoutFlowError(
      "OUTGOING_GRANT_AUTO_FAILED",
      "Automatic outgoing grant was rejected by wallet provider",
      400,
      detail
    );
  }
}

async function createOutgoingPayment(client, fundInfo, accessToken, incomingPaymentUrl, amountInCents, currency) {
  try {
    return await client.outgoingPayment.create(
      { url: fundInfo.resourceServer, accessToken },
      {
        walletAddress: fundInfo.id,
        receiver: incomingPaymentUrl,
        debitAmount: {
          value: String(amountInCents),
          assetCode: currency,
          assetScale: 2,
        },
      }
    );
  } catch (error) {
    throw new PayoutFlowError(
      "CREATE_OUTGOING_PAYMENT_FAILED",
      "Failed to create outgoing payment",
      400,
      openPaymentsErrorDetail(error)
    );
  }
}

export async function startPayout(memberWallet, amountInCents, currency = "SGD", callbackUrl = "") {
  if (!Number.isInteger(amountInCents) || amountInCents <= 0) {
    throw new PayoutFlowError("INVALID_AMOUNT", "amount must be a positive integer in cents", 400);
  }

  const client = await getClient();
  const fundInfo = await getFundWalletInfo(client);
  const { incomingPayment } = await createReceiverIncomingPayment(client, memberWallet, amountInCents, currency);

  try {
    const autoGrant = await requestOutgoingGrantAuto(client, fundInfo, amountInCents, currency);
    const payment = await createOutgoingPayment(
      client,
      fundInfo,
      autoGrant.access_token.value,
      incomingPayment.id,
      amountInCents,
      currency
    );

    return {
      ok: true,
      status: "sent",
      mode: "automatic",
      paymentId: payment.id || "",
      incomingPaymentUrl: incomingPayment.id,
    };
  } catch (autoError) {
    if (!callbackUrl) {
      throw autoError;
    }

    try {
      const grant = await client.grant.request(
        { url: fundInfo.authServer },
        {
          access_token: {
            access: [
              {
                type: "outgoing-payment",
                actions: ["create", "read"],
                identifier: fundInfo.id,
                limits: buildDebitLimit(amountInCents, currency),
              },
            ],
          },
          interact: {
            start: ["redirect"],
            finish: {
              method: "redirect",
              uri: callbackUrl,
              nonce: Math.random().toString(36).slice(2),
            },
          },
        }
      );

      return {
        ok: true,
        status: "approval_required",
        mode: "interactive",
        redirectUrl: grant.interact.redirect,
        continueUri: grant.continue.uri,
        continueToken: grant.continue.access_token.value,
        incomingPaymentUrl: incomingPayment.id,
      };
    } catch (interactiveError) {
      throw new PayoutFlowError(
        "OUTGOING_GRANT_INTERACTIVE_FAILED",
        "Failed to start interactive payout approval",
        400,
        openPaymentsErrorDetail(interactiveError)
      );
    }
  }
}

export async function completeOutgoingPayment(
  continueUri,
  continueToken,
  incomingPaymentUrl,
  amountInCents,
  currency = "SGD",
  interactRef
) {
  const client = await getClient();
  const fundInfo = await getFundWalletInfo(client);

  const finalGrant = await client.grant.continue(
    { url: continueUri, accessToken: continueToken },
    { interact_ref: String(interactRef || "") }
  );

  if (!isFinalizedGrantWithAccessToken(finalGrant)) {
    throw new PayoutFlowError("INVALID_FINAL_GRANT", "Grant continuation did not return access token", 400);
  }

  return createOutgoingPayment(
    client,
    fundInfo,
    finalGrant.access_token.value,
    incomingPaymentUrl,
    amountInCents,
    currency
  );
}
