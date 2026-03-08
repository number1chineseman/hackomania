export function generatePayoutLinks(members) {
  return members.map((member) => ({
    name: member.name,
    amount: Number(member.payout || 0),
    link:
      `https://wallet.interledger-test.dev/send?` +
      `receiver=${encodeURIComponent(String(member.wallet || ""))}&` +
      `amount=${encodeURIComponent(String(Number(member.payout || 0).toFixed(2)))}`,
  }));
}
