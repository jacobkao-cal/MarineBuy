# Marine Buy: project rules (read before changing anything)

Sailing-jacket research and comparison site. Stack: static front end (public/) + small Express API (server/) + JSON data (data/). Optional real accounts via Supabase (email one-time code; see docs/backend-plan.md). No checkout yet, no used listings. An AI chat on My Likes recommends from recorded data only.

## Honesty rules (never break)
- Never invent sources, quotes, review counts, video IDs, prices, ratings or product claims. If unverified: price reads "Check price at retailer", specs read "Not provided", empty states stay honest.
- Never reset a "chk" (last checked) date to today automatically. Only set it when a price/source was actually read on that date. The collector (scripts/collect/) may set it because it records the real date it read the price; it only edits offer rows tagged "via": "auto:<source>" and never hand-written content. Never add a source that blocks automated reading, and never bypass bot protection.
- Do not infer verified ownership from a forum or Reddit post. One post is not consensus. Summarise sources in our own words; short quotes only.
- Label every source Exact model or RELATED MODEL (earlier version). Brand-hosted star ratings are shown but never scored.
- Image rights stay "unconfirmed" unless there is written permission or approved feed terms. Show "Product photo unavailable" + retailer link when there is no photo. No AI-generated jackets.
- Do not claim complete market coverage.

## Where things live
- data/products.json, offers.json: rows with "via": "auto:<source>" are written by the collector (scripts/collect/) every week; never hand-edit them. Rows without "via", and sources.json, images.json, videos.json, are curated content (kept separate on purpose). The original hand-curated dataset is archived in data/archive/manual-2026-12/ (used by tests).
- scripts/collect/normalize.mjs: turns brands' own spec wording into standard units and terms (fixed patterns only; never infer a value). Add a term there rather than in a reader.
- data/scoring.json: waterproof figures (WP) and our 1-5 readings per source (TONE). public/js/score.js: the formula. docs/rating-system.md: the method. Keep all three in step.
- public/js/app.js: UI and routing (hash URLs keep filters and comparison). public/css/styles.css: design tokens at the top.
- public/js/accounts.js: device-local profiles and onboarding; public/js/profile-hub.js: Profile Hub; public/js/gear.js: My gear (user-entered, per profile, browser only). Fit notes in My gear are personal records, never reviews or evidence.
- public/images/site/: lifestyle artwork only (not product photos); provenance and rights in docs/site-art.md.
- public/js/cloud.js: Supabase sign-in and sync (off when public/js/config.js is empty); public/js/cloud-map.js: browser <-> database row mapping. supabase/migrations/: schema + row-level security, tested offline by tests/db.test.mjs. Only the anon key may appear in public/; the service_role key never.
- server/index.js: API. server/validate.js: data checks.
- data/fit-evidence.json, data/size-charts.json: fit evidence and official size charts (used by the AI chat and the Gemini assistant). Size charts record their source URL and checked date; never add a size or measurement that a source does not state.
- public/js/chat.js + chat-engine.js: "Ask Marine Buy AI" chat on My Likes (right column). It calls POST /api/research-chat when the server has a Gemini key; otherwise (GitHub Pages) the on-device engine answers from recorded specs and prices only (tests/chat.test.mjs).
- server/assistant.js: retained Gemini endpoint (POST /api/research-chat), SYSTEM_INSTRUCTION, allowlist validation. The My Likes chat (public/js/chat.js) calls it only when the server reports a configured key; on GitHub Pages the chat uses the on-device engine. Do not host a public Gemini backend without an explicit request. GEMINI_API_KEY stays server-side in .env (never commit, never log, never send to the browser). Keep model output plain text; links only from stored records; only allowlisted UI actions.

## Workflow
1. Edit data or code. 2. `npm run validate`. 3. `npm run dev`, open http://localhost:3000 and check desktop + a 375px-wide window. 4. Report what was and was not verified.
