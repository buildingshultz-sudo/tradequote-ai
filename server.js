'use strict';
// TradeQuote AI — Express + Claude. Contractor types job details, gets a quote.
// Reads ANTHROPIC_API_KEY from /root/solomon-v4/.env (shared) or a local .env.
require('dotenv').config({ path: '/root/solomon-v4/.env' });
require('dotenv').config(); // local .env overrides if present

const path = require('path');
const express = require('express');
const Anthropic = require('@anthropic-ai/sdk').default || require('@anthropic-ai/sdk');

const PORT  = parseInt(process.env.TRADEQUOTE_PORT || '4001', 10);
const MODEL = process.env.TQ_MODEL || 'claude-sonnet-4-6';
const VERSION = '0.1.0';
const APP_NAME = 'tradequote-ai';
const STARTED_AT = Date.now();

if (!process.env.ANTHROPIC_API_KEY) {
  console.error('[FATAL] ANTHROPIC_API_KEY not set. Check /root/solomon-v4/.env');
  process.exit(1);
}
const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

const app = express();
app.use(express.json({ limit: '64kb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/health', (req, res) => {
  res.json({ ok: true, app: APP_NAME, version: VERSION, uptime: Math.round((Date.now() - STARTED_AT) / 1000) });
});

app.post('/quote', async (req, res) => {
  const job = (req.body && req.body.job_description || '').trim();
  if (!job) return res.status(400).json({ ok: false, error: 'job_description required (non-empty)' });
  if (job.length > 4000) return res.status(400).json({ ok: false, error: 'job_description too long (max 4000 chars)' });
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
  "summary": string,                                  // 1-2 sentences
  "scope_of_work": [string, ...],                     // bullet list of what's included
  "exclusions": [string, ...],                        // bullet list of what's NOT included
  "line_items": [
    { "category": "labor"|"materials"|"equipment"|"other",
      "description": string,
      "qty": number,
      "unit": string,                                 // e.g. "hrs", "sq ft", "each"
      "unit_price_usd": number,
      "subtotal_usd": number }
  ],
  "subtotal_usd": number,                             // sum of line items
  "tax_pct": number,                                  // suggested tax %, 0 if unknown jurisdiction
  "tax_usd": number,
  "total_usd": number,
  "estimated_timeline": string,                       // e.g. "3-4 working days"
  "validity_days": number,                            // typically 30
  "notes_to_client": string,                          // 1-3 sentences, friendly
  "assumptions": [string, ...]                        // explicit assumptions made when info was missing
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
    return res.json({
      ok: true,
      app: APP_NAME,
      model: MODEL,
      duration_ms: Date.now() - t0,
      input_tokens: resp.usage && resp.usage.input_tokens,
      output_tokens: resp.usage && resp.usage.output_tokens,
      quote
    });
  } catch (err) {
    const detail = err.response && err.response.data || err.message || String(err);
    console.error('[POST /quote] error:', detail);
    return res.status(500).json({ ok: false, error: typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 400) });
  }
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`[${APP_NAME}] v${VERSION} listening on 0.0.0.0:${PORT}  model=${MODEL}`);
});

process.on('unhandledRejection', (e) => console.error('[unhandledRejection]', e));
