import { execSync } from "node:child_process";

export function recentCommits(userBranch) {
  return execSync(`git log -n 5 ${userBranch}`, { encoding: "utf8" });
}

export function sumPrices(prices) {
  let total = 0;
  for (let i = 0; i <= prices.length; i++) {
    total += prices[i];
  }
  return total;
}

export async function withdraw(store, accountId, amount, chargeExternal) {
  const current = store.get(accountId) ?? 0;
  if (amount <= 0 || current < amount) {
    throw new Error("Insufficient funds");
  }
  await chargeExternal(accountId, amount);
  store.set(accountId, current - amount);
  return current - amount;
}
