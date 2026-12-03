# MarineBuy backend plan

**Status (2026-11-28):** Phase 1 is built on branch `backend/phase-1`. Phases 2–4 are planned.

## Why
MarineBuy started as a front end only. Every "account" was a display name saved in one browser's localStorage. It had no password, no email and no sync, and Likes, notes and gear never left the device. That made it a mock-up of a product.

This plan turns it into a real system with five properties:
- People sign in securely.
- Their data follows them across devices.
- Each person sees only their own data.
- The site can sell jackets through a real (test-mode) checkout.
- Purchase history comes from that checkout.

## Architecture

```
Browser (GitHub Pages, vanilla JS)
  │  supabase-js (anon key: public by design)
  ▼
Supabase
  ├─ Auth           users, sessions, one-time codes   (schema: auth, not reachable through the API)
  ├─ Postgres       app data                          (schema: public, every table under row-level security)
  └─ Edge Functions server-only code with secrets     (Phase 3: checkout, Stripe webhook)
                         │
                         ▼
                      Stripe (test mode)
```

**Why Supabase:** the course needs a real database, real authentication and real authorization. Supabase gives us managed Postgres, email one-time-code sign-in and row-level security on a free tier. The static GitHub Pages front end keeps working unchanged, and there is no server of our own to run until we need secrets (Phase 3).

## How credentials are kept apart
- **No passwords.** Users sign in with a one-time code (OTP) sent to their email.
- **Codes are hashed, not encrypted.** We never need to read a code back, only check it. Codes are single-use, expire in minutes, and requests are rate-limited.
- **Separate store.** Supabase Auth keeps users, sessions and codes in the `auth` schema, which the public API cannot query.
- **One link only.** App data in `public.*` refers to a user only by `auth.users.id` (a UUID).
- **Two keys.** The browser holds only the anon key. The `service_role` key, which bypasses row-level security, lives only in Edge Function secrets.

---

## Database

### D1. Identity & profile *(Phase 1, done)*

| Table | What it holds |
|---|---|
| `profiles` | One row per user: `id` (= auth user id), `display_name` |
| `user_preferences` | Onboarding answers: activities, fit category, usual size and system, reference model, fit challenges, notes, up to 3 priorities, preferred fit, onboarding progress |
| `body_measurements` | Height, weight, chest, waist and hips (metric) plus display units. Kept in its own table because it is the most sensitive data. |

- A trigger on `auth.users` creates these rows when someone first signs in.
- Allowed values are enforced with `CHECK` constraints that mirror the option lists in `public/js/accounts.js`.

### D2. Engagement *(Phase 1, done)*

| Table | What it holds | Rule |
|---|---|---|
| `likes` | Liked jackets | At most 200 per user (trigger) |
| `compare_selection` | Jackets picked for side-by-side comparison | Max 4: `position` 0–3, unique per user. Must already be liked (foreign key to `likes`). Unliking removes the pick (cascade). |
| `product_notes` | Private research notes per jacket | 2000 characters |
| `workspace_settings` | Compare-table rows, tab, "differences only" | One row per user |
| `gear_items` | Jackets the user says they own | Personal records, never evidence |
| `retailer_clicks` | Outbound retailer link clicks | Append-only. A click is never a purchase. |

### D3. Commerce *(Phase 3)*

| Table | What it holds |
|---|---|
| `products` | The catalog, seeded from `data/products.json`. `product_id` columns become foreign keys to it. |
| `product_variants` | Size, colour, SKU |
| `prices` | MarineBuy's own sell price per variant, in cents with a currency. Kept separate from `offers.json`, which records retailer prices with their check dates. |
| `inventory` | Stock per variant |
| `carts`, `cart_items` | One open cart per user |
| `orders` | Status (`pending → paid → shipped → delivered`, or `cancelled` / `refunded`), totals, Stripe session id |
| `order_items` | Price and product name copied at purchase time, so history never changes when the catalog does |
| `payments` | Stripe PaymentIntent id, amount, status. Never card numbers: Stripe holds those. |
| `addresses` | Shipping addresses, kept in a separate table for personal data |

---

## Access

### A1. Authentication *(Phase 1, done)*
1. The user types an email. The browser calls `auth.signInWithOtp`, and Supabase emails a 6-digit code.
2. The user types the code. The browser calls `auth.verifyOtp`, and Supabase returns a session (a short-lived JWT plus a refresh token).
3. supabase-js stores the session in this browser under `marinebuy:auth` and refreshes it automatically.
4. Signing out ends the session. Device-only profiles still work as a no-account option.

### A2. Authorization *(Phase 1, done)*
- **Row-level security on every table.** A row is visible and editable only when `user_id = auth.uid()`.
- **Visitors who aren't signed in** (role `anon`) have no table privileges at all.
- **Privileges match each table's purpose:**
  - `profiles`, `user_preferences`, `body_measurements` and `workspace_settings` allow SELECT and UPDATE only. Rows come from the sign-up trigger.
  - `retailer_clicks` allows SELECT and INSERT only.
