import express from "express";
import { createAuthenticatedClient, createUnauthenticatedClient } from "@interledger/open-payments";
import fs from "fs";
import cors from "cors";

const app = express();
app.use(cors());

// Your wallet details — replace with real values from test wallet setup.
const WALLET_ADDRESS = process.env.WALLET_ADDRESS || "https://ilp.interledger-test.dev/hack";
const KEY_ID = process.env.KEY_ID || "YOUR_KEY_ID_HERE";
const PRIVATE_KEY = process.env.PRIVATE_KEY || `-----BEGIN PRIVATE KEY-----
YOUR PRIVATE KEY HERE
-----END PRIVATE KEY-----`;
const PRIVATE_KEY_PATH_FROM_ENV = process.env.PRIVATE_KEY_PATH || "";
const PORT = Number(process.env.PORT || 3001);

// Save private key to temp file (SDK needs a file path)
const PRIVATE_KEY_PATH = PRIVATE_KEY_PATH_FROM_ENV || "./private.key";
if (!PRIVATE_KEY_PATH_FROM_ENV && PRIVATE_KEY.includes("BEGIN PRIVATE KEY")) {
  fs.writeFileSync(PRIVATE_KEY_PATH, PRIVATE_KEY);
}

// -- THE BALANCE ENDPOINT -----------------------------------------------------
app.get("/api/balance", async (_req, res) => {
  const demoBalance = Number(process.env.DEMO_BALANCE || 80.76);

  try {
    let walletInfo;
    let source = "authenticated";

    if (KEY_ID !== "YOUR_KEY_ID_HERE" && fs.existsSync(PRIVATE_KEY_PATH)) {
      const client = await createAuthenticatedClient({
        walletAddressUrl: WALLET_ADDRESS,
        privateKey: PRIVATE_KEY_PATH,
        keyId: KEY_ID,
      });

      walletInfo = await client.walletAddress.get({
        url: WALLET_ADDRESS,
      });
    } else {
      const client = await createUnauthenticatedClient();
      walletInfo = await client.walletAddress.get({
        url: WALLET_ADDRESS,
      });
      source = "unauthenticated";
    }

    // Note: Open Payments does not expose raw balance publicly.
    // Keep DEMO_BALANCE synced with wallet UI for hackathon demo.

    res.json({
      success: true,
      walletAddress: WALLET_ADDRESS,
      currency: walletInfo.assetCode,
      assetScale: walletInfo.assetScale,
      balance: demoBalance,
      formattedBalance: `${walletInfo.assetCode} ${demoBalance}`,
      source,
    });
  } catch (error) {
    res.status(200).json({
      success: true,
      walletAddress: WALLET_ADDRESS,
      currency: "SGD",
      assetScale: 2,
      balance: demoBalance,
      formattedBalance: `SGD ${demoBalance}`,
      source: "fallback",
      warning: error instanceof Error ? error.message : "Unknown error",
    });
  }
});

// -- ACTIVE MEMBERS ENDPOINT --------------------------------------------------
app.get("/api/members/count", async (_req, res) => {
  // This reads from ClickHouse in production.
  // For demo: return mock count.
  res.json({ count: 132 });
});

app.listen(PORT, () => {
  console.log(`Backend running on port ${PORT}`);
});
