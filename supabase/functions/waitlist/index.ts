import { createClient } from "npm:@supabase/supabase-js@2";

// Secrets (supabase secrets set ...):
//   ALLOWED_ORIGINS   comma-separated, e.g. "https://moneylense.com,http://localhost:5500"  (unset = allow any)
//   TURNSTILE_SECRET  optional; when set, a valid Turnstile token becomes required
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are injected automatically.

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
);

const allowed = (Deno.env.get("ALLOWED_ORIGINS") ?? "")
  .split(",").map((s) => s.trim()).filter(Boolean);
const turnstileSecret = Deno.env.get("TURNSTILE_SECRET");

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

// Common disposable / temporary email providers. Not exhaustive: new ones appear daily.
// Subdomains match too (a.mailinator.com is blocked via mailinator.com).
const DISPOSABLE = new Set([
  "mailinator.com","guerrillamail.com","guerrillamail.net","guerrillamail.org","guerrillamail.biz",
  "guerrillamail.de","guerrillamailblock.com","sharklasers.com","grr.la","pokemail.net","spam4.me",
  "10minutemail.com","10minutemail.net","10minutemail.org","10minemail.com","20minutemail.com",
  "tempmail.com","temp-mail.org","temp-mail.io","tempmail.net","tempmail.dev","tempmailo.com",
  "tempail.com","tempr.email","tempinbox.com","throwawaymail.com","trashmail.com","trashmail.net",
  "trashmail.de","trash-mail.com","yopmail.com","yopmail.net","yopmail.fr","cool.fr.nf","jetable.org",
  "nospam.ze.tc","nomail.xl.cx","mega.zik.dj","speed.1s.fr","courriel.fr.nf","moncourrier.fr.nf",
  "monemail.fr.nf","monmail.fr.nf","getnada.com","nada.email","nada.ltd","dispostable.com",
  "maildrop.cc","mailnesia.com","mailcatch.com","mailsac.com","mytemp.email","mohmal.com",
  "fakeinbox.com","fakemail.net","fakemailgenerator.com","emailondeck.com","emailfake.com",
  "email-fake.com","fakemail.fr","getairmail.com","airmail.cc","burnermail.io","anonbox.net",
  "discard.email","discardmail.com","discardmail.de","spamgourmet.com","spambox.us","spamex.com",
  "spamfree24.org","spamhereplease.com","mintemail.com","mt2014.com","mt2015.com","mailnull.com",
  "mailtemp.info","mailforspam.com","mail-temp.com","mailpoof.com","mailbox92.biz","inboxkitten.com",
  "inboxbear.com","mail.tm","mail.gw","tmail.ws","tmails.net","tmpmail.net","tmpmail.org",
  "tmpeml.com","tmpbox.net","tempemail.net","tempemail.co","temporary-mail.net","temporaryemail.net",
  "throwam.com","throwaway.email","wegwerfmail.de","wegwerfmail.net","wegwerfmail.org","einrot.com",
  "dropmail.me","gmailnator.com","emailtemporanea.net","minuteinbox.com","luxusmail.org",
  "crazymailing.com","harakirimail.com","tempsky.com","owlymail.com","linshiyouxiang.net",
  "byom.de","33mail.com","anonaddy.me","guerrillamail.info","mailmetrash.com","spamavert.com",
  "trbvm.com","vomoto.com","gufum.com","emlhub.com","emlpro.com","fexpost.com","fexbox.org",
  "moakt.com","moakt.cc","bccto.me","cuvox.de","dayrep.com","einrot.de","fleckens.hu","gustr.com",
  "jourrapide.com","rhyta.com","superrito.com","teleworm.us","armyspy.com",
]);

function isDisposable(email: string) {
  const parts = email.split("@")[1].split(".");
  for (let i = 0; i < parts.length - 1; i++) {
    if (DISPOSABLE.has(parts.slice(i).join("."))) return true;
  }
  return false;
}
const clip = (v: unknown, n: number) =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, n) : null;

function corsHeaders(origin: string | null) {
  const ok = allowed.length === 0 || (origin !== null && allowed.includes(origin));
  return {
    "Access-Control-Allow-Origin": ok ? (origin ?? "*") : allowed[0],
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type",
    "Vary": "Origin",
  };
}

const json = (body: unknown, status: number, h: Record<string, string>) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...h, "Content-Type": "application/json" },
  });

async function sha256(s: string) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function verifyTurnstile(token: string | null, ip: string | null) {
  if (!turnstileSecret) return true; // not enabled yet
  if (!token) return false;
  const form = new FormData();
  form.append("secret", turnstileSecret);
  form.append("response", token);
  if (ip) form.append("remoteip", ip);
  const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    body: form,
  });
  return (await r.json()).success === true;
}

Deno.serve(async (req) => {
  const origin = req.headers.get("origin");
  const cors = corsHeaders(origin);

  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405, cors);
  if (allowed.length && (!origin || !allowed.includes(origin))) {
    return json({ error: "forbidden" }, 403, cors);
  }

  let b: Record<string, unknown>;
  try {
    b = await req.json();
  } catch {
    return json({ error: "bad_json" }, 400, cors);
  }

  // Honeypot: bots fill the hidden field. Pretend success, store nothing.
  if (typeof b.website === "string" && b.website !== "") return json({ ok: true }, 200, cors);

  const email = clip(b.email, 254)?.toLowerCase() ?? "";
  if (!EMAIL_RE.test(email)) return json({ error: "invalid_email" }, 400, cors);

  if (isDisposable(email)) return json({ error: "disposable_email" }, 400, cors);

  const ip = req.headers.get("cf-connecting-ip") ??
    req.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? null;

  if (!(await verifyTurnstile(clip(b.turnstile_token, 2048), ip))) {
    return json({ error: "captcha_failed" }, 400, cors);
  }

  const row = {
    email,
    source: clip(b.source, 32),
    utm_source: clip(b.utm_source, 200),
    utm_medium: clip(b.utm_medium, 200),
    utm_campaign: clip(b.utm_campaign, 200),
    utm_content: clip(b.utm_content, 200),
    utm_term: clip(b.utm_term, 200),
    gclid: clip(b.gclid, 200),
    fbclid: clip(b.fbclid, 200),
    referrer: clip(b.referrer, 500),
    landing_url: clip(b.landing_url, 1000),
    language: clip(b.language, 35),
    user_agent: clip(req.headers.get("user-agent"), 500),
    country: clip(req.headers.get("cf-ipcountry"), 2),
    ip_hash: ip ? await sha256(ip) : null,
  };

  // Duplicate email = silently fine (idempotent signup, no email enumeration).
  const { error } = await supabase.from("waitlist").insert(row);
  if (error && error.code !== "23505") {
    console.error("insert failed", error);
    return json({ error: "server_error" }, 500, cors);
  }
  return json({ ok: true }, 200, cors);
});
