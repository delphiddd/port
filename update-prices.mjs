// Runs on GitHub's own schedule (.github/workflows/prices.yml), not on any AI service.
// Reads the holdings in data.json, asks Marketstack for the latest closing price, writes prices.json.
import { readFile, writeFile } from 'node:fs/promises';

const LIMIT = 98; // the free plan allows 100 requests a month, one per stock
const key = process.env.MARKETSTACK_KEY?.trim(), onlyNew = process.env.ONLY_NEW === 'true', now = new Date(process.env.NOW || Date.now());
if (!key) { console.log('::warning::ยังไม่ได้ใส่ MARKETSTACK_KEY ใน Settings > Secrets'); process.exit(0) }

const data = JSON.parse(await readFile('data.json', 'utf8'));
const out = await readFile('prices.json', 'utf8').then(JSON.parse).catch(() => ({ v: 1, px: {} }));
const month = now.toISOString().slice(0, 7), used = out.used?.m === month ? out.used.n : 0;

const held = {};
for (const t of [...data.tx].sort((a, b) => a.d < b.d ? -1 : a.d > b.d ? 1 : 0)) {
  const q = held[t.s] || 0;
  held[t.s] = t.t === 'sell' ? q - t.q : t.t === 'split' ? q * t.q : t.t === 'div' ? q : q + t.q;
}
let want = Object.keys(held).filter(s => held[s] > 1e-6 && /^[A-Z][A-Z.\-]{0,9}$/.test(s));
if (onlyNew) want = want.filter(s => !out.px[s]);
if (!want.length) { console.log('ไม่มีหุ้นที่ต้องดึงราคา'); process.exit(0) }

// Spread the monthly allowance over the month when there are many stocks
const days = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
if (used + want.length > LIMIT || (!onlyNew && used > LIMIT * now.getUTCDate() / days)) { console.log(`ข้ามรอบนี้ เดือนนี้ใช้ไปแล้ว ${used} จาก ${LIMIT}`); process.exit(0) }

const api = s => s.replace('.', '-');
let rows, why = '';
for (const base of ['https://api.marketstack.com/v2', 'https://api.apilayer.net/marketstack/v2']) {
  try {
    const r = await fetch(`${base}/eod/latest?${new URLSearchParams({ access_key: key, symbols: want.map(api).join(','), limit: '100' })}`, { signal: AbortSignal.timeout(30000) });
    const j = await r.json().catch(() => null);
    if (r.ok && Array.isArray(j?.data)) { rows = j.data; break }
    why = `${r.status} ${j?.error?.code || ''}`;
  } catch (e) { why = e.name }
}
if (!rows) { console.log(`::error::ดึงราคาไม่สำเร็จ (${why})`); process.exit(1) }

let k = 0;
for (const s of want) {
  const r = rows.find(r => String(r?.symbol).toUpperCase().replace('.', '-') === api(s)), us = String(r?.date || '').slice(0, 10), p = Number(r?.close);
  if (!(p > 0) || !/^\d{4}-\d\d-\d\d$/.test(us)) { console.log(`::warning::ไม่เจอราคา ${s}`); continue }
  if (out.px[s]?.us > us) continue;
  out.px[s] = { p, at: us + 'T21:00:00.000Z', us }; k++; console.log(s, us);
}
out.used = { m: month, n: used + want.length };
await writeFile('prices.json', JSON.stringify(out, null, 1));
if (!k) { console.log('::error::ไม่ได้ราคาเลยสักตัว'); process.exitCode = 1 }
