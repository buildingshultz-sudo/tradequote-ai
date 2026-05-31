'use strict';
// TradeQuote AI -- Express + Claude + free-trial/referral via shared trial.js.
// Reads ANTHROPIC_API_KEY from /root/solomon-v4/.env (shared) or a local .env.
require('dotenv').config({ path: '/root/solomon-v4/.env' });
require('dotenv').config();

const path = require('path');
const express = require('express');
const Database = require('better-sqlite3');
const Anthropic = require('@anthropic-ai/sdk').default || require('@anthropic-ai/sdk');
const trial = require('./trial');

const PORT  = parseInt(process.env.TRADEQUOTE_PORT || '4001', 10);
const MODEL = process.env.TQ_MODEL || 'claude-sonnet-4-6';
const VERSION = '0.2.0';
const APP_NAME = 'tradequote-ai';
const STARTED_AT = Date.now();
const DB_PATH = process.env.TQ_DB || path.join(__dirname, 'tradequote.db');
const FREE_CAP = 3;
const REFERRAL_BONUS_DAYS = 7;

if (!process.env.ANTHROPIC_API_KEY) {
  console.error('[FATAL] ANTHROPIC_API_KEY not set. Check /root/solomon-v4/.env');
  process.exit(1);
}
const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

// ── DB SETUP ─────────────────────────────────────────────────────────────
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
trial.setupTables(db);
console.log('[' + APP_NAME + '] DB ready at', DB_PATH);

const app = express();
app.set('trust proxy', true); // honor X-Forwarded-For if behind a reverse proxy
app.use(express.json({ limit: '64kb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.use(trial.sessionMiddleware(db));

app.get('/health', (req, res) => {
  let sessions = 0, waitlist = 0;
  try { sessions = db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n; } catch (_) {}
  try { waitlist = db.prepare('SELECT COUNT(*) AS n FROM waitlist').get().n; } catch (_) {}
  res.json({ ok: true, app: APP_NAME, version: VERSION, uptime: Math.round((Date.now() - STARTED_AT) / 1000), sessions, waitlist, free_cap: FREE_CAP });
});

// /me - lets the frontend bootstrap: shows current usage, ref_id, bonus state.
app.get('/me', (req, res) => {
  const gate = trial.checkTrial(req, FREE_CAP);
  res.json({
    ok: true,
    session_id: req.session.session_id,
    ref_id: req.session.ref_id,
    referral_link: trial.refLink(req),
    used: gate.used,
    cap: gate.cap,
    remaining: gate.remaining === Infinity ? 'unlimited' : gate.remaining,
    bonus_active: gate.isBonus,
    bonus_expires_at: gate.bonus_expires_at
  });
});

app.post('/quote', async (req, res) => {
  const job = (req.body && req.body.job_description || '').trim();
  if (!job) return res.status(400).json({ ok: false, error: 'job_description required (non-empty)' });
  if (job.length > 4000) return res.status(400).json({ ok: false, error: 'job_description too long (max 4000 chars)' });

  // ── Free trial gate ──
  const gate = trial.checkTrial(req, FREE_CAP);
  if (!gate.allowed) return res.status(402).json(trial.paywallPayload(req, FREE_CAP));

  const extras = {
    client_name:  req.body.client_name  || null,
    address:      req.body.address      || null,
    timeline:     req.body.timeline     || null,
    region:       req.body.region       || null
  };
  const system =
`You are TradeQuote AI, an estimator drafting a professional quote for a tradesman or small contractor. Voice: direct, blue-collar, fair, no fluff. Return ONLY a compact JSON object with this exact schema (no preamble, no markdown):

{
  "job_title": string,
  "summary": string,
  "scope_of_work": [string, ...],
  "exclusions": [string, ...],
  "line_items": [
    { "category": "labor"|"materials"|"equipment"|"other",
      "description": string,
      "qty": number,
      "unit": string,
      "unit_price_usd": number,
      "subtotal_usd": number }
  ],
  "subtotal_usd": number,
  "tax_pct": number,
  "tax_usd": number,
  "total_usd": number,
  "estimated_timeline": string,
  "validity_days": number,
  "notes_to_client": string,
  "assumptions": [string, ...]
}

If region or jurisdiction is unknown, use realistic US-average mid-range labor + material costs and note this in assumptions. Round to whole dollars on totals. Never invent permit fees you cannot verify.`;

  const userMsg = JSON.stringify({ job_description: job, ...extras });
  try {
    const t0 = Date.now();
    const resp = await anthropic.messages.create({
      model: MODEL,
      max_tokens: 2500,
      system,
      messages: [{ role: 'user', content: userMsg }]
    });
    const text = (resp.content.find(b => b.type === 'text') || {}).text || '';
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) return res.status(502).json({ ok: false, error: 'model did not return JSON', raw: text.slice(0, 400) });
    let quote;
    try { quote = JSON.parse(m[0]); }
    catch (e) { return res.status(502).json({ ok: false, error: 'JSON parse failed: ' + e.message, raw: m[0].slice(0, 400) }); }

    // ── Bookkeeping on success ──
    trial.incrementUsage(db, req.session.session_id);
    const refConv = trial.tryReferralConversion(db, req.session, req.body.ref_id, REFERRAL_BONUS_DAYS);
    // Re-read session so bonus/usage values surface in the response.
    req.session = db.prepare('SELECT * FROM sessions WHERE session_id = ?').get(req.session.session_id);
    const extrasOut = trial.successExtras(req, null, REFERRAL_BONUS_DAYS);

    return res.json({
      ok: true,
      app: APP_NAME,
      model: MODEL,
      duration_ms: Date.now() - t0,
      input_tokens: resp.usage && resp.usage.input_tokens,
      output_tokens: resp.usage && resp.usage.output_tokens,
      used: req.session.usage_count,
      cap: FREE_CAP,
      remaining: extrasOut.bonus_active ? 'unlimited' : Math.max(0, FREE_CAP - req.session.usage_count),
      ...extrasOut,
      referral_conversion: refConv,
      quote
    });
  } catch (err) {
    const detail = err.response && err.response.data || err.message || String(err);
    console.error('[POST /quote] error:', detail);
    return res.status(500).json({ ok: false, error: typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 400) });
  }
});

// POST /waitlist -- email capture from paywall card.
app.post('/waitlist', (req, res) => {
  const out = trial.waitlistInsert(db, req.session?.session_id, (req.body && req.body.email) || '', (req.body && req.body.note) || '');
  if (!out.ok) return res.status(400).json(out);
  return res.json({ ok: true, waitlist_id: out.waitlist_id, message: "You're on the list. We'll email when access opens." });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`[${APP_NAME}] v${VERSION} listening on 0.0.0.0:${PORT}  model=${MODEL}  db=${DB_PATH}  free_cap=${FREE_CAP}`);
});

process.on('unhandledRejection', (e) => console.error('[unhandledRejection]', e));
