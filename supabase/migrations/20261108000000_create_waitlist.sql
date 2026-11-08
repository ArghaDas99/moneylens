create table if not exists public.waitlist (
  id            uuid primary key default gen_random_uuid(),
  email         text not null,
  source        text,           -- which form: hero / footer
  utm_source    text,
  utm_medium    text,
  utm_campaign  text,
  utm_content   text,
  utm_term      text,
  gclid         text,           -- Google Ads click id
  fbclid        text,           -- Meta Ads click id
  referrer      text,
  landing_url   text,
  language      text,
  user_agent    text,
  country       text,           -- from Cloudflare/Supabase edge headers
  ip_hash       text,           -- sha-256 of IP, never the raw IP
  created_at    timestamptz not null default now(),
  constraint waitlist_email_format check (email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  constraint waitlist_email_len check (char_length(email) <= 254)
);

create unique index if not exists waitlist_email_key on public.waitlist (lower(email));

-- Lock the table: RLS on, no policies = anon/authenticated can do nothing.
-- Only the edge function (service role) can write; you read via the dashboard.
alter table public.waitlist enable row level security;
revoke all on public.waitlist from anon, authenticated;
