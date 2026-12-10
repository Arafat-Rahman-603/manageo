export function toCents(amount: number): number {
  return Math.round(amount * 100);
}

export function toDecimal(cents: number): number {
  return cents / 100;
}

export function calculateNewBalance(
  currentBalance: number,
  transactionAmount: number,
  type: "income" | "expense"
): number {
  const currentCents = toCents(currentBalance);
  const amountCents = toCents(transactionAmount);
  if (type === "income") {
    return toDecimal(currentCents + amountCents);
  }
  if (type === "expense") {
    return toDecimal(currentCents - amountCents);
  }
  return currentBalance;
}

export function calculateTransfer(
  sourceBalance: number,
  targetBalance: number,
  amount: number
): { newSource: number; newTarget: number } {
  const sourceCents = toCents(sourceBalance);
  const targetCents = toCents(targetBalance);
  const amountCents = toCents(amount);
  return {
    newSource: toDecimal(sourceCents - amountCents),
    newTarget: toDecimal(targetCents + amountCents),
  };
}

export function calculateNetWorth(assets: number[], liabilities: number[]): number {
  const totalAssetsCents = assets.reduce((sum, val) => sum + toCents(val), 0);
  const totalLiabilitiesCents = liabilities.reduce((sum, val) => sum + toCents(val), 0);
  return toDecimal(totalAssetsCents - totalLiabilitiesCents);
}
