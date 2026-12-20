import express from "express";
import crypto from "crypto";
import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} from "@simplewebauthn/server";
import admin from "../../Middleware/admin.js";
import requireAuth from "../../Middleware/requireAuth.js";
import { db } from "../../db/sql.js";
import redis from "../../cache/redisClient.js";

const router = express.Router();

const CHALLENGE_TTL_SECONDS = 300;
const RP_NAME = "PaperBull";

const DEFAULT_ALLOWED_ORIGINS = [
  "http://localhost:5173",
  "http://localhost:5174",
  "http://localhost:3000",
  "http://127.0.0.1:5173",
  "https://www.stockifyindia.app",
  "https://stockifyindia.app",
];

function getAllowedOrigins() {
  if (process.env.PASSKEY_ORIGINS) {
    return process.env.PASSKEY_ORIGINS.split(",")
      .map((o) => o.trim())
      .filter(Boolean);
  }
  return DEFAULT_ALLOWED_ORIGINS;
}

function getRpId(req) {
  if (process.env.PASSKEY_RP_ID) {
    return process.env.PASSKEY_RP_ID.trim();
  }
  const origin = req.headers.origin;
  if (origin) {
    try {
      const host = new URL(origin).hostname;
      if (host === "localhost" || host === "127.0.0.1") {
        return host;
      }
      if (host === "stockifyindia.app" || host.endsWith(".stockifyindia.app")) {
        return "stockifyindia.app";
      }
      return host;
    } catch {
      // fall through
    }
  }
  return req.hostname || "localhost";
}

function getOriginFromReq(req) {
  const allowed = getAllowedOrigins();
  const origin = req.headers.origin;
  if (origin && allowed.includes(origin)) {
    return origin;
  }
  return allowed;
}

async function getDbUserByUid(uid) {
  const res = await db.query(
    `SELECT id, uid, email, name FROM users WHERE uid = $1`,
    [uid]
  );
  return res.rows[0] || null;
}

async function consumeRedisChallenge(key) {
  const value = await redis.get(key);
  if (!value) return null;
  await redis.del(key);
  return value;
}

// ---------------------------------------------------------------------------
// GET /api/passkeys — List current user's registered passkeys
// ---------------------------------------------------------------------------
router.get("/", requireAuth, async (req, res) => {
  try {
    const user = await getDbUserByUid(req.user.uid);
    if (!user) return res.status(404).json({ error: "User not found" });

    const result = await db.query(
      `SELECT id, label, device_type, backed_up, transports, created_at, last_used_at
       FROM user_passkeys
       WHERE user_id = $1
       ORDER BY created_at DESC`,
      [user.id]
    );
    return res.json({ passkeys: result.rows });
  } catch (err) {
    console.error("[Passkey] List error:", err);
    return res.status(500).json({ error: "Failed to load passkeys" });
  }
});

// ---------------------------------------------------------------------------
// DELETE /api/passkeys/:id — Remove one of current user's passkeys
// ---------------------------------------------------------------------------
router.delete("/:id", requireAuth, async (req, res) => {
  try {
    const user = await getDbUserByUid(req.user.uid);
    if (!user) return res.status(404).json({ error: "User not found" });

    const passkeyId = req.params.id;
    const result = await db.query(
      `DELETE FROM user_passkeys WHERE id = $1 AND user_id = $2 RETURNING id`,
      [passkeyId, user.id]
    );
    if (result.rowCount === 0) {
      return res.status(404).json({ error: "Passkey not found" });
    }
    return res.json({ status: "deleted", id: passkeyId });
  } catch (err) {
    console.error("[Passkey] Delete error:", err);
    return res.status(500).json({ error: "Failed to delete passkey" });
  }
});

// ---------------------------------------------------------------------------
// POST /api/passkeys/register/options — Generate registration options
// ---------------------------------------------------------------------------
router.post("/register/options", requireAuth, async (req, res) => {
  try {
    const user = await getDbUserByUid(req.user.uid);
    if (!user) return res.status(404).json({ error: "User not found" });

    const existing = await db.query(
      `SELECT id, transports FROM user_passkeys WHERE user_id = $1`,
      [user.id]
    );

    const rpID = getRpId(req);
    const options = await generateRegistrationOptions({
      rpName: RP_NAME,
      rpID,
      userID: new TextEncoder().encode(String(user.id)),
      userName: user.email || user.uid,
      userDisplayName: user.name || user.email || "PaperBull User",
      attestationType: "none",
      excludeCredentials: existing.rows.map((row) => ({
        id: row.id,
        transports: Array.isArray(row.transports) ? row.transports : undefined,
      })),
      authenticatorSelection: {
        authenticatorAttachment: "platform",
        residentKey: "preferred",
        userVerification: "required",
      },
    });

    await redis.set(
      `passkey:reg:${user.uid}`,
      options.challenge,
      "EX",
      CHALLENGE_TTL_SECONDS
    );

    return res.json(options);
  } catch (err) {
    console.error("[Passkey] Register options error:", err);
    return res.status(500).json({ error: "Failed to generate registration options" });
  }
});

