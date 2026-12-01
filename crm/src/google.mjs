// Google Search Console (read-only) for the CRM "Website" tab.
// Auth: a Google service account whose JSON key is pasted into the CRM's Google secret, and which has been
// added as a Restricted user on the Search Console property. Results are cached for 6 hours.
import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import { createSign } from "node:crypto";
import { ddb, TABLE } from "./lib.mjs";

const sm = new SecretsManagerClient({});
const SCOPE = "https://www.googleapis.com/auth/webmasters.readonly";
let keyCache, keyCheckedAt = 0, tokenCache;

// A found key is kept; a missing key is re-checked every 2 minutes so pasting it in takes effect quickly.
export async function googleKey() {
  if (keyCache) return keyCache;
  if (!process.env.GOOGLE_SECRET_ARN || Date.now() - keyCheckedAt < 120e3 && keyCheckedAt) return null;
  keyCheckedAt = Date.now();
  const r = await sm.send(new GetSecretValueCommand({ SecretId: process.env.GOOGLE_SECRET_ARN }));
  let k = {}; try { k = JSON.parse(r.SecretString || "{}"); } catch {}
  return (keyCache = k.client_email && k.private_key ? k : null);
}
export function resetGoogleCache() { keyCache = null; keyCheckedAt = 0; tokenCache = null; }

const b64u = (v) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");

async function accessToken() {
  if (tokenCache && tokenCache.exp > Date.now() + 60e3) return tokenCache.token;
  const k = await googleKey();
  if (!k) throw Object.assign(new Error("Search Console isn't connected yet."), { status: 409, code: "not_connected" });
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64u({ alg: "RS256", typ: "JWT" })}.${b64u({ iss: k.client_email, scope: SCOPE, aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 })}`;
  const sig = createSign("RSA-SHA256").update(unsigned).sign(k.private_key, "base64url");
  const res = await fetch("https://oauth2.googleapis.com/token", { method: "POST",
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${unsigned}.${sig}` }) });
  const out = await res.json();
  if (!res.ok) throw Object.assign(new Error(`Google sign-in failed: ${out.error_description || out.error || res.status}`), { status: 502 });
  tokenCache = { token: out.access_token, exp: Date.now() + out.expires_in * 1000 };
  return tokenCache.token;
}

async function query(body) {
  const site = encodeURIComponent(process.env.GSC_SITE || "sc-domain:familytransitionsinc.com");
  const res = await fetch(`https://searchconsole.googleapis.com/webmasters/v3/sites/${site}/searchAnalytics/query`, {
    method: "POST", headers: { authorization: `Bearer ${await accessToken()}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  const out = await res.json();
  if (res.status === 403) throw Object.assign(new Error(`Google says the service account can't see this property yet. Add ${(await googleKey()).client_email} as a user in Search Console (Settings → Users and permissions).`), { status: 409, code: "no_access" });
  if (!res.ok) throw Object.assign(new Error(`Search Console: ${out.error?.message || res.status}`), { status: 502 });
  return out.rows || [];
}

const iso = (d) => d.toISOString().slice(0, 10);
const sum = (rows) => {
  const clicks = rows.reduce((s, r) => s + r.clicks, 0), impressions = rows.reduce((s, r) => s + r.impressions, 0);
  const pos = impressions ? rows.reduce((s, r) => s + r.position * r.impressions, 0) / impressions : null;
  return { clicks, impressions, ctr: impressions ? clicks / impressions : 0, position: pos };
};

// Search data lags about 2–3 days, so periods end 3 days ago.
export async function searchReport(days) {
  const cacheKey = `GSC#${days}`;
  const hit = (await ddb.send(new GetCommand({ TableName: TABLE, Key: { pk: "CACHE", sk: cacheKey } }))).Item;
  if (hit && Date.now() - Date.parse(hit.at) < 6 * 36e5) return { ...hit.data, cachedAt: hit.at };

  const end = new Date(Date.now() - 3 * 864e5), start = new Date(end - (days - 1) * 864e5);
  const pEnd = new Date(start - 864e5), pStart = new Date(pEnd - (days - 1) * 864e5);
  const range = { startDate: iso(start), endDate: iso(end) };
  const [byDate, prevDate, queries, pages, devices] = await Promise.all([
    query({ ...range, dimensions: ["date"], rowLimit: 500 }),
    query({ startDate: iso(pStart), endDate: iso(pEnd), dimensions: ["date"], rowLimit: 500 }),
    query({ ...range, dimensions: ["query"], rowLimit: 25 }),
    query({ ...range, dimensions: ["page"], rowLimit: 25 }),
    query({ ...range, dimensions: ["device"], rowLimit: 5 }),
  ]);
  const row = (r) => ({ key: r.keys[0], clicks: r.clicks, impressions: r.impressions, ctr: r.ctr, position: r.position });
  const data = {
    range, previous: { startDate: iso(pStart), endDate: iso(pEnd) },
    totals: sum(byDate), previousTotals: sum(prevDate),
    daily: byDate.map((r) => ({ date: r.keys[0], clicks: r.clicks, impressions: r.impressions })),
    queries: queries.map(row), pages: pages.map(row), devices: devices.map(row),
  };
  const at = new Date().toISOString();
  await ddb.send(new PutCommand({ TableName: TABLE, Item: { pk: "CACHE", sk: cacheKey, at, data } }));
  return { ...data, cachedAt: at };
}
