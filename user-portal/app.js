const form = document.getElementById("payment-form");
const confirmedScreen = document.getElementById("confirmed-screen");
const confirmedMessage = document.getElementById("confirmed-message");
const newPaymentBtn = document.getElementById("new-payment-btn");
const mainPanel = document.querySelector(".panel");

const WALLET_PAY_URL = "https://pay.interledger-test.dev/";
const API_BASE = "http://localhost:4175";
const FORCE_FAKE_COMMUNITY_DATA = true;
let communityState = null;

const tabButtons = [...document.querySelectorAll(".tab-btn")];
const tabScreens = [...document.querySelectorAll(".tab-screen")];
const communityStatus = document.getElementById("community-status");
const communityRisk = document.getElementById("community-risk");
const communityName = document.getElementById("community-name");
const communityLocation = document.getElementById("community-location");
const communityMembers = document.getElementById("community-members");
const communityActive = document.getElementById("community-active");
const communityFund = document.getElementById("community-fund");
const communityMyTotal = document.getElementById("community-my-total");
const communityMembership = document.getElementById("community-membership");
const communityJoinedAt = document.getElementById("community-joined-at");
const communityMinimum = document.getElementById("community-minimum");
const communityJoinLink = document.getElementById("community-join-link");
const communityNotifications = document.getElementById("community-notifications");
const communityNews = document.getElementById("community-news");
const communityRules = document.getElementById("community-rules");
const communityActivity = document.getElementById("community-activity");
const communityAid = document.getElementById("community-aid");
const communityMembersPublic = document.getElementById("community-members-public");
const communityClaims = document.getElementById("community-claims");
const communityMemberSelect = document.getElementById("communityMemberSelect");
const communityJoinForm = document.getElementById("community-join-form");
const communityContributeForm = document.getElementById("community-contribute-form");
const communityClaimForm = document.getElementById("community-claim-form");
const communityJoinName = document.getElementById("communityJoinName");
const communityAmount = document.getElementById("communityAmount");
const claimMemberName = document.getElementById("claimMemberName");
const claimReason = document.getElementById("claimReason");
const claimPrivate = document.getElementById("claimPrivate");
const claimAmount = document.getElementById("claimAmount");
const COMMUNITY_USER_KEY = "communityMemberName";
const FAKE_COMMUNITY_SCENARIOS = [
  {
    community: {
      name: "Eastside Flood Ready Circle",
      location: "Kota Bharu",
      disasterType: "flood",
      joinLink: "https://communityshield.local/join/eastside-flood-ready-circle",
      status: "Action Needed",
      supportStatus: "Community Action Recommended",
      membership: { joined: true, status: "Active Member", joinedAt: "2026-03-01T10:00:00.000Z" },
    },
    user: {
      name: "Aina",
      totalContributed: 46,
      contributionCount: 4,
      isActive: true,
      claims: [
        { id: "c1", reason: "Food assistance", amount: 25, status: "approved" },
      ],
    },
    contribution: {
      minimumContribution: 10,
      totalFund: 1240,
      activeContributors: 31,
      membersTotal: 44,
    },
    preparedness: {
      status: "High Risk",
      recommendation: "Community Action Recommended",
      updatedAt: "2026-03-08T01:20:00.000Z",
    },
    notifications: [
      { id: "n1", message: "Flood risk alert raised for your area." },
      { id: "n2", message: "Contribution drive is active this week." },
      { id: "n3", message: "2 public aid updates were posted today." },
    ],
    rules: {
      votingModel: "weighted",
      votingMechanisms: ["equal", "weighted", "hybrid", "quorum_supermajority"],
      minimumContribution: 10,
      participation: "Contribute monthly to remain active in the response group.",
      conduct: "Use support funds responsibly and verify urgent needs first.",
    },
    publicNews: [
      { id: "p1", title: "River level warning", summary: "Water levels crossed early-warning threshold." },
      { id: "p2", title: "Shelter prep update", summary: "Community centers confirmed standby capacity." },
    ],
    publicActivity: [
      { id: "a1", time: "2026-03-08T01:45:00.000Z", detail: "Community fund crossed SGD 1,200 milestone." },
      { id: "a2", time: "2026-03-08T00:12:00.000Z", detail: "8 new members joined the community response group." },
    ],
    publicAid: [
      { id: "d1", date: "2026-03-08T01:10:00.000Z", amount: 200, reason: "Emergency shelter supplies", status: "approved" },
      { id: "d2", date: "2026-03-07T18:20:00.000Z", amount: 120, reason: "Food assistance", status: "approved" },
    ],
    publicMembers: [
      { id: "m1", name: "Aina", totalContributed: 46, isActive: true },
      { id: "m2", name: "Khai", totalContributed: 55, isActive: true },
      { id: "m3", name: "Sara", totalContributed: 20, isActive: false },
    ],
  },
  {
    community: {
      name: "North Ridge Quake Prep Network",
      location: "Bandung",
      disasterType: "earthquake",
      joinLink: "https://communityshield.local/join/north-ridge-quake-prep-network",
      status: "Monitoring",
      supportStatus: "Monitor Situation",
      membership: { joined: true, status: "Joined - Pending Minimum Contribution", joinedAt: "2026-03-05T09:10:00.000Z" },
    },
    user: {
      name: "Rifqi",
      totalContributed: 6,
      contributionCount: 1,
      isActive: false,
      claims: [],
    },
    contribution: {
      minimumContribution: 8,
      totalFund: 680,
      activeContributors: 19,
      membersTotal: 33,
    },
    preparedness: {
      status: "Low/Moderate Risk",
      recommendation: "Monitor Situation",
      updatedAt: "2026-03-08T00:40:00.000Z",
    },
    notifications: [
      { id: "n4", message: "Current risk remains under monitoring." },
      { id: "n5", message: "Contribute at least SGD 8.00 to become active." },
    ],
    rules: {
      votingModel: "equal",
      votingMechanisms: ["equal", "weighted", "hybrid", "quorum_supermajority"],
      minimumContribution: 8,
      participation: "Minimum monthly contribution keeps member status active.",
      conduct: "Respectful participation in planning and updates.",
    },
    publicNews: [
      { id: "p3", title: "Preparedness drill", summary: "Community drill attendance increased this week." },
    ],
    publicActivity: [
      { id: "a3", time: "2026-03-07T22:00:00.000Z", detail: "Public rules updated for monthly contributions." },
    ],
    publicAid: [],
    publicMembers: [
      { id: "m4", name: "Rifqi", totalContributed: 6, isActive: false },
      { id: "m5", name: "Nadia", totalContributed: 22, isActive: true },
    ],
  },
];

