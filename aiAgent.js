const ORACLE_API_BASE = "http://localhost:4175";

export async function runDisasterAgent(keyword) {
  const response = await fetch(`${ORACLE_API_BASE}/api/oracle/scan`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ keyword }),
  });

  const payload = await response.json();
  if (!response.ok || !payload.ok) {
    throw new Error(payload.error || payload.detail || "Oracle scan failed");
  }

  return payload.data;
}
