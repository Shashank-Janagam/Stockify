import { getKafkaClient } from "../../kafka/index.js";

// One shared probe per backend process. Never wait on Kafka in a tick handler.
let pending;
let issue = "Checking Kafka and the paper order worker";
let checkedAt = 0;
let admin;

export function executionIssue() {
  if (Date.now() - checkedAt > 20000 && !issue) return "Paper order service health check expired";
  return issue;
}

export function checkExecution() {
  if (pending) return pending;
  pending = probe().finally(() => { pending = null; });
  return pending;
}

async function probe() {
  try {
    if (!admin) {
      admin = getKafkaClient().admin({retry:{retries:0}});
      await admin.connect();
    }
    const {groups} = await admin.describeGroups(["order-execution-service-group"]);
    issue = groups[0]?.state === "Stable" && groups[0]?.members?.length
      ? null : "Paper order worker is offline or rebalancing";
  } catch {
    issue = "Kafka unavailable or worker status could not be verified";
    await admin?.disconnect().catch(()=>{});
    admin = null;
  } finally {
    checkedAt = Date.now();
  }
}