form.addEventListener("submit", onSubmitContribution);
newPaymentBtn.addEventListener("click", () => {
  window.history.replaceState({}, "", window.location.pathname);
  confirmedScreen.classList.add("hidden");
  mainPanel.classList.remove("hidden");
});
tabButtons.forEach((button) => {
  button.addEventListener("click", () => openTab(button.dataset.tab));
});
if (communityJoinForm) {
  communityJoinForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void joinCommunity();
  });
}
if (communityContributeForm) {
  communityContributeForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void contributeCommunity();
  });
}
if (communityClaimForm) {
  communityClaimForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void submitClaim();
  });
}

async function onSubmitContribution(event) {
  event.preventDefault();

  const data = new FormData(form);
  const payload = {
    name: String(data.get("name") || "").trim(),
    email: String(data.get("email") || "").trim(),
    ilp: String(data.get("ilp") || "").trim(),
    householdSize: Number(data.get("householdSize") || 0),
    dependents: Number(data.get("dependents") || 0),
    address: String(data.get("address") || "").trim(),
    postalCode: String(data.get("postalCode") || "").trim(),
    city: String(data.get("city") || "").trim(),
    state: String(data.get("state") || "").trim(),
    country: String(data.get("country") || "").trim(),
    communityWallet: String(data.get("communityWallet") || "").trim(),
  };

  if (
    !payload.name ||
    !payload.email ||
    !payload.ilp ||
    payload.householdSize <= 0 ||
    payload.dependents < 0 ||
    !payload.address ||
    !payload.postalCode ||
    !payload.city ||
    !payload.state ||
    !payload.country
  ) {
    return;
  }

  const toStore = {
    ...payload,
    createdAt: new Date().toISOString(),
    confirmationToken:
      (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function")
        ? globalThis.crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(16).slice(2)}`,
  };

  try {
    const response = await fetch(`${API_BASE}/api/users`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const result = await response.json();
    if (!response.ok || !result.ok) {
      throw new Error(result.error || "Failed to save user");
    }
    toStore.userId = result.userId;
  } catch (error) {
    alert(`Could not save your details. ${error instanceof Error ? error.message : "Unknown error"}`);
    return;
  }

  sessionStorage.setItem(
    "pendingContribution",
    JSON.stringify(toStore)
  );

  window.location.href = WALLET_PAY_URL;
}

hydrateConfirmationScreen();
hydrateCommunityIdentity();
void loadCommunityDashboard();
setInterval(() => void loadCommunityDashboard(), 12000);

function openTab(targetId) {
  tabScreens.forEach((screen) => screen.classList.toggle("active", screen.id === targetId));
  tabButtons.forEach((button) => button.classList.toggle("active", button.dataset.tab === targetId));
}

function hydrateCommunityIdentity() {
  const savedName = getSelectedMemberName();
  if (!savedName) return;
  if (communityJoinName) communityJoinName.value = savedName;
  if (claimMemberName) claimMemberName.value = savedName;
}

function getSelectedMemberName() {
  const fromClaimInput = String(claimMemberName?.value || "").trim();
  if (fromClaimInput) return fromClaimInput;
  const fromJoinInput = String(communityJoinName?.value || "").trim();
  if (fromJoinInput) return fromJoinInput;
  return String(localStorage.getItem(COMMUNITY_USER_KEY) || "").trim();
}

function setSelectedMemberName(name) {
  const value = String(name || "").trim();
  if (!value) return;
  localStorage.setItem(COMMUNITY_USER_KEY, value);
  if (communityJoinName) communityJoinName.value = value;
  if (claimMemberName) claimMemberName.value = value;
}

function hydrateConfirmationScreen() {
  const params = new URLSearchParams(window.location.search);
  if (params.get("payment") !== "confirmed") {
    return;
  }

  const raw = sessionStorage.getItem("pendingContribution");
  if (!raw) {
    confirmedMessage.textContent = "Payment confirmed by wallet.";
  } else {
    try {
      const contribution = JSON.parse(raw);
      confirmedMessage.textContent =
        `Payment to ${contribution.communityWallet} was completed. ` +
        `Contributor: ${contribution.name}.`;
      void syncSuccessfulTransaction(contribution);
    } catch {
      confirmedMessage.textContent = "Payment confirmed by wallet.";
    }
  }

  mainPanel.classList.add("hidden");
  confirmedScreen.classList.remove("hidden");
}

async function syncSuccessfulTransaction(contribution) {
  if (contribution.synced === true) return;

  try {
    const response = await fetch(`${API_BASE}/api/transactions/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        userId: contribution.userId || "",
        name: contribution.name || "",
        email: contribution.email || "",
        ilp: contribution.ilp || "",
        communityWallet: contribution.communityWallet || "",
        confirmationToken: contribution.confirmationToken || "",
      }),
    });
    const payload = await response.json();
    if (!response.ok || !payload.ok) return;

    contribution.synced = true;
    contribution.transactionId = payload.transactionId || "";
    sessionStorage.setItem("pendingContribution", JSON.stringify(contribution));
  } catch {
    // Keep silent in prototype mode; retry on next confirmed refresh.
  }
}

