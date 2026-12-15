// Downloads UK Fuel Finder data and writes data.json (unleaded only).
// Run from a UK internet connection:
//   FUEL_CLIENT_ID=xxx FUEL_CLIENT_SECRET=yyy node fetch-fuel.mjs
// Needs Node 18 or newer.

import { writeFileSync } from "node:fs";

const BASE = "https://www.fuel-finder.service.gov.uk/api/v1";
const ID = process.env.FUEL_CLIENT_ID;
const SECRET = process.env.FUEL_CLIENT_SECRET;

// Fuel type codes treated as "unleaded". Check the log line near the end
// ("Fuel types seen") and edit this list if your data uses a different code.
const UNLEADED = ["E10", "UNLEADED"];

// Ignore prices that haven't changed in this many days
const MAX_AGE_DAYS = 14;

if (!ID || !SECRET) {
  console.error("Set FUEL_CLIENT_ID and FUEL_CLIENT_SECRET first.");
  process.exit(1);
}

// Responses may be a bare array or wrapped in { data: ... }
const unwrap = (j) => (Array.isArray(j) ? j : j?.data ?? []);

async function getToken() {
  const res = await fetch(`${BASE}/oauth/generate_access_token`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ client_id: ID, client_secret: SECRET }),
  });
  if (res.status === 403) throw new Error("403: the API only answers UK IP addresses.");
  if (!res.ok) throw new Error(`Token request failed: ${res.status}`);
  const j = await res.json();
  const token = j.access_token ?? j.data?.access_token;
  if (!token) throw new Error("No access_token in response: " + JSON.stringify(j).slice(0, 200));
  return token;
}

async function getAll(path, token) {
  const rows = [];
  for (let batch = 1; batch < 100; batch++) {
    const res = await fetch(`${BASE}${path}?batch-number=${batch}`, {
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
    });
    if (res.status === 404) break; // past the last batch
    if (!res.ok) throw new Error(`${path} batch ${batch} failed: ${res.status}`);
    const part = unwrap(await res.json());
    if (!part.length) break;
    rows.push(...part);
    console.log(`${path} batch ${batch}: ${part.length} rows`);
  }
  return rows;
}

const title = (s) =>
  (s ?? "").toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());

const token = await getToken();
const [sites, prices] = await Promise.all([
  getAll("/pfs", token),
  getAll("/pfs/fuel-prices", token),
]);

// Work out the unleaded price for each station
const seen = new Set();
const cutoff = Date.now() - MAX_AGE_DAYS * 86400000;
const priceById = new Map();

for (const p of prices) {
  for (const f of p.fuel_prices ?? []) {
    seen.add(f.fuel_type);
    if (!UNLEADED.includes(String(f.fuel_type).toUpperCase())) continue;
    let price = Number(f.price);
    if (!price) continue;
    if (price < 10) price *= 100; // pounds -> pence
    const when = f.price_change_effective_timestamp ?? p.price_last_updated ?? null;
    if (when && new Date(when).getTime() < cutoff) continue;
    const old = priceById.get(p.node_id);
    if (!old || price < old.price) priceById.set(p.node_id, { price, updated: when });
  }
}

const stations = [];
for (const s of sites) {
  const hit = priceById.get(s.node_id);
  if (!hit) continue;
  const loc = s.location ?? {};
  const lat = Number(loc.latitude);
  const lng = Number(loc.longitude);
  // Keep only points inside a rough UK bounding box
  if (!(lat > 49 && lat < 61 && lng > -9 && lng < 2.5)) continue;
  stations.push({
    id: s.node_id,
    name: title(s.trading_name),
    brand: title(s.brand_name ?? s.brand ?? ""),
    postcode: (loc.postcode ?? "").toUpperCase(),
    lat,
    lng,
    price: Math.round(hit.price * 10) / 10,
    updated: hit.updated ?? new Date().toISOString(),
  });
}

writeFileSync(
  "data.json",
  JSON.stringify({ updated: new Date().toISOString(), stations })
);
console.log("Fuel types seen:", [...seen].join(", "));
console.log(`Wrote data.json with ${stations.length} stations.`);
