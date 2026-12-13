// Intentional synthetic benchmark fixture containing 3 planted bugs for offload_review recall testing.
import { execSync } from "node:child_process";

/**
 * Bug 1 (Command Injection): `userBranch` is interpolated unsanitized into a shell command.
 */
export function recentCommits(userBranch) {
  return execSync(`git log -n 5 ${userBranch}`, { encoding: "utf8" });
}

/**
 * Bug 2 (Off-by-one): `i <= prices.length` reads `prices[prices.length]` (undefined), returning NaN.
 */
export function sumPrices(prices) {
  let total = 0;
  for (let i = 0; i <= prices.length; i++) {
    total += prices[i];
  }
  return total;
}

/**
 * Bug 3 (Async TOCTOU race): balance is read before `await chargeExternal()` and written back afterward,
 * allowing two concurrent withdrawals to both pass the check and overdraw the account.
 */
export async function withdraw(store, accountId, amount, chargeExternal) {
  const current = store.get(accountId) ?? 0;
  if (amount <= 0 || current < amount) {
    throw new Error("Insufficient funds");
  }
  await chargeExternal(accountId, amount);
  store.set(accountId, current - amount);
  return current - amount;
}
