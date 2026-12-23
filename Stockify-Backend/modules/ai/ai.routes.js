import express from 'express';
import { registerChatSharing } from './chatSharing.js';
import { registerAegisPreferences } from './aegisPreferences.js';
import requireAuth from '../../Middleware/requireAuth.js';

const router = express.Router();

/* ═══════════════════════════════════════════════════════════
   AEGIS CHAT  —  proxy to Python LangGraph server
   POST /api/ai/aegis/chat  →  http://localhost:5050/chat  (SSE)
═══════════════════════════════════════════════════════════ */

const AEGIS_PYTHON_URL = process.env.AEGIS_PYTHON_URL || 'http://127.0.0.1:5050';

/* POST /api/ai/aegis/chat */
router.post('/aegis/chat', requireAuth, async (req, res) => {
  const { messages, thread_id, mode, displayName, preferences, model, temporary } = req.body;
  const firebaseUid = req.user?.uid || req.user?.id || null; 
  const serviceKey = process.env.AEGIS_CHAT_KEY;
  if (serviceKey && (!res.locals.firebaseVerified || !req.user?.uid)) {
    return res.sendStatus(401);
  }

  if (!messages || !Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ error: 'messages array is required' });
  }

  // Set SSE headers immediately
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  const send = (data) => res.write(`data: ${JSON.stringify(data)}\n\n`);

  try {
    let aegisUid = firebaseUid; // Default to the currently logged in user's Firebase UID

    // Proxy request to Python Aegis server
    // Forward only the credential that passed Firebase verification.
    const tradingAuth = {};
    if (res.locals.firebaseMethod === 'session') {
      tradingAuth.Cookie = 'session=' + encodeURIComponent(req.cookies.session);
    } else if (res.locals.firebaseMethod === 'bearer') {
      tradingAuth.Authorization = req.headers.authorization;
    }
    const pyRes = await fetch(`${AEGIS_PYTHON_URL}/chat`, {
      method: 'POST',
      headers: { ...tradingAuth, 'Content-Type': 'application/json',
        ...(serviceKey ? { 'X-Aegis-Key': serviceKey } : {}) },
      redirect: 'error',
      body: JSON.stringify({
        messages: messages.map(m => ({
          id: typeof m.id === 'string' ? m.id : undefined,
          role: m.role === 'ai' ? 'assistant' : m.role,
          content: m.content
        })),
        thread_id: thread_id || undefined,
        uid: aegisUid, // ← forward internal serial user ID
        displayName: displayName,
        preferences: preferences,
        mode: mode || "deep",
        model: model || undefined,
      }),
    });

    if (!pyRes.ok) {
      const errText = await pyRes.text();
      send({ type: 'error', text: `Aegis Python server error ${pyRes.status}: ${errText}` });
      return res.end();
    }

    let aiFullContent = "";
    const decoder = new TextDecoder("utf-8");

    // Pipe the SSE stream from Python server → browser
    for await (const chunk of pyRes.body) {
      res.write(chunk);
      
      const decoded = decoder.decode(chunk, { stream: true });
      const lines = decoded.split('\n');
      for (const line of lines) {
        if (line.trim().startsWith('data: ')) {
          try {
            const data = JSON.parse(line.trim().slice(6));
            if (data.type === 'token' && data.text) {
              aiFullContent += data.text;
            }
          } catch (e) {
            // ignore partial json
          }
        }
      }
    }

    res.end();

    // Auto-save the complete conversation to MongoDB on the backend (skip for temporary/ephemeral chats)
    if (thread_id && req.user?.uid && !temporary && !req.body.clientSavesHistory) {
       try {
          const { getDb } = await import('../../db/mongo.js');
          const db = getDb();
          
          // req.body.messages already contains the user's latest message
          const finalMessages = [...messages, { 
             id: Date.now().toString(), 
             role: 'assistant', 
             content: aiFullContent,
             model: model || undefined,
             time: new Date().toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }) 
          }];
          
          const existing = await db.collection('aegis_conversations').findOne({ uid: req.user.uid, id: thread_id });
          if (existing?.locked) return;

          await db.collection('aegis_conversations').updateOne(
              { uid: req.user.uid, id: thread_id, locked: { $ne: true } },
              { $setOnInsert: { title: "New chat" }, $set: {
                  uid: req.user.uid, 
                  id: thread_id, 
                  messages: finalMessages, 
                  updatedAt: new Date().toISOString()
              } },
              { upsert: !existing }
          );
       } catch (dbErr) {
          console.error("Failed to auto-save to MongoDB", dbErr);
       }
    }

  } catch (err) {
    console.error('[AEGIS proxy error]', err.message);
    // Python server not running — give a clear message
    if (err.code === 'ECONNREFUSED' || err.message.includes('ECONNREFUSED')) {
      send({ type: 'error', text: '⚠️ Aegis Python service is offline. Please start it with: uvicorn server:app --port 5050 (in the Aegis/ directory).' });
    } else {
      send({ type: 'error', text: err.message });
    }
    res.end();
  }
});