// ---------------------------------------------------------------------------
// POST /api/passkeys/register/verify — Verify & save new passkey
// ---------------------------------------------------------------------------
router.post("/register/verify", requireAuth, async (req, res) => {
  try {
    const user = await getDbUserByUid(req.user.uid);
    if (!user) return res.status(404).json({ error: "User not found" });

    const { response, label } = req.body || {};
    if (!response) {
      return res.status(400).json({ error: "Missing attestation response" });
    }

    const expectedChallenge = await consumeRedisChallenge(`passkey:reg:${user.uid}`);
    if (!expectedChallenge) {
      return res.status(400).json({ error: "Registration challenge expired. Please try again." });
    }

    const rpID = getRpId(req);
    const expectedOrigin = getOriginFromReq(req);

    const verification = await verifyRegistrationResponse({
      response,
      expectedChallenge,
      expectedOrigin,
      expectedRPID: rpID,
      requireUserVerification: true,
    });

    if (!verification.verified || !verification.registrationInfo) {
      return res.status(400).json({ error: "Passkey verification failed" });
    }

    const {
      credential,
      credentialDeviceType,
      credentialBackedUp,
    } = verification.registrationInfo;

    const credentialId = credential.id;
    const publicKeyBase64 = Buffer.from(credential.publicKey).toString("base64");
    const counter = credential.counter || 0;
    const transports = Array.isArray(response.response?.transports)
      ? response.response.transports
      : [];
    const safeLabel = (typeof label === "string" && label.trim())
      ? label.trim().slice(0, 120)
      : "Device Passkey";

    await db.query(
      `INSERT INTO user_passkeys
         (id, user_id, public_key, counter, device_type, backed_up, transports, label)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (id) DO NOTHING`,
      [
        credentialId,
        user.id,
        publicKeyBase64,
        counter,
        credentialDeviceType || "singleDevice",
        Boolean(credentialBackedUp),
        transports,
        safeLabel,
      ]
    );

    return res.json({
      verified: true,
      passkey: {
        id: credentialId,
        label: safeLabel,
        device_type: credentialDeviceType || "singleDevice",
        backed_up: Boolean(credentialBackedUp),
      },
    });
  } catch (err) {
    console.error("[Passkey] Register verify error:", err);
    return res.status(400).json({
      error: err.message || "Failed to verify passkey registration",
    });
  }
});

// ---------------------------------------------------------------------------
// POST /api/passkeys/login/options — Generate authentication options (public)
// ---------------------------------------------------------------------------
router.post("/login/options", async (req, res) => {
  try {
    const { email } = req.body || {};
    let allowCredentials = undefined;

    if (typeof email === "string" && email.trim()) {
      const userRes = await db.query(
        `SELECT u.id
         FROM users u
         WHERE LOWER(u.email) = LOWER($1)`,
        [email.trim()]
      );
      if (userRes.rows.length > 0) {
        const keysRes = await db.query(
          `SELECT id, transports FROM user_passkeys WHERE user_id = $1`,
          [userRes.rows[0].id]
        );
        if (keysRes.rows.length > 0) {
          allowCredentials = keysRes.rows.map((row) => ({
            id: row.id,
            transports: Array.isArray(row.transports) ? row.transports : undefined,
          }));
        }
      }
    }

    const rpID = getRpId(req);
    const options = await generateAuthenticationOptions({
      rpID,
      userVerification: "required",
      allowCredentials,
    });

    const challengeId = crypto.randomUUID();
    await redis.set(
      `passkey:auth:${challengeId}`,
      options.challenge,
      "EX",
      CHALLENGE_TTL_SECONDS
    );

    return res.json({ options, challengeId });
  } catch (err) {
    console.error("[Passkey] Login options error:", err);
    return res.status(500).json({ error: "Failed to generate login options" });
  }
});

// ---------------------------------------------------------------------------
// POST /api/passkeys/login/verify — Verify assertion & issue Firebase custom token
// ---------------------------------------------------------------------------
router.post("/login/verify", async (req, res) => {
  try {
    const { challengeId, response } = req.body || {};
    if (!challengeId || !response?.id) {
      return res.status(400).json({ error: "Missing challengeId or assertion response" });
    }

    const expectedChallenge = await consumeRedisChallenge(`passkey:auth:${challengeId}`);
    if (!expectedChallenge) {
      return res.status(400).json({ error: "Login challenge expired. Please try again." });
    }

    const keyRes = await db.query(
      `SELECT p.id, p.user_id, p.public_key, p.counter, p.transports,
              u.uid, u.email, u.name
       FROM user_passkeys p
       JOIN users u ON u.id = p.user_id
       WHERE p.id = $1`,
      [response.id]
    );

    if (keyRes.rows.length === 0) {
      return res.status(401).json({ error: "Passkey not recognized" });
    }

    const row = keyRes.rows[0];
    const rpID = getRpId(req);
    const expectedOrigin = getOriginFromReq(req);

    const verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge,
      expectedOrigin,
      expectedRPID: rpID,
      requireUserVerification: true,
      credential: {
        id: row.id,
        publicKey: new Uint8Array(Buffer.from(row.public_key, "base64")),
        counter: Number(row.counter) || 0,
        transports: Array.isArray(row.transports) ? row.transports : undefined,
      },
    });

    if (!verification.verified) {
      return res.status(401).json({ error: "Passkey verification failed" });
    }

    const newCounter = verification.authenticationInfo.newCounter;
    await db.query(
      `UPDATE user_passkeys
       SET counter = $1, last_used_at = NOW()
       WHERE id = $2`,
      [newCounter, row.id]
    );

    const customToken = await admin.auth().createCustomToken(row.uid);

    return res.json({
      verified: true,
      customToken,
      user: {
        uid: row.uid,
        email: row.email,
        name: row.name,
      },
    });
  } catch (err) {
    console.error("[Passkey] Login verify error:", err);
    return res.status(401).json({
      error: err.message || "Passkey authentication failed",
    });
  }
});

export default router;