async function loadCommunityDashboard() {
  if (FORCE_FAKE_COMMUNITY_DATA) {
    const fake = getFakePublicCommunityData();
    communityState = fake;
    renderCommunityDashboard(fake);
    return;
  }
  try {
    const selectedName = getSelectedMemberName();
    const query = selectedName ? `?memberName=${encodeURIComponent(selectedName)}` : "";
    const response = await fetch(`${API_BASE}/api/before-disaster/public${query}`);
    const payload = await response.json();
    if (!response.ok || !payload.ok || !payload.data) return;
    communityState = payload.data;
    renderCommunityDashboard(payload.data);
  } catch {
    // ignore in demo
  }
}

function getFakePublicCommunityData() {
  const storedName = getSelectedMemberName();
  const scenario = FAKE_COMMUNITY_SCENARIOS[Math.floor(Date.now() / 12_000) % FAKE_COMMUNITY_SCENARIOS.length];
  const clone = JSON.parse(JSON.stringify(scenario));
  if (storedName) {
    clone.user.name = storedName;
    clone.publicMembers[0].name = storedName;
    if (clone.community.membership?.joined !== true) {
      clone.community.membership = {
        joined: true,
        status: "Joined - Pending Minimum Contribution",
        joinedAt: new Date().toISOString(),
      };
    }
  }
  return clone;
}

async function joinCommunity() {
  const name = String(communityJoinName?.value || "").trim();
  if (!name) return;
  setSelectedMemberName(name);
  const updated = await postCommunity("/api/before-disaster/join", { name });
  if (updated && communityJoinName) communityJoinName.value = "";
}

