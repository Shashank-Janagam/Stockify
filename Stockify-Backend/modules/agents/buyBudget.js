export function buyBudget(agent, wallet, price, held = 0) {
  const allocation =
    { conservative: 0.1, moderate: 0.18, aggressive: 0.25 }[String(agent.riskTolerance).toLowerCase()] ??
    0.15;
  return Math.max(
    0,
    Math.min(
      wallet,
      Number(agent.cashBalance ?? agent.virtualCapital),
      Number(agent.virtualCapital) * allocation,
      (Number(agent.virtualCapital) * (agent.maxExposurePct ?? 35)) / 100 - held * price,
      agent.maxOrderAmount || Infinity,
    ),
  );
}
