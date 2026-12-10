# Archived hand-curated dataset (2026-12)

The original 5 hand-added jackets (Gill OS2, Musto BR2, Zhik OFS600, Helly Hansen Pier 4.0, West Marine Third Reef) with their offers, reviews (sources), scores, photos, fit evidence and metadata, copied unchanged from `main` when the live catalog switched to automatically collected products (`scripts/collect/`).

- Not loaded by the live site.
- Still used by the tests that need rich example data (`tests/research.test.mjs`, `tests/assistant.test.mjs`) and by the browser tests: `DATA_DIR=data/archive/manual-2026-12 npm run dev`, then `npm run test:e2e`.
- Product photos for these records remain in `public/images/`.
- To restore: copy these files back into `data/`.
