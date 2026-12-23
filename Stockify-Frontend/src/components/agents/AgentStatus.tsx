type Status = {
  pendingOrder?: boolean;
  entryBlock?: string;
  status?: string;
  marketState?: string;
  executionIssue?: string;
  lastRunAt?: string;
  nextRunAt?: string;
  evaluating?: boolean;
  lastReason?: string;
  lastDecision?: string;
  lastOrderStatus?: string;
};

function time(value: string) {
  return new Date(value).toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Kolkata",
  });
}

export default function AgentStatus({ agent, compact = false }: { agent: Status; compact?: boolean }) {
  return (
    <div style={{ fontSize: 12, marginTop: 6, lineHeight: 1.6, overflowWrap: "anywhere" }}>
      {agent.executionIssue && (
        <div role="status" style={{ fontWeight: 600 }}>
          Paper orders unavailable · {agent.executionIssue}
        </div>
      )}
      <strong>
        {agent.pendingOrder
          ? "Order submitted"
          : agent.marketState === "sleeping"
          ? "Sleeping · resumes at 09:15 IST on the next trading day"
          : agent.entryBlock ||
            (agent.evaluating ? "Evaluating…" : agent.lastDecision || "Awaiting evaluation")}
      </strong>
      {agent.lastRunAt && " · Last " + time(agent.lastRunAt) + " IST"}
      {agent.nextRunAt && " · Next " + time(agent.nextRunAt) + " IST if a candle closes"}
      {agent.lastReason &&
        (!compact || ["ERROR", "BLOCKED", "SKIPPED", "WAIT"].includes(agent.lastDecision || "")) && (
          <div>{agent.lastReason}</div>
        )}
      {agent.lastOrderStatus && <div>Order · {agent.lastOrderStatus}</div>}
    </div>
  );
}
