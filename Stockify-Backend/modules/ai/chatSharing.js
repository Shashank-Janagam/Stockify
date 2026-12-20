import { randomBytes } from "node:crypto";

// Interactive cards can contain account data. Publish only the surrounding prose.
// Scan balanced JSON, including nested objects, without evaluating model output.
function publicReply(text) {
  let result = "", offset = 0, start = 0, depth = 0, quoted = false, escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (!depth) {
      if (ch === "{") { start = i; depth = 1; }
      continue;
    }
    if (escaped) { escaped = false; continue; }
    if (quoted && ch === "\\") { escaped = true; continue; }
    if (ch === '"') { quoted = !quoted; continue; }
    if (quoted) continue;
    if (ch === "{") depth++;
    if (ch === "}" && --depth === 0 && /"status"\s*:/.test(text.slice(start, i + 1))) {
      result += text.slice(offset, start);
      offset = i + 1;
    }
  }
  if (depth && /"status"\s*:/.test(text.slice(start))) text = text.slice(0, start);
  return (result + text.slice(offset)).replace(/```(?:json)?\s*```/gi, "").trim();
}

function snapshot(chat) {
  const messages = [];
  for (const item of chat.messages || []) {
    if (item?.isStreaming || typeof item?.content !== "string") continue;
    if (item.role === "user") messages.push({ role: "user", content: item.content });
    if (item.role === "ai" || item.role === "assistant") {
      const content = publicReply(item.content);
      if (content || item.content) messages.push({ role: "ai", content: content || "[Interactive card omitted]" });
    }
  }
  return { title: chat.title || "AEGIS chat", messages };
}

export function registerChatSharing(router, requireAuth, conversations) {
  function verifiedOwner(req, res, next) {
    if (!res.locals.firebaseVerified || !req.user?.uid) return res.sendStatus(401);
    next();
  }

  router.get("/aegis/shared/:token", async (req, res) => {
    res.set("Cache-Control", "no-store");
    res.set("X-Robots-Tag", "noindex, nofollow");
    const token = req.params.token;
    if (!/^[A-Za-z0-9_-]{32}$/.test(token)) return res.sendStatus(404);
    try {
      const chat = await conversations().findOne({ shareToken: token }, { projection: { _id: 0, publicSnapshot: 1 } });
      if (!chat?.publicSnapshot) return res.sendStatus(404);
      res.json(chat.publicSnapshot);
    } catch (err) {
      console.error("Load shared chat error:", err);
      res.sendStatus(500);
    }
  });

  router.post("/aegis/conversations/:id/share", requireAuth, verifiedOwner, async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const chats = conversations();
      const owner = { uid: req.user.uid, id: req.params.id };
      const chat = await chats.findOne(owner, { projection: { title: 1, messages: 1, shareToken: 1 } });
      if (!chat) return res.sendStatus(404);
      if (chat.shareToken) return res.json({ token: chat.shareToken });
      const publicSnapshot = snapshot(chat);
      if (!publicSnapshot.messages.length) return res.sendStatus(400);
      const token = randomBytes(24).toString("base64url");
      // Concurrent requests must return the same link. Later chat edits leave this snapshot alone.
      const created = await chats.updateOne({ ...owner, shareToken: { $exists: false } },
        { $set: { shareToken: token, publicSnapshot } });
      if (created.matchedCount) return res.json({ token });
      const current = await chats.findOne(owner, { projection: { shareToken: 1 } });
      if (!current?.shareToken) return res.sendStatus(409);
      res.json({ token: current.shareToken });
    } catch (err) {
      console.error("Share chat error:", err);
      res.sendStatus(500);
    }
  });

  router.delete("/aegis/conversations/:id/share", requireAuth, verifiedOwner, async (req, res) => {
    try {
      const result = await conversations().updateOne({ uid: req.user.uid, id: req.params.id },
        { $unset: { shareToken: "", publicSnapshot: "" } });
      if (!result.matchedCount) return res.sendStatus(404);
      res.sendStatus(204);
    } catch (err) {
      console.error("Stop sharing error:", err);
      res.sendStatus(500);
    }
  });
}
