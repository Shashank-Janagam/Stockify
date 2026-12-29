const VALID_EXECUTION_MODES = new Set(['confirm', 'autonomous']);
const VALID_RESPONSE_STYLES = new Set(['report', 'concise', 'detailed']);
const VALID_RISK_PROFILES = new Set(['conservative', 'moderate', 'aggressive']);

export const DEFAULT_AEGIS_PREFS = {
  executionMode: 'confirm',
  responseStyle: 'report',
  riskProfile: 'moderate',
  customInstructions: '',
};

function sanitizeAegis(input = {}, fallback = DEFAULT_AEGIS_PREFS) {
  return {
    executionMode: VALID_EXECUTION_MODES.has(input.executionMode)
      ? input.executionMode
      : fallback.executionMode,
    responseStyle: VALID_RESPONSE_STYLES.has(input.responseStyle)
      ? input.responseStyle
      : fallback.responseStyle,
    riskProfile: VALID_RISK_PROFILES.has(input.riskProfile)
      ? input.riskProfile
      : fallback.riskProfile,
    customInstructions:
      typeof input.customInstructions === 'string'
        ? input.customInstructions.slice(0, 2000)
        : fallback.customInstructions,
  };
}

export function registerAegisPreferences(router, requireAuth, getCollection) {
  router.get('/aegis/preferences', requireAuth, async (req, res) => {
    const uid = req.user?.uid;
    if (!uid) return res.status(401).json({ error: 'Unauthorized' });

    try {
      const col = getCollection();
      const doc = await col.findOne(
        { uid },
        { projection: { _id: 0, uid: 1, aegis: 1, updatedAt: 1 } }
      );
      return res.json({
        aegis: sanitizeAegis(doc?.aegis || {}),
        updatedAt: doc?.updatedAt || null,
      });
    } catch (err) {
      console.error('[AegisPreferences] GET failed:', err.message);
      return res.status(500).json({ error: 'Failed to load preferences' });
    }
  });

  router.put('/aegis/preferences', requireAuth, async (req, res) => {
    const uid = req.user?.uid;
    if (!uid) return res.status(401).json({ error: 'Unauthorized' });

    try {
      const col = getCollection();
      const existing = await col.findOne({ uid }, { projection: { _id: 0, aegis: 1 } });

      const nextAegis = req.body?.aegis
        ? sanitizeAegis(req.body.aegis, sanitizeAegis(existing?.aegis || {}))
        : sanitizeAegis(existing?.aegis || {});
      const updatedAt = new Date().toISOString();

      await col.updateOne(
        { uid },
        { $set: { uid, aegis: nextAegis, updatedAt } },
        { upsert: true }
      );

      return res.json({ aegis: nextAegis, updatedAt });
    } catch (err) {
      console.error('[AegisPreferences] PUT failed:', err.message);
      return res.status(500).json({ error: 'Failed to save preferences' });
    }
  });
}
