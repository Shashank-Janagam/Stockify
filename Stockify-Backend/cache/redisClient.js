import Redis from "ioredis";

function client(role) {
  const connection = new Redis(process.env.REDIS_URL, {
    enableOfflineQueue: false,
    autoResubscribe: false,
    maxRetriesPerRequest: 1,
    retryStrategy: attempt => Math.min(1000 * 2 ** Math.min(attempt, 5), 30000),
  });
  connection.on("ready", () => console.log("[Redis/" + role + "] ready"));
  connection.on("error", err => {
    // ReplyError.command.args may contain AUTH credentials.
    const reason = /max number of clients/i.test(err.message) ? "client limit reached"
      : /WRONGPASS|NOAUTH/i.test(err.message) ? "authentication failed" : "connection failed";
    console.error("[Redis/" + role + "] " + reason);
  });
  return connection;
}

const redis = client("commands");
let subscriber;
export function getSubscriber() {
  if (!subscriber) {
    subscriber = client("events");
  }
  return subscriber;
}

export default redis;