import { getDb } from '../../db/mongo.js';

/* ─────────────────────────────────────────────
   AEGIS CONVERSATIONS  (MongoDB Persistent Store)
───────────────────────────────────────────── */

import { generateTitle, isPreview, topicTitle } from "./chatTitle.js";

const metadata = { id: 1, title: 1, updatedAt: 1, pinned: 1, archived: 1, locked: 1, project: 1, _id: 0 };

registerChatSharing(router, requireAuth, () => getDb().collection('aegis_conversations'));
registerAegisPreferences(router, requireAuth, () => getDb().collection('aegis_preferences'));

router.get('/aegis/conversations', requireAuth, async (req, res) => {
  try {
    const chats = await getDb().collection("aegis_conversations")
      .find({ uid: req.user.uid })
      .project({ ...metadata, titleSource: 1, shareToken: 1, messages: { $slice: 1 } })
      .sort({ updatedAt: -1 }).toArray();
    res.json(chats.map(({ messages, titleSource, shareToken, ...chat }) => {
      const question = messages?.[0]?.content || "";
      if (!titleSource && isPreview(chat.title, question)) chat.title = topicTitle(question);
      return { ...chat, shared: !!shareToken };
    }));
  } catch (err) {
    console.error("Fetch conversations error:", err);
    res.status(500).json({ error: "Failed to fetch conversations" });
  }
});

router.post('/aegis/conversations', requireAuth, async (req, res) => {
  try {
    const { id, messages } = req.body;
    if (typeof id !== "string" || !id || !Array.isArray(messages)) return res.sendStatus(400);
    const chats = getDb().collection("aegis_conversations");
    const owner = { uid: req.user.uid, id };
    const question = messages.find(m => m.role === "user")?.content;
    if (typeof question !== "string") return res.sendStatus(400);
    const existing = await chats.findOne(owner, { projection: { title: 1, titleSource: 1, locked: 1 } });
    if (existing?.locked) return res.sendStatus(423);
    await chats.updateOne({ ...owner, locked: { $ne: true } }, {
      $set: { messages, updatedAt: new Date().toISOString() },
      $setOnInsert: { title: topicTitle(question) },
    }, { upsert: !existing });
    if (!existing?.titleSource && isPreview(existing?.title, question)) {
      const title = await generateTitle(question);
      // A delayed title must never overwrite a manual rename or recreate a deleted chat.
      const saved = await chats.updateOne({ ...owner, titleSource: { $exists: false }, locked: { $ne: true } },
        { $set: { title, titleSource: "generated" } });
      if (saved.modifiedCount) return res.json({ ok: true, generatedTitle: title });
    }
    res.json({ ok: true });
  } catch (err) {
    console.error("Save conversation error:", err);
    res.status(500).json({ error: "Failed to save conversation" });
  }
});

router.patch('/aegis/conversations/:id', requireAuth, async (req, res) => {
  try {
    const { title, project, pinned, locked, archived } = req.body;
    const changes = {};
    if (title !== undefined) {
      if (typeof title !== "string" || !title.trim() || title.trim().length > 100) return res.sendStatus(400);
      changes.title = title.trim();
      changes.titleSource = "manual";
    }
    if (project !== undefined) {
      if (typeof project !== "string" || project.trim().length > 60) return res.sendStatus(400);
      changes.project = project.trim();
    }
    for (const [name, value] of Object.entries({ pinned, locked, archived })) {
      if (value === undefined) continue;
      if (typeof value !== "boolean") return res.sendStatus(400);
      changes[name] = value;
    }
    if (!Object.keys(changes).length) return res.sendStatus(400);
    const filter = { uid: req.user.uid, id: req.params.id };
    if (changes.title) filter.locked = { $ne: true };
    const result = await getDb().collection("aegis_conversations").updateOne(filter, { $set: changes });
    if (!result.matchedCount) return res.status(409).json({ error: "Chat unavailable or locked" });
    res.json({ ok: true });
  } catch (err) {
    console.error("Update conversation error:", err);
    res.sendStatus(500);
  }
});

/* GET /api/ai/aegis/conversations/:id */
router.get('/aegis/conversations/:id', requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const conv = await db.collection('aegis_conversations').findOne(
      { uid: req.user.uid, id: req.params.id }, 
      { projection: { ...metadata, messages: 1 } }
    );
    if (!conv) return res.status(404).json({ error: 'Not found' });
    res.json(conv);
  } catch (err) {
    console.error("Fetch conversation error:", err);
    res.status(500).json({ error: 'Failed to fetch conversation' });
  }
});