async function contributeCommunity() {
  const memberId = String(communityMemberSelect?.value || "").trim();
  const amount = Number(communityAmount?.value || 0);
  if (!memberId || !(amount > 0)) return;
  await postCommunity("/api/before-disaster/contribute", { memberId, amount });
}

async function submitClaim() {
  const memberName = String(claimMemberName?.value || "").trim();
  const reason = String(claimReason?.value || "").trim();
  const privateDetails = String(claimPrivate?.value || "").trim();
  const amount = Number(claimAmount?.value || 0);
  if (!memberName || !reason || !(amount > 0)) return;
  setSelectedMemberName(memberName);
  const updated = await postCommunity("/api/before-disaster/claims", {
    memberName,
    reason,
    privateDetails,
    amount,
  });
  if (updated) {
    if (claimReason) claimReason.value = "";
    if (claimPrivate) claimPrivate.value = "";
  }
}

async function postCommunity(path, body) {
  if (FORCE_FAKE_COMMUNITY_DATA) {
    communityState = applyFakeCommunityMutation(communityState || getFakePublicCommunityData(), path, body);
    renderCommunityDashboard(communityState);
    return true;
  }
  try {
    const response = await fetch(`${API_BASE}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const payload = await response.json();
    if (!response.ok || !payload.ok) return null;
    await loadCommunityDashboard();
    return true;
  } catch {
    return null;
  }
}

function applyFakeCommunityMutation(state, path, body) {
  const next = JSON.parse(JSON.stringify(state));
  const now = new Date().toISOString();
  const me = getSelectedMemberName() || next.user?.name || "Demo User";

  if (path === "/api/before-disaster/join") {
    const name = String(body?.name || me).trim() || me;
    next.user.name = name;
    next.community.membership = {
      joined: true,
      status: "Joined - Pending Minimum Contribution",
      joinedAt: now,
    };
    if (!next.publicMembers.find((member) => member.name === name)) {
      next.publicMembers.unshift({
        id: `m-${Math.random().toString(16).slice(2, 8)}`,
        name,
        totalContributed: 0,
        isActive: false,
      });
      next.contribution.membersTotal += 1;
    }
    next.publicActivity.unshift({
      id: `a-${Math.random().toString(16).slice(2, 8)}`,
      time: now,
      detail: `${name} joined the community response group.`,
    });
  }

  if (path === "/api/before-disaster/contribute") {
    const amount = Number(body?.amount || 0);
    if (amount > 0) {
      next.user.totalContributed = Number(next.user.totalContributed || 0) + amount;
      next.user.contributionCount = Number(next.user.contributionCount || 0) + 1;
      next.contribution.totalFund = Number(next.contribution.totalFund || 0) + amount;
      const minimum = Number(next.contribution.minimumContribution || 0);
      if (next.user.totalContributed >= minimum) {
        next.user.isActive = true;
        next.community.membership.status = "Active Member";
      }
      const mine = next.publicMembers.find((member) => member.name === next.user.name);
      if (mine) {
        mine.totalContributed = Number(mine.totalContributed || 0) + amount;
        mine.isActive = next.user.isActive;
      }
      next.contribution.activeContributors = next.publicMembers.filter((member) => member.isActive).length;
      next.publicActivity.unshift({
        id: `a-${Math.random().toString(16).slice(2, 8)}`,
        time: now,
        detail: `${next.user.name} contributed SGD ${amount.toFixed(2)}.`,
      });
      next.notifications.unshift({
        id: `n-${Math.random().toString(16).slice(2, 8)}`,
        message: `Contribution received: SGD ${amount.toFixed(2)}.`,
      });
    }
  }

  if (path === "/api/before-disaster/claims") {
    const reason = String(body?.reason || "Support request").trim();
    const amount = Number(body?.amount || 0);
    next.user.claims.unshift({
      id: `c-${Math.random().toString(16).slice(2, 8)}`,
      reason,
      amount,
      status: "pending",
    });
    next.notifications.unshift({
      id: `n-${Math.random().toString(16).slice(2, 8)}`,
      message: "Private claim submitted. Admin review pending.",
    });
  }

  return next;
}

function renderCommunityDashboard(data) {
  const community = data.community || {};
  const user = data.user || {};
  const contribution = data.contribution || {};
  const preparedness = data.preparedness || {};
  const notifications = Array.isArray(data.notifications) ? data.notifications : [];
  const publicNews = Array.isArray(data.publicNews) ? data.publicNews : [];
  const rules = data.rules || {};
  const publicActivity = Array.isArray(data.publicActivity) ? data.publicActivity : [];
  const publicAid = Array.isArray(data.publicAid) ? data.publicAid : [];
  const publicMembers = Array.isArray(data.publicMembers) ? data.publicMembers : [];

  if (communityStatus) communityStatus.textContent = community.status || "Monitoring";
  if (communityRisk) communityRisk.textContent = community.supportStatus || preparedness.recommendation || "Monitor Situation";
  if (communityName) communityName.textContent = community.name || "-";
  if (communityLocation) communityLocation.textContent = community.location || "-";
  if (communityMembers) communityMembers.textContent = String(Number(contribution.membersTotal || 0));
  if (communityActive) communityActive.textContent = String(Number(contribution.activeContributors || 0));
  if (communityFund) communityFund.textContent = `SGD ${Number(contribution.totalFund || 0).toFixed(2)}`;
  if (communityMyTotal) communityMyTotal.textContent = `SGD ${Number(user.totalContributed || 0).toFixed(2)}`;
  if (communityMembership) communityMembership.textContent = community.membership?.status || "Not Joined";
  if (communityJoinedAt) communityJoinedAt.textContent = formatDateTime(community.membership?.joinedAt);
  if (communityMinimum) communityMinimum.textContent = `SGD ${Number(contribution.minimumContribution || 0).toFixed(2)}`;
  if (communityJoinLink) communityJoinLink.href = community.joinLink || "#";
  if (user.name) {
    setSelectedMemberName(user.name);
  }

  renderList(
    communityNotifications,
    notifications.map((item) => item.message),
    "No notifications yet."
  );
  renderList(
    communityRules,
    [
      `Voting Model: ${rules.votingModel || "-"}`,
      `Voting Mechanisms: ${Array.isArray(rules.votingMechanisms) && rules.votingMechanisms.length ? rules.votingMechanisms.join(", ") : "equal, weighted, hybrid, quorum_supermajority"}`,
      `Minimum Contribution: SGD ${Number(rules.minimumContribution || 0).toFixed(2)}`,
      rules.participation || "",
      rules.conduct || "",
    ].filter(Boolean),
    "No public rules."
  );
  renderList(
    communityNews,
    publicNews.map((item) => `${item.title}: ${item.summary}`),
    "No public news updates."
  );
  renderList(
    communityActivity,
    publicActivity.map((item) => `${formatDateTime(item.time)} - ${item.detail}`),
    "No public activity yet."
  );
  renderList(
    communityAid,
    publicAid.map((item) => `${formatDateTime(item.date)} - SGD ${Number(item.amount || 0).toFixed(2)} for ${item.reason} (${item.status})`),
    "No aid updates yet."
  );
  renderList(
    communityMembersPublic,
    publicMembers.map((item) => `${item.name} - SGD ${Number(item.totalContributed || 0).toFixed(2)} (${item.isActive ? "Active" : "Pending"})`),
    "No members yet."
  );
  renderList(
    communityClaims,
    (Array.isArray(user.claims) ? user.claims : []).map((item) => `${item.reason} - SGD ${Number(item.amount || 0).toFixed(2)} (${item.status})`),
    "No claims submitted by you."
  );

  if (communityMemberSelect) {
    communityMemberSelect.innerHTML = "";
    if (!publicMembers.length) {
      const option = document.createElement("option");
      option.value = "";
      option.textContent = "No members yet";
      communityMemberSelect.appendChild(option);
    } else {
      publicMembers.forEach((member) => {
        const option = document.createElement("option");
        option.value = member.id;
        option.textContent = `${member.name} (SGD ${Number(member.totalContributed || 0).toFixed(2)})`;
        communityMemberSelect.appendChild(option);
      });
      const selected = publicMembers.find((member) => member.name === user.name);
      if (selected) {
        communityMemberSelect.value = selected.id;
      }
    }
  }
}

function renderList(target, items, emptyText) {
  if (!target) return;
  target.innerHTML = "";
  const rows = Array.isArray(items) ? items.filter(Boolean) : [];
  if (!rows.length) {
    const li = document.createElement("li");
    li.textContent = emptyText;
    target.appendChild(li);
    return;
  }
  rows.slice(0, 10).forEach((text) => {
    const li = document.createElement("li");
    li.textContent = text;
    target.appendChild(li);
  });
}

function formatDateTime(value) {
  const date = new Date(value || "");
  if (Number.isNaN(date.getTime())) return "-";
  return date.toLocaleString();
}
