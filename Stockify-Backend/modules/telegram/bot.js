import TelegramBot from 'node-telegram-bot-api';
import { db } from '../../db/sql.js';

let bot;

export const initTelegramBot = () => {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  
  if (!token) {
    console.warn('TELEGRAM_BOT_TOKEN not found in .env, Telegram Bot will not start.');
    return;
  }

  const pollingDisabled =
    process.env.DISABLE_TELEGRAM_POLLING === 'true' ||
    (process.env.NODE_ENV !== 'production' && process.env.ENABLE_TELEGRAM_POLLING !== 'true');

  // Create the bot; only poll in production (or when explicitly enabled) to avoid 409 conflicts.
  // Outbound sendMessage notifications still work with polling: false.
  bot = new TelegramBot(token, { polling: !pollingDisabled });

  if (pollingDisabled) {
    console.log('Telegram Bot initialized without polling (set ENABLE_TELEGRAM_POLLING=true to poll locally).');
    return;
  }

  console.log('Telegram Bot started for PaperBull linking...');

  // Matches /start [uid]
  bot.onText(/\/start (.+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const uid = match[1]; 

    try {
      const client = await db.connect();
      
      // Update the user's telegram_chat_id in the database
      const res = await client.query(
        'UPDATE users SET telegram_chat_id = $1 WHERE uid = $2 RETURNING *',
        [chatId, uid]
      );
      
      client.release();

      if (res.rowCount > 0) {
        bot.sendMessage(chatId, '*Success!* Your Telegram account has been linked to your PaperBull profile.\n\nYou will now receive instant alerts here whenever your trades execute.', { parse_mode: 'Markdown' });
      } else {
        bot.sendMessage(chatId, 'Error: We could not find a PaperBull account associated with this link. Please try clicking the link from your Profile page again.');
      }
    } catch (err) {
      console.error('Error linking Telegram account:', err);
      bot.sendMessage(chatId, 'An error occurred while trying to link your account. Please contact support.');
    }
  });

  // Handle standard /start without parameters
  bot.onText(/^\/start$/, (msg) => {
    bot.sendMessage(msg.chat.id, 'Welcome to PaperBull!\n\nTo receive trade alerts here, please go to your PaperBull Profile and click **Link Telegram**.\n\nYou can also monitor any stock with:\n`/watch TCS below 3800`', { parse_mode: 'Markdown' });
  });

  const MONITOR_API_URL = process.env.MONITOR_API_URL || 'http://localhost:8001';

  // Handle /watch [symbol] [condition]
  bot.onText(/^\/watch(?:\s+([A-Za-z0-9_]+))?(?:\s+(.+))?$/, async (msg, match) => {
    const chatId = msg.chat.id;
    const rawSym = match[1];
    const condition = match[2];

    if (!rawSym || rawSym.toLowerCase() === 'help') {
      const helpMsg = 
        '*PaperBull Live Stock Watcher*\n\n' +
        'Set instant price alerts directly from Telegram:\n\n' +
        '- `/watch TCS below 3800` - Alert when TCS falls below ₹3,800\n' +
        '- `/watch INFY above 1500` - Alert when INFY climbs above ₹1,500\n' +
        '- `/watch RELIANCE drop 5%` - Alert if Reliance drops 5%\n' +
        '- `/watch TATAMOTORS` - Default ±3% volatility alert\n' +
        '- `/watching` - View active alerts\n' +
        '- `/unwatch TCS` - Remove alerts for a symbol';
      return bot.sendMessage(chatId, helpMsg, { parse_mode: 'Markdown' });
    }

    const symbol = rawSym.toUpperCase().replace(/\.NS$/, '');
    const promptText = condition ? `${symbol} ${condition}` : `${symbol} moves 3%`;

    try {
      const res = await fetch(`${MONITOR_API_URL}/api/watchers/quick-rule`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol,
          rule_type: condition ? 'prompt' : 'default',
          prompt: promptText,
          notify_telegram: true,
          notify_dashboard: true,
        }),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        return bot.sendMessage(chatId, `Failed to create watcher: ${err.detail || 'Service unavailable'}`);
      }

      const data = await res.json();
      const reply = 
        `*Alert Activated*\n\n` +
        `*Stock:* \`${symbol}\`\n` +
        `*Rule:* ${data.summary || data.name}\n` +
        `*Channel:* Telegram notifications enabled\n\n` +
        `_PaperBull is now monitoring live ticks for this condition._`;

      bot.sendMessage(chatId, reply, { parse_mode: 'Markdown' });
    } catch (err) {
      console.error('[TelegramBot] /watch error:', err.message);
      bot.sendMessage(chatId, 'Could not connect to the Monitor Service. Please ensure the monitor service is running.');
    }
  });

  // Handle /watching
  bot.onText(/^\/watching$/, async (msg) => {
    const chatId = msg.chat.id;
    try {
      const res = await fetch(`${MONITOR_API_URL}/api/watchers/`);
      const data = await res.json();
      const watchers = data.watchers || [];
      if (watchers.length === 0) {
        return bot.sendMessage(chatId, 'You have no active stock watchers.\nAdd one with `/watch TCS below 3800`', { parse_mode: 'Markdown' });
      }

      let text = `*Active Stock Watchers (${watchers.length})*\n\n`;
      watchers.forEach((w, idx) => {
        text += `${idx + 1}. \`${w.symbol}\`: ${w.watcher_id || 'Active'} (LTP: ₹${w.last_price || '—'})\n`;
      });
      bot.sendMessage(chatId, text, { parse_mode: 'Markdown' });
    } catch (err) {
      bot.sendMessage(chatId, 'Unable to query active watchers.');
    }
  });

  // Handle /unwatch [symbol]
  bot.onText(/^\/unwatch\s+([A-Za-z0-9_]+)$/, async (msg, match) => {
    const chatId = msg.chat.id;
    const symbol = match[1].toUpperCase().replace(/\.NS$/, '');
    try {
      const res = await fetch(`${MONITOR_API_URL}/api/watchers/for-symbol/${symbol}`);
      const data = await res.json();
      const list = data.watchers || [];
      if (list.length === 0) {
        return bot.sendMessage(chatId, `No active watchers found for \`${symbol}\`.`, { parse_mode: 'Markdown' });
      }

      let removedCount = 0;
      for (const w of list) {
        await fetch(`${MONITOR_API_URL}/api/watchers/${w.watcher_id}`, { method: 'DELETE' });
        removedCount++;
      }
      bot.sendMessage(chatId, `Removed ${removedCount} watcher(s) for \`${symbol}\`.`, { parse_mode: 'Markdown' });
    } catch (err) {
      bot.sendMessage(chatId, `Failed to remove watchers: ${err.message}`);
    }
  });

  // ── BULK MONITORING TELEGRAM COMMANDS ──────────────────────────────────────

  // 1. /watchlist [condition] (e.g. /watchlist alert 3% or /watchlist drop 5%)
  bot.onText(/^\/watchlist(?:\s+(.+))?$/, async (msg, match) => {
    const chatId = msg.chat.id;
    const rawCond = match[1] || 'alert 3%';
    const pctMatch = rawCond.match(/(\d+(?:\.\d+)?)\s*%/);
    const pct = pctMatch ? parseFloat(pctMatch[1]) : 3.0;
    const isDrop = /drop|fall|down/i.test(rawCond);

    try {
      const res = await fetch(`${MONITOR_API_URL}/api/watchers/bulk`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          basket_id: 'watchlist',
          preset: isDrop ? 'drop_pct' : 'daily_move',
          threshold_pct: pct,
          name: `My Watchlist · ${isDrop ? `Drop ≥ ${pct}%` : `Move ±${pct}%`}`,
          notify_telegram: true,
          telegram_chat_id: String(chatId),
        }),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        return bot.sendMessage(chatId, `Could not activate watchlist alerts: ${err.detail || 'Error'}`);
      }

      const data = await res.json();
      const count = data?.group?.symbols?.length || 0;
      bot.sendMessage(
        chatId,
        `*Watchlist Protection Active*\n\n` +
        `*Covered:* ${count} stocks\n` +
        `*Condition:* ${isDrop ? `Drop >= ${pct}%` : `Move +/-${pct}%`}\n` +
        `*Notifications:* Instant Telegram alerts enabled\n\n` +
        `_View all active groups with /groups_`,
        { parse_mode: 'Markdown' }
      );
    } catch (err) {
      console.error('[TelegramBot] /watchlist error:', err);
      bot.sendMessage(chatId, 'Failed to activate watchlist monitoring.');
    }
  });

  // 2. /holdings [condition] (e.g. /holdings alert drop 5%)
  bot.onText(/^\/holdings(?:\s+(.+))?$/, async (msg, match) => {
    const chatId = msg.chat.id;
    const rawCond = match[1] || 'drop 5%';
    const pctMatch = rawCond.match(/(\d+(?:\.\d+)?)\s*%/);
    const pct = pctMatch ? parseFloat(pctMatch[1]) : 5.0;

    try {
      const res = await fetch(`${MONITOR_API_URL}/api/watchers/bulk`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          basket_id: 'holdings',
          preset: 'drop_pct',
          threshold_pct: pct,
          name: `My Holdings Protection - Drop >= ${pct}%`,
          notify_telegram: true,
          telegram_chat_id: String(chatId),
        }),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        return bot.sendMessage(chatId, `Could not protect holdings: ${err.detail || 'Error'}`);
      }

      const data = await res.json();
      const count = data?.group?.symbols?.length || 0;
      bot.sendMessage(
        chatId,
        `*Portfolio Holdings Protected*\n\n` +
        `*Covered:* ${count} holdings\n` +
        `*Safety Trigger:* Drop >= ${pct}% in a day\n` +
        `*Channel:* Immediate Telegram alerts\n\n` +
        `_Manage or pause anytime with /groups_`,
        { parse_mode: 'Markdown' }
      );
    } catch (err) {
      console.error('[TelegramBot] /holdings error:', err);
      bot.sendMessage(chatId, 'Failed to activate portfolio protection.');
    }
  });

  // 3. /basket [name] [condition] (e.g. /basket banknifty volume or /basket it drop 4%)
  bot.onText(/^\/basket\s+([A-Za-z0-9_]+)(?:\s+(.+))?$/, async (msg, match) => {
    const chatId = msg.chat.id;
    const basketInput = match[1].toLowerCase();
    const condInput = match[2] || 'moves 3%';

    const isVol = /vol|volume|spike/i.test(condInput);
    const isDrop = /drop|fall|down/i.test(condInput);
    const isRsi = /rsi|oversold/i.test(condInput);
    const pctMatch = condInput.match(/(\d+(?:\.\d+)?)\s*%/);
    const pct = pctMatch ? parseFloat(pctMatch[1]) : 3.0;

    let preset = 'daily_move';
    if (isVol) preset = 'volume_spike';
    else if (isDrop) preset = 'drop_pct';
    else if (isRsi) preset = 'rsi_oversold';

    const basketMap = {
      bank: 'bank_nifty',
      banknifty: 'bank_nifty',
      banks: 'bank_nifty',
      nifty: 'nifty_50',
      nifty50: 'nifty_50',
      it: 'nifty_it',
      tech: 'nifty_it',
      pharma: 'nifty_pharma',
      auto: 'nifty_auto',
      energy: 'nifty_energy',
    };

    const targetBasket = basketMap[basketInput] || basketInput;

    try {
      const res = await fetch(`${MONITOR_API_URL}/api/watchers/bulk`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          basket_id: targetBasket,
          preset,
          threshold_pct: pct,
          notify_telegram: true,
          telegram_chat_id: String(chatId),
        }),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        return bot.sendMessage(chatId, `Basket setup failed: ${err.detail || 'Invalid basket'}`);
      }

      const data = await res.json();
      const count = data?.group?.symbols?.length || 0;
      bot.sendMessage(
        chatId,
        `*Basket Monitoring Activated*\n\n` +
        `*Basket:* \`${data?.group?.name || targetBasket}\`\n` +
        `*Stocks Count:* ${count}\n` +
        `*Rule:* ${preset.replace('_', ' ').toUpperCase()}` + (preset.includes('pct') ? ` (${pct}%)` : '') + `\n` +
        `*Notifications:* Telegram alerts active`,
        { parse_mode: 'Markdown' }
      );
    } catch (err) {
      console.error('[TelegramBot] /basket error:', err);
      bot.sendMessage(chatId, 'Failed to activate basket monitoring.');
    }
  });

  // 4. /groups — View all bulk groups
  bot.onText(/^\/groups$/, async (msg) => {
    const chatId = msg.chat.id;
    try {
      const res = await fetch(`${MONITOR_API_URL}/api/watchers/groups`);
      const data = await res.json();
      const groups = data.groups || [];

      if (groups.length === 0) {
        return bot.sendMessage(
          chatId,
          `*No active bulk monitoring groups.*\n\n` +
          `Create one:\n` +
          `- \`/watchlist alert 3%\`\n` +
          `- \`/holdings alert drop 5%\`\n` +
          `- \`/basket banknifty volume\``,
          { parse_mode: 'Markdown' }
        );
      }

      let reply = `*Active Bulk Alert Groups (${groups.length})*\n\n`;
      groups.forEach((g, idx) => {
        const state = g.active ? '[ON]' : '[PAUSED]';
        reply += `${idx + 1}. *${g.name}* ${state}\n`;
        reply += `   - Covered: ${g.symbols?.length || 0} stocks\n`;
        if (g.excluded_symbols?.length > 0) {
          reply += `   - Excluded: ${g.excluded_symbols.join(', ')}\n`;
        }
        if (g.triggers?.length > 0) {
          reply += `   - Latest: ${g.triggers[0].symbol} (${g.triggers[0].reason})\n`;
        }
        reply += '\n';
      });

      bot.sendMessage(chatId, reply, { parse_mode: 'Markdown' });
    } catch (err) {
      bot.sendMessage(chatId, 'Could not retrieve bulk groups.');
    }
  });
};