/* DELETE /api/ai/aegis/conversations/:id */
router.delete('/aegis/conversations/:id', requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const result = await db.collection('aegis_conversations').deleteOne({ uid: req.user.uid, id: req.params.id, locked: { $ne: true } });
    if (!result.deletedCount) return res.status(409).json({ error: "Chat unavailable or locked" });
    res.json({ ok: true });
  } catch (err) {
    console.error("Delete conversation error:", err);
    res.status(500).json({ error: 'Failed to delete conversation' });
  }
});

/* ═══════════════════════════════════════════════════════════
   AEGIS ALERT  —  Internal Alert with Default LLM
   POST /api/ai/aegis/alert
   Connects alert creation directly with Aegis Sentinel and default LLM
═══════════════════════════════════════════════════════════ */
router.post('/aegis/alert', async (req, res) => {
  const { prompt, symbol, symbols, current_price, model } = req.body;
  const uid = req.user?.uid || req.user?.id || req.body.uid || null;

  if (!prompt || typeof prompt !== 'string') {
    return res.status(400).json({ error: 'prompt is required' });
  }

  const defaultModel = model || process.env.AEGIS_MODEL || "gemini-3.5-flash-lite";

  // 1. Try forwarding to Aegis Python server
  try {
    const pyRes = await fetch(`${AEGIS_PYTHON_URL}/alert`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt,
        symbol: symbol || (symbols && symbols[0]) || undefined,
        symbols: symbols || (symbol ? [symbol] : []),
        current_price: current_price || undefined,
        uid: uid,
        model: defaultModel,
      }),
      signal: AbortSignal.timeout(12000),
    });

    if (pyRes.ok) {
      const data = await pyRes.json();
      return res.json(data);
    }
  } catch (err) {
    console.warn('[Aegis Alert] Aegis Python server /alert unavailable, using backend fallback:', err.message);
  }

  // 2. Fallback: Parse with Node backend LLM (Gemini or Groq)
  try {
    const cleanSym = (symbol || (symbols && symbols[0]) || 'STOCK').toUpperCase().replace(/\.NS$/, '').replace(/\.BO$/, '');
    const price = Number(current_price) || 1000;

    let parsedResult = null;
    const systemPrompt = `You are Aegis Sentinel, the AI risk engine for Indian stocks.
Analyze the user alert prompt for stock ${cleanSym} (current price ₹${price}).
Output ONLY valid JSON matching this schema:
{
  "summary": "Short human description of alert",
  "name": "${cleanSym} Alert",
  "preset": "drop_pct" | "gain_pct" | "price_below" | "price_above" | "rsi_oversold" | "rsi_overbought" | "daily_move",
  "threshold_pct": number,
  "target_price": number or null,
  "comparison": "<=" or ">=" or null
}`;

    if (process.env.GEMINI_API_KEY) {
      try {
        const geminiRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${process.env.GEMINI_API_KEY}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: `${systemPrompt}\n\nPrompt: "${prompt}"` }] }],
            generationConfig: { responseMimeType: "application/json", temperature: 0.1 }
          }),
          signal: AbortSignal.timeout(3500)
        });
        if (geminiRes.ok) {
          const gData = await geminiRes.json();
          const aiResponseText = gData?.candidates?.[0]?.content?.parts?.[0]?.text || "";
          if (aiResponseText) parsedResult = JSON.parse(aiResponseText);
        }
      } catch (_) {}
    } else if (process.env.GROK_API_KEY) {
      try {
        const groqRes = await fetch("https://api.groq.com/openai/v1/chat/completions", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${process.env.GROK_API_KEY}`
          },
          body: JSON.stringify({
            model: "llama-3.1-8b-instant",
            messages: [
              { role: "system", content: systemPrompt },
              { role: "user", content: prompt }
            ],
            response_format: { type: "json_object" },
            temperature: 0.1
          }),
          signal: AbortSignal.timeout(3500)
        });
        if (groqRes.ok) {
          const gData = await groqRes.json();
          const aiResponseText = gData?.choices?.[0]?.message?.content || "";
          if (aiResponseText) parsedResult = JSON.parse(aiResponseText);
        }
      } catch (_) {}
    }

    // 3. Register watcher with monitor service
    const MONITOR_URL = process.env.MONITOR_URL || 'http://localhost:8001';
    const targetSymbols = symbols && symbols.length > 0 ? symbols : [cleanSym];
    
    const watcherPayload = {
      basket_id: "custom",
      symbols: targetSymbols,
      preset: parsedResult?.preset || "daily_move",
      threshold_pct: parsedResult?.threshold_pct || 5.0,
      target_price: parsedResult?.target_price || undefined,
      prompt,
      name: parsedResult?.name || `Aegis · ${cleanSym}`,
      notify_inapp: true,
      notify_telegram: true,
      notify_whatsapp: false,
      notify_email: true,
      cooldown_sec: 300,
    };

    let watcherId = null;
    try {
      const isSingle = targetSymbols.length === 1;
      const monEndpoint = isSingle ? `${MONITOR_URL}/api/watchers/quick-rule` : `${MONITOR_URL}/api/watchers/bulk`;
      const monBody = isSingle
        ? {
            symbol: targetSymbols[0],
            rule_type: "prompt",
            prompt,
            name: watcherPayload.name,
            threshold_pct: watcherPayload.threshold_pct,
            target_price: watcherPayload.target_price,
            preset: watcherPayload.preset,
            notify_inapp: true,
            notify_telegram: true,
            notify_whatsapp: true,
            notify_email: true,
            user_id: uid,
            cooldown_sec: 300,
          }
        : watcherPayload;

      const monRes = await fetch(monEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(monBody),
        signal: AbortSignal.timeout(8000)
      });
      if (monRes.ok) {
        const monData = await monRes.json();
        watcherId = monData.watcher_id || monData.id;
      }
    } catch (_) {}

    return res.json({
      success: true,
      source: "aegis_backend_llm",
      model: defaultModel,
      summary: parsedResult?.summary || `Aegis Sentinel: ${cleanSym} condition active`,
      name: watcherPayload.name,
      preset: watcherPayload.preset,
      threshold_pct: watcherPayload.threshold_pct,
      target_price: watcherPayload.target_price,
      watcher_id: watcherId,
      message: `Aegis Alert active: ${parsedResult?.summary || prompt}`
    });
  } catch (backendErr) {
    console.error('[Aegis Alert] Backend fallback error:', backendErr);
    return res.status(500).json({ error: 'Failed to process alert with Aegis' });
  }
});

/* ═══════════════════════════════════════════════════════════
   WATCHER MANAGEMENT  —  List & Delete Active Alerts
   GET    /api/ai/aegis/watchers
   DELETE /api/ai/aegis/watchers/:id
═══════════════════════════════════════════════════════════ */
router.get('/aegis/watchers', async (req, res) => {
  const MONITOR_URL = process.env.MONITOR_URL || 'http://localhost:8001';
  const uid = req.user?.uid || req.user?.id || req.query.user_id || null;

  try {
    const [wRes, gRes] = await Promise.all([
      fetch(`${MONITOR_URL}/api/watchers/`, { signal: AbortSignal.timeout(4000) })
        .then(r => r.ok ? r.json() : { watchers: [] })
        .catch(() => ({ watchers: [] })),
      fetch(`${MONITOR_URL}/api/watchers/groups${uid ? `?user_id=${encodeURIComponent(uid)}` : ''}`, { signal: AbortSignal.timeout(4000) })
        .then(r => r.ok ? r.json() : { groups: [] })
        .catch(() => ({ groups: [] }))
    ]);

    let watchers = Array.isArray(wRes) ? wRes : (wRes.watchers || []);
    let groups = gRes.groups || [];

    if (uid) {
      watchers = watchers.filter(w => !w.user_id || w.user_id === uid || w.userId === uid);
    }

    res.json({ ok: true, watchers, groups });
  } catch (err) {
    console.error('[Aegis Watchers] Error listing watchers:', err.message);
    res.status(500).json({ error: 'Failed to list watchers', watchers: [], groups: [] });
  }
});

router.delete('/aegis/watchers/:id', async (req, res) => {
  const MONITOR_URL = process.env.MONITOR_URL || 'http://localhost:8001';
  const { id } = req.params;
  const isGroup = req.query.is_group === 'true' || id.startsWith('grp_');

  try {
    const url = isGroup
      ? `${MONITOR_URL}/api/watchers/groups/${encodeURIComponent(id)}`
      : `${MONITOR_URL}/api/watchers/${encodeURIComponent(id)}`;

    const delRes = await fetch(url, { method: 'DELETE', signal: AbortSignal.timeout(5000) });
    if (delRes.ok || delRes.status === 404) {
      return res.json({ ok: true, deleted_id: id });
    }
    const errText = await delRes.text();
    return res.status(delRes.status).json({ error: errText || 'Failed to delete watcher' });
  } catch (err) {
    console.error('[Aegis Watchers] Error deleting watcher:', err.message);
    return res.status(500).json({ error: err.message || 'Failed to connect to monitor service' });
  }
});

export default router;