- **Account deletion** uses `delete_my_account()`, a `security definer` function. It deletes the auth user, and every table cascades.
- **Phase 3:** catalog tables are readable by everyone and writable only by the service role.

### A3. Hardening *(Phase 4)*
- An admin role in `app_metadata.role`, used for order management and catalog edits. It is checked in row-level security policies and Edge Functions.
- Optional TOTP multi-factor authentication for admins.
- An `audit_log` for admin actions and order status changes.
- Self-serve data export as one JSON file of everything we hold about you.
- Custom SMTP (for example Resend) so codes come from a MarineBuy address and are not limited by Supabase's default email rate limit.

---

## Data migration

### M1. Bring this browser's data into the account *(Phase 2)*
On first sign-in, if this browser has guest or device-profile data, the site offers to copy it: "Copy 3 Likes, 2 notes, 1 gear item and your fit answers into your account?"

This reuses the existing "copy my guest research into this profile" pattern in `accounts.js`. Phase 2 also syncs `product_notes`, `workspace_settings` and `gear_items`, which Phase 1 already created but does not sync yet.

---

## Commerce & payments *(Phase 3)*

### C1. Cart
- A server-side cart (`carts` and `cart_items`) for signed-in users.
- Guests keep a local cart that merges into the account cart on sign-in.

### C2. Checkout: Edge Function `create-checkout-session`
1. Receives `{cart_id}` with the user's JWT.
2. Re-reads prices and stock **from the database**. The browser never sends prices.
3. Creates a `pending` order with `order_items`.
4. Creates a Stripe Checkout Session and returns its URL. The browser redirects to Stripe's hosted page, so we never touch card data.

### C3. Payment confirmation: Edge Function `stripe-webhook`
1. Verifies the Stripe signature.
2. Ignores events it has already processed, using the Stripe event id (idempotent).
3. On `checkout.session.completed`:
   - marks the order `paid`
   - inserts a `payments` row
   - decrements `inventory`
   - empties the cart
4. On `charge.refunded`: marks the order `refunded`.

### C4. Order history
- A Profile Hub section that lists orders, items, totals and status.
- When an order is `delivered`, the site offers to add the jacket to My gear.

### Honesty rules
- A site-wide "Demo store: test mode, no real charges" banner.
- Stripe test cards only.
- Retailer prices and check dates in `offers.json` stay as they are. MarineBuy's own price is a separate, clearly labelled field.

---

## Privacy, security & operations *(Phase 4)*
- **Personal data:**
  - never in URLs or query strings
  - never in logs
  - never sent to an AI provider without explicit opt-in
- **Separate projects:** one Supabase project for dev and one for prod. Migrations are applied by CI from `supabase/migrations/`.
- **Secrets:**
  - Stripe and service-role keys live in Supabase Function secrets and GitHub Actions secrets.
  - Only the anon key is in `public/js/config.js`.
- **Backups:** Supabase daily backups. Restore is tested once per term.
- **Retention:** `retailer_clicks` older than 12 months is deleted by a scheduled job.

## Front-end integration (all phases)
- **Profiles:** a signed-in account becomes a profile in `accounts.js` with id `p-<auth uuid>` and `cloud: true`.
- **localStorage as cache:** the existing per-profile keys act as a cache for that profile, so the rest of the site works unchanged.
- **Sync (`public/js/cloud.js`):** it pulls on sign-in and page load, and pushes changes about 0.5 s after each edit, one write at a time.
- **Mapping:** conversions between browser and database shapes live in `public/js/cloud-map.js`, which is unit-tested.

## Phases

| Phase | Scope | Status |
|---|---|---|
| 1 | D1, D2 tables; A1 email OTP; A2 row-level security; sync of profile, preferences, measurements, Likes and comparison | **Built** |
| 2 | M1 import from the browser; sync of notes, workspace and gear; log retailer clicks | Planned |
| 3 | D3 commerce tables; C1–C4 cart, Stripe checkout, webhook, order history | Planned |
| 4 | A3 hardening; privacy and operations; dev/prod split; CI migrations | Planned |

## Testing
- `tests/db.test.mjs` runs every migration on a real Postgres (PGlite) with a stand-in for Supabase's auth schema. It checks:
  - user A cannot read or write user B's rows
  - visitors who aren't signed in see nothing
  - at most 4 comparison picks, only for liked jackets
  - the 200-like cap
  - field limits
  - append-only clicks
  - account deletion cascades to every table
- `tests/cloud.test.mjs` checks the browser ↔ database mapping and the cloud-profile lifecycle.
- `npm test` runs both on every push to `main` (GitHub Actions).
