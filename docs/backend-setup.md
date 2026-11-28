# Backend setup (Supabase)

You do this once per Supabase project. With nothing configured, the site keeps working with device-only profiles.

## 1. Create the project
1. Sign in at https://supabase.com and click **New project**.
2. Name it `marinebuy`, pick the region closest to you, and save the database password in your password manager.
3. When the project is ready, open **Project Settings → API**. Copy:
   - the **Project URL**
   - the **anon / publishable** key
   - not the `service_role` key

## 2. Create the tables
Use either option.

**Option A, CLI:** run this from the repo root:
```bash
npx supabase login
npx supabase link --project-ref <your-project-ref>
npx supabase db push
```

**Option B, dashboard:** open **SQL Editor**. Paste and run each file in `supabase/migrations/` in name order.

## 3. Email sign-in: link (default) or code (optional)
The site handles both. With Supabase's free built-in mailer, templates **cannot be edited** ("Set up custom SMTP to edit templates"). New users then get a "Confirm signup" email and returning users a "Magic Link" email, and both contain a link. Opening that link returns to the site signed in, in any browser: the site sends `emailRedirectTo` = the page's own address, uses the implicit flow (`#access_token=`), and strips the token from the address bar right away. That address must be listed under **Authentication → URL Configuration → Redirect URLs**, for example `http://localhost:3017` and `https://<user>.github.io/MarineBuy`.

Optional, once custom SMTP is set up: switch to 6-digit codes, which work across devices.
1. Open **Authentication → Emails → Templates → Magic Link**.
2. Replace the body with something like:
   ```html
   <h2>Your MarineBuy sign-in code</h2>
   <p>Enter this code to sign in: <strong>{{ .Token }}</strong></p>
   <p>It expires in a few minutes. If you didn't ask for it, ignore this email.</p>
   ```
3. Do the same for the **Confirm signup** template. A brand-new email gets that template on its first sign-in, and if it only contains a link, new users get no code.
4. Confirm that **Authentication → Sign In / Providers → Email** is enabled.
5. For local testing, add `http://localhost:3000` under **Authentication → URL Configuration**. Add your GitHub Pages URL there too.

## 4. Point the site at the project
Put the URL and anon key in `public/js/config.js`. The anon key is meant to be public: row-level security protects every table. Never put the `service_role` key in the repo.

## 5. Check it
1. Run `npm start` and open http://localhost:3000/#/account.
2. Enter your email and type the code you receive.
3. Like a jacket.
4. In Supabase, open **Table Editor → likes**. Your row should be there.
5. Open the site in another browser, sign in with the same email, and check that the Like is there too.

Notes:
- Supabase's built-in email sender allows only a few emails per hour. For a class demo that's fine. Phase 4 adds custom SMTP.
- `npm test` includes `tests/db.test.mjs`, which checks the migrations and row-level security offline. No Supabase project is needed for that.
