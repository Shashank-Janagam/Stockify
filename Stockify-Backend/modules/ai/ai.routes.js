import express from 'express';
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
    const pyRes = await fetch(`${AEGIS_PYTHON_URL}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json',
        ...(serviceKey ? { 'X-Aegis-Key': serviceKey } : {}) },
      redirect: 'error',
      body: JSON.stringify({
        messages: messages.map(m => ({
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
    if (thread_id && req.user?.uid && !temporary) {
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
          
          // Ensure we don't overwrite the title if it already exists
          const existing = await db.collection('aegis_conversations').findOne({ uid: req.user.uid, id: thread_id });
          const title = existing?.title || "New chat";

          await db.collection('aegis_conversations').updateOne(
              { uid: req.user.uid, id: thread_id },
              { $set: { 
                  uid: req.user.uid, 
                  id: thread_id, 
                  messages: finalMessages, 
                  updatedAt: new Date().toISOString(),
                  title: title
              } },
              { upsert: true }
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

/* GET /api/ai/aegis/conversations */
router.get('/aegis/conversations', requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const convs = await db.collection('aegis_conversations')
      .find({ uid: req.user.uid })
      .project({ id: 1, title: 1, updatedAt: 1, _id: 0 })
      .sort({ updatedAt: -1 })
      .limit(50)
      .toArray();
    res.json(convs);
  } catch (err) {
    console.error("Fetch conversations error:", err);
    res.status(500).json({ error: 'Failed to fetch conversations' });
  }
});

/* POST /api/ai/aegis/conversations — upsert */
router.post('/aegis/conversations', requireAuth, async (req, res) => {
  try {
    const { uid } = req.user;
    let { id, title, messages, isNew } = req.body;
    if (!id || !title) return res.status(400).json({ error: 'id and title are required' });

    const db = getDb();
    
    // Check if conversation already exists in DB
    const existing = await db.collection('aegis_conversations').findOne({ uid, id });
    const isActuallyNew = !existing;
    
    let generatedTitle = null;
    if (isActuallyNew && messages && messages.length > 0) {
      try {
        const firstUserMsg = messages.find(m => m.role === 'user' || m.role === 'user')?.content;
        if (firstUserMsg) {
          const apiKey = process.env.LLM_API_KEY || process.env.GROK_API_KEY;
          const baseUrl = process.env.LLM_BASE_URL || process.env.GROK_BASE_URL || "https://api.x.ai/v1";
          let modelName = process.env.LLM_MODEL || process.env.GROK_MODEL || "openai/gpt-oss-120b";
          
          // Auto-fix for Groq: if using Groq, 'openai/gpt-oss-120b' will fail. Use llama3-8b-8192 for fast title generation.
          if (baseUrl.includes('groq.com')) {
              modelName = "llama3-8b-8192";
          }
          
          if (apiKey) {
            const prompt = `Generate a very short, concise 3-5 word title for a financial chat starting with this query:\n\n"${firstUserMsg}"\n\nTitle (no quotes):`;
            const response = await fetch(`${baseUrl}/chat/completions`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Authorization": `Bearer ${apiKey}`
                },
                body: JSON.stringify({
                    model: modelName,
                    messages: [{ role: "user", content: prompt }],
                    temperature: 0.3,
                    max_tokens: 15
                })
            });
            if (response.ok) {
              const data = await response.json();
              const result = data.choices[0].message.content.trim().replace(/^["']|["']$/g, '');
              if (result) {
                generatedTitle = result;
                title = generatedTitle;
              }
            }
          }
        }
      } catch (e) {
        console.error("Title generation error:", e);
      }
    } else if (existing && existing.title) {
        // If frontend sends the sliced query due to stale React state, always preserve the existing title in the DB.
        title = existing.title;
    }

    const entry = { 
      uid, 
      id, 
      title, 
      messages: messages || [], 
      updatedAt: new Date().toISOString() 
    };
    
    await db.collection('aegis_conversations').updateOne(
      { uid, id },
      { $set: entry },
      { upsert: true }
    );
    res.json({ ok: true, generatedTitle });
  } catch (err) {
    console.error("Save conversation error:", err);
    res.status(500).json({ error: 'Failed to save conversation' });
  }
});

/* GET /api/ai/aegis/conversations/:id */
router.get('/aegis/conversations/:id', requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const conv = await db.collection('aegis_conversations').findOne(
      { uid: req.user.uid, id: req.params.id }, 
      { projection: { _id: 0 } }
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
    await db.collection('aegis_conversations').deleteOne({ uid: req.user.uid, id: req.params.id });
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
