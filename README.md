# MoneyLens: Marketing Site

Landing page and waitlist backend for **MoneyLens**, an app that reads your UPI spending and shows you where your money actually goes.

This repo holds only the marketing side: a static landing page that collects waitlist signups, plus a small Supabase backend that stores them together with ad-attribution data.

---

## Table of contents

1. [Architecture](#architecture)
2. [Repository layout](#repository-layout)
3. [How a signup works](#how-a-signup-works)
4. [Data collected](#data-collected)
5. [Security model](#security-model)
6. [Setup from scratch](#setup-from-scratch)
7. [Configuration reference](#configuration-reference)
8. [Running and testing locally](#running-and-testing-locally)
9. [Deploying](#deploying)
10. [Reading and exporting signups](#reading-and-exporting-signups)
11. [Running ads: attribution](#running-ads-attribution)
12. [Troubleshooting](#troubleshooting)
13. [Known limitations and roadmap](#known-limitations-and-roadmap)

---

## Architecture

```
 Browser (static page on Vercel)
   │  email + attribution + Turnstile token
   ▼
 Supabase Edge Function  /functions/v1/waitlist
   │  validates, checks bot signals, uses the service-role key
   ▼
 Postgres table  public.waitlist   (RLS on, no public policies)
```

| Piece | Tech | Notes |
|---|---|---|
| Frontend | Single static `index.html`, vanilla JS, no build step | Hosted on Vercel |
| Backend | Supabase Edge Function (Deno / TypeScript) | Only code that can write to the table |
| Database | Supabase Postgres | RLS enabled, browser has no direct access |
| Bot protection | Cloudflare Turnstile + honeypot + disposable-email blocklist | Checked server-side |
| Analytics hooks | `dataLayer` events, optional Microsoft Clarity | Clarity ID is empty by default |

The browser never talks to the database. It only calls the edge function, so no database key ships in the page.

## Repository layout

```
.
├── Landing-page/
│   └── index.html                  # the whole landing page (HTML + CSS + JS)
├── supabase/
│   ├── migrations/
│   │   └── 20261108000000_create_waitlist.sql   # waitlist table + RLS lockdown
│   └── functions/
│       └── waitlist/
│           └── index.ts            # signup endpoint
├── .gitignore
└── README.md
```

## How a signup works

1. A visitor lands on the page, possibly from an ad. On first load the page saves the ad parameters (`utm_*`, `gclid`, `fbclid`), the `document.referrer` and the landing URL to `sessionStorage`. They survive reloads and in-page navigation.
2. The visitor enters an email in the hero or footer form. A Turnstile widget runs in the background and produces a single-use token.
3. On submit the page `POST`s JSON to the edge function: email, form source (`hero` / `footer`), saved attribution, browser language, the honeypot field and the Turnstile token.
4. The function, in order:
   1. Handles CORS and, if configured, rejects origins not on the allowlist.
   2. Parses the JSON body.
   3. **Honeypot**: if the hidden `website` field is filled, returns `200 ok` and stores nothing, so bots get no signal.
   4. Validates and lowercases the email.
   5. Rejects known disposable-email domains (`400 disposable_email`).
   6. Verifies the Turnstile token with Cloudflare (`400 captcha_failed`).
   7. Inserts the row using the service-role key. A duplicate email is treated as success, so signup is idempotent and email addresses can't be enumerated.
5. The page shows a success or error message and resets the Turnstile widget, because tokens are single-use.

### API contract

`POST {SUPABASE_URL}/functions/v1/waitlist`, `Content-Type: application/json`

Request body (only `email` is required):

```json
{
  "email": "name@example.com",
  "source": "hero",
  "utm_source": "google",
  "utm_medium": "cpc",
  "utm_campaign": "launch",
  "utm_content": "ad1",
  "utm_term": "expense tracker",
  "gclid": "...",
  "fbclid": "...",
  "referrer": "https://google.com/",
  "landing_url": "https://site/?utm_source=google",
  "language": "en-IN",
  "website": "",
  "turnstile_token": "..."
}
```

| Status | Body | Meaning |
|---|---|---|
| 200 | `{"ok":true}` | Stored, duplicate, or honeypot hit |
| 400 | `{"error":"bad_json"}` | Body isn't valid JSON |
| 400 | `{"error":"invalid_email"}` | Missing or malformed email |
| 400 | `{"error":"disposable_email"}` | Temporary-email provider |
| 400 | `{"error":"captcha_failed"}` | Missing or invalid Turnstile token |
| 403 | `{"error":"forbidden"}` | Origin not in `ALLOWED_ORIGINS` |
| 405 | `{"error":"method_not_allowed"}` | Not POST/OPTIONS |
| 500 | `{"error":"server_error"}` | Insert failed (see function logs) |

All string fields are trimmed and length-capped server-side.

## Data collected

Table `public.waitlist`:

| Column | Source | Notes |
|---|---|---|
| `id` | DB | UUID primary key |
| `email` | form | Lowercased, unique (case-insensitive) |
| `source` | page | Which form: `hero` or `footer` |
| `utm_source`, `utm_medium`, `utm_campaign`, `utm_content`, `utm_term` | URL | From the first page load of the session |
| `gclid` | URL | Google Ads click ID |
| `fbclid` | URL | Meta Ads click ID |
| `referrer` | browser | Platform or site the visitor came from |
| `landing_url` | browser | Full first-load URL |
| `language` | browser | `navigator.language` |
| `user_agent` | request header | Device and browser |
| `country` | request header (`cf-ipcountry`) | Can be `null` if the header isn't forwarded; see [limitations](#known-limitations-and-roadmap) |
| `ip_hash` | server | SHA-256 of the IP. The raw IP is **never** stored |
| `created_at` | DB | UTC timestamp |

Because this is personal data (email + ad click IDs), the live site needs a privacy policy and a consent line near the form (GDPR / CCPA / India DPDP, depending on audience).

## Security model

- **No database key in the browser.** The page only knows the function URL and the Turnstile *site* key, both public by design.
- **Table is locked.** RLS is enabled with no policies, and `anon` / `authenticated` privileges are revoked. Only the function (service-role key) can write. Nobody can read the list from the web.
- **Service-role key stays server-side.** Supabase injects it into the function environment. Never put it in `index.html` or commit it.
- **Bot defences, layered:** Turnstile (verified server-side), a hidden honeypot field, disposable-email blocking, and CORS allowlisting.
- **No email enumeration.** Duplicate signups return the same success response.
- **Input hygiene.** Strict length caps, lowercased email, DB `CHECK` constraints on email format and length.
- **Privacy by design.** Only a hash of the IP is stored.

The function is deployed with JWT verification **off** (`--no-verify-jwt`) because it's a public endpoint. Abuse is controlled by Turnstile, the origin allowlist and the checks above, not by an API key.

## Setup from scratch

### Prerequisites

- Node.js (for `npx`) and the [Supabase CLI](https://supabase.com/docs/guides/cli) (`npx supabase` works without installing)
- A Supabase project
- A Cloudflare account (free) for Turnstile
- A Vercel account (or any static host)

### 1. Create the database table

```bash
npx supabase login
npx supabase link --project-ref <your-project-ref>
npx supabase db push
```

Or paste `supabase/migrations/20261108000000_create_waitlist.sql` into the Supabase dashboard's SQL Editor.

### 2. Create a Turnstile widget

1. Cloudflare dashboard → **Turnstile → Add widget**.
2. Hostnames: your production domain, your Vercel preview domain, and `localhost`.
3. Mode: **Managed**.
4. Copy the **Site key** (public, goes in the page) and the **Secret key** (private, goes in Supabase).

### 3. Set function secrets

```bash
npx supabase secrets set TURNSTILE_SECRET=<turnstile-secret-key>
npx supabase secrets set ALLOWED_ORIGINS=https://your-domain.com,https://your-project.vercel.app
```

`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are injected automatically.

### 4. Deploy the function

```bash
npx supabase functions deploy waitlist --no-verify-jwt
```

### 5. Point the page at it

In `Landing-page/index.html`, set:

- `WAITLIST_ENDPOINT` → `https://<project-ref>.supabase.co/functions/v1/waitlist`
- the `data-sitekey` attribute on both `.cf-turnstile` divs → your Turnstile site key
- optionally `CLARITY_ID` → your Microsoft Clarity project ID (free heatmaps and recordings)

## Configuration reference

### Function secrets (Supabase)

| Name | Required | Effect |
|---|---|---|
| `TURNSTILE_SECRET` | Recommended | When set, a valid Turnstile token is **required**. Unset = captcha check skipped |
| `ALLOWED_ORIGINS` | Recommended for prod | Comma-separated exact origins (scheme + host, no trailing slash). Unset = any origin accepted |
| `SUPABASE_URL` | Auto | Injected by Supabase |
| `SUPABASE_SERVICE_ROLE_KEY` | Auto | Injected by Supabase. Never expose |

### Page constants (`index.html`)

| Constant | Purpose |
|---|---|
| `WAITLIST_ENDPOINT` | Function URL. Empty = demo mode, nothing is stored |
| `CLARITY_ID` | Microsoft Clarity project ID. Empty = Clarity disabled |
| `ATTR_KEYS` | Query parameters persisted for attribution |

## Running and testing locally

Serve the page over HTTP (don't open it via `file://`, which sends no proper `Origin`):

```bash
cd Landing-page
python -m http.server 8765
# open http://localhost:8765/?utm_source=google&utm_medium=cpc&utm_campaign=test&gclid=abc123
```

Add `localhost` to the Turnstile widget's hostnames and `http://localhost:8765` to `ALLOWED_ORIGINS` while testing.

### Testing the API directly

Once `TURNSTILE_SECRET` is set, curl requests without a token return `captcha_failed`. That is the expected behaviour and proves bots can't skip the check. To test the rest of the pipeline with curl, temporarily unset the secret (`npx supabase secrets unset TURNSTILE_SECRET`) or use Cloudflare's test keys (always-pass site key `1x00000000000000000000AA`, secret `1x0000000000000000000000000000000AA`).

```bash
U=https://<project-ref>.supabase.co/functions/v1/waitlist
curl -s -X POST $U -H "Content-Type: application/json" -d '{"email":"not-an-email"}'      # invalid_email
curl -s -X POST $U -H "Content-Type: application/json" -d '{"email":"a@mailinator.com"}'  # disposable_email
curl -s -X POST $U -H "Content-Type: application/json" -d '{"email":"a@b.com","website":"x"}'  # ok, nothing stored (honeypot)
curl -s $U                                                                                # method_not_allowed
```

### Manual test checklist (real browser)

- [ ] Turnstile widget renders in both forms
- [ ] Hero signup shows the success message and creates a row with `source=hero`
- [ ] Reload the page (UTM params now gone from the URL), submit the footer form: row has `source=footer` **and** the original UTMs
- [ ] Same email twice: success message, only one row
- [ ] Invalid email and temp email show the right messages
- [ ] `user_agent` is the browser, `language` is set
- [ ] Clean up test rows afterwards (see below)

```sql
delete from waitlist where email like '%@example.com';
```

## Deploying

**Frontend (Vercel):** import the repo, set the root directory to `Landing-page`, framework preset *Other*, no build command. Add your custom domain if you have one.

**After the first deploy:**

1. Add the production hostname to the Turnstile widget's **Hostnames**. Otherwise the widget fails with error `110200`.
2. Set `ALLOWED_ORIGINS` to the exact production origin(s).
3. Submit one real signup on the live URL and check the row.

**Backend changes** (function or schema) are deployed separately from the page:

```bash
npx supabase functions deploy waitlist --no-verify-jwt   # function
npx supabase db push                                     # new migrations
```

## Reading and exporting signups

- **Dashboard:** Supabase → Table Editor → `waitlist`. Use *Export → CSV* for a download.
- **SQL examples** (SQL Editor):

```sql
-- signups per day
select date_trunc('day', created_at) as day, count(*) from waitlist group by 1 order by 1 desc;

-- signups per campaign
select coalesce(utm_source,'direct') src, utm_medium, utm_campaign, count(*)
from waitlist group by 1,2,3 order by 4 desc;

-- hero vs footer form performance
select source, count(*) from waitlist group by 1;

-- ad click IDs for offline conversion upload
select email, gclid, fbclid, created_at from waitlist where gclid is not null or fbclid is not null;
```

The dashboard connects with elevated privileges, so RLS doesn't block you there.

## Running ads: attribution

- Tag every ad destination URL with UTMs: `?utm_source=google&utm_medium=cpc&utm_campaign=<name>&utm_content=<creative>&utm_term=<keyword>`.
- Google Ads auto-tagging appends `gclid`; Meta appends `fbclid`. Both are stored per signup.
- Organic and direct visitors have no UTMs. Their origin is in `referrer` (empty = direct or app-to-app traffic).
- The page pushes events to `window.dataLayer` (`click_*`, `scroll_25/50/75/100`, `compare_used`, `form_error`, `waitlist_signup`). To report conversions in Google Ads or Meta, add GTM or the platform pixel and map `waitlist_signup` to a conversion.

## Troubleshooting

| Symptom | Likely cause / fix |
|---|---|
| Form says "Security check failed" | Turnstile token missing or invalid. Check the widget's hostname list includes the current host, and that the site key and secret belong to the same widget |
| Widget doesn't appear, console shows error `110200` | Current hostname isn't in the Turnstile widget's hostnames |
| `403 forbidden` | `ALLOWED_ORIGINS` doesn't exactly match the page origin (check `https://`, no trailing slash, no path) |
| `captcha_failed` from curl | Expected once `TURNSTILE_SECRET` is set. See [testing the API](#testing-the-api-directly) |
| Browser shows a CORS error | Origin not allowed, or the function failed before sending CORS headers. Check function logs |
| `{"ok":true}` but no row | Honeypot field was filled (browser autofill can do this; the field is hidden but named `website`), or the function version is stale. Check function logs |
| `country` is always `null` | The `cf-ipcountry` header isn't reaching the function. See roadmap |
| Page works but shows "demo" behaviour | `WAITLIST_ENDPOINT` is empty |
| Changes to the function have no effect | Redeploy with `npx supabase functions deploy waitlist --no-verify-jwt` |

Function logs: Supabase dashboard → Edge Functions → `waitlist` → Logs.

## Known limitations and roadmap

- **Disposable-email list is static** (about 150 domains, in `supabase/functions/waitlist/index.ts`). New providers appear constantly. A larger maintained list or a database-backed list would improve coverage.
- **No email verification.** Fake-but-valid-looking addresses (`asdf@gmail.com`) pass every blocklist. **Double opt-in** (send a confirmation link, add a `confirmed_at` column, count only confirmed signups) is the proper fix and is recommended before scaling ad spend.
- **No rate limiting by IP** inside the function beyond Turnstile. If abused, add a per-`ip_hash` limit.
- **`country` can be null.** If it stays null on real traffic, forward Vercel's `x-vercel-ip-country` header via a small API route, or rely on ad-platform geo reports.
- **Consent and privacy policy** pages are not part of this repo yet.
- **Tracking is minimal.** Add GTM / Meta Pixel / Google Ads tag when conversion reporting is needed.

## Security notes for contributors

- Never commit `.env` files, the Turnstile secret or the Supabase service-role key. `.gitignore` covers common cases, but check before you commit.
- Don't add RLS policies that grant `anon` access to `waitlist` without a strong reason. The lockdown is intentional.
- Keep all validation server-side. Client-side checks are only for user experience..
