// Copies punches and device status from the eSSL eTimeTrackLite server to CampusHub (POST /api/punches).
// It only reads eSSL: it signs in to its website and opens the dashboard and the Device Logs page, because this eSSL
// account is refused by the GetTransactionsLog web service. Run it on the campus network:
//   npm run essl:sync                          one pass: the last 7 days, so punches a device sends late are included
//   npm run essl:sync -- --watch               a pass every 5 minutes until stopped
//   npm run essl:sync -- --from 2026-12-01     everything since that day (first load, or a device was off for over a week)
//   add --dry                                  read and count only, send nothing
//   add --log FILE                             write messages to FILE (the Windows task; see deploy/essl)
// Sending a punch twice is harmless. Settings, from the environment or .env.local: ESSL_URL, ESSL_USER, ESSL_PASSWORD,
// PUNCH_SYNC_KEY (the same as on the CampusHub server), CAMPUSHUB_URL (default http://localhost:3000).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EVERY_MS = 5 * 60e3, DAYS = 7, ONE_DAY = 10000, BATCH = 1000, TIMEOUT_MS = 90e3;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const p2 = (n) => String(n).padStart(2, '0');
const unescape = (s) => s.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');

// ---------- reading eSSL's pages (pure; test/essl.check.mjs) ----------
// Every data row of an eSSL grid as a list of cell texts, hidden columns included. An empty grid has one 'no records' row.
const gridRows = (html) => [...html.matchAll(/<tr class="ob_gR[^"]*"[^>]*>([\s\S]*?)<\/tr>/g)]
  .map((r) => [...r[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) => ({
    text: unescape((c[1].match(/<div class="ob_gRC">([\s\S]*?)<\/div>/)?.[1] ?? c[1]).replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim(),
    raw: unescape(c[1].match(/<span class="ob_gD">([^<]*)/)?.[1] ?? ''),
  }))).filter((c) => !(c.length <= 2 && c.some((x) => /no records/i.test(x.text))));

// '23 Dec 2026 21:01:53' -> '2026-12-23T21:01:53'
export function logTime(s) {
  const m = /^(\d{1,2}) ([A-Z][a-z]{2}) (\d{4}) (\d{2}:\d{2}:\d{2})$/.exec(s), mon = m ? MONTHS.indexOf(m[2]) + 1 : 0;
  return mon ? `${m[3]}-${p2(mon)}-${p2(m[1])}T${m[4]}` : null;
}
// '12/23/2026 9:52:27 PM' (month first, India time) -> milliseconds, or null
export function pingTime(s) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4}) (\d{1,2}):(\d{2}):(\d{2}) (AM|PM)$/.exec(s);
  return m ? Date.UTC(+m[3], m[1] - 1, +m[2], (m[4] % 12) + (m[7] === 'PM' ? 12 : 0), +m[5], +m[6]) - 5.5 * 3600e3 : null;
}

// Device Logs page -> [{ code, at, device, direction }]. Throws when the page is not laid out as expected, so an eSSL
// update shows up as an error and not as missing punches.
export function parseLogs(html) {
  if (!html.includes('id="DG_DeviceLogRecords')) throw new Error('eSSL did not return its Device Logs page');
  return gridRows(html).map((c) => {
    const row = { code: c[3]?.text, at: logTime(c[5]?.text ?? ''), device: c[7]?.text, direction: c[8]?.text ?? '' };
    if (!row.code || !row.at || !row.device) throw new Error(`eSSL's Device Logs page has changed; could not read the row: ${c.map((x) => x.text).join(' | ').slice(0, 200)}`);
    return row;
  });
}
// Dashboard -> [{ serial, name, location, idleSec }]; now = the eSSL server's clock in milliseconds.
export function parseDevices(html, now) {
  if (!html.includes('id="grid_Devices')) throw new Error('eSSL did not return its dashboard');
  return gridRows(html).map((c) => {
    if (!c[3]?.text || !c[8]) throw new Error("eSSL's dashboard has changed; could not read the device list");
    const ping = pingTime(c[8].raw);
    return { serial: c[3].text, name: c[2].text || c[1].text, location: c[7].text, idleSec: ping === null || ping < Date.UTC(2001) ? null : Math.max(0, Math.round((now - ping) / 1000)) };
  });
}
export const hiddenFields = (html) => Object.fromEntries([...html.matchAll(/<input type="hidden"[^>]*>/g)]
  .map(([t]) => [t.match(/ name="([^"]*)"/)?.[1], unescape(t.match(/ value="([^"]*)"/)?.[1] ?? '')]).filter(([n]) => n));

// ---------- talking to eSSL ----------
class Essl {
  constructor(url, user, password) { Object.assign(this, { base: new URL(url).origin, user, password, jar: {} }); }

  async open(page, form) {
    const res = await fetch(new URL(page, this.base), {
      method: form ? 'POST' : 'GET', redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS), body: form && new URLSearchParams(form),
      // without a Referer eSSL ends the session
      headers: { Referer: `${this.base}/`, 'User-Agent': 'Mozilla/5.0 (compatible; CampusHub-sync)', Cookie: Object.entries(this.jar).map(([k, v]) => `${k}=${v}`).join('; ') },
    });
    for (const c of res.headers.getSetCookie()) { const [, k, v] = /^([^=]+)=([^;]*)/.exec(c) || []; if (k) this.jar[k] = v; }
    return { html: await res.text(), location: res.headers.get('location') || '', clock: Date.parse(res.headers.get('date')) || Date.now() };
  }

  async page(name, form) {
    const r = await this.open(name, form);
    if (r.location) throw new Error(`eSSL did not open ${name} (sent to ${r.location})`);
    return r;
  }

  // eSSL sometimes refuses a correct password when two logins happen at once, so only the third refusal in a row counts.
  async signIn() {
    for (let left = 2; ; left--) {
      try { return await this.tryLogin(); } catch (e) { if (!e.fatal || !left) throw e; }
      await new Promise((r) => setTimeout(r, 4000 + Math.random() * 4000));
    }
  }

  async tryLogin() {
    this.jar = {};
    const fields = hiddenFields((await this.open('/')).html), key = fields['StaffloginDialog$txtKey'];
    if (!key) throw new Error('eSSL did not show its login page');
    const aes = crypto.createCipheriv('aes-128-ecb', key, null); // what eSSL's own login page does before it sends the password
    const password = aes.update(this.password, 'utf8', 'base64') + aes.final('base64');
    const r = await this.open('/', { ...fields, StaffloginDialog$txt_LoginName: this.user, StaffloginDialog$Txt_Password: password, StaffloginDialog$Btn_Ok: 'Login' });
    if (!/Main\.aspx/i.test(r.location)) throw Object.assign(new Error('eSSL refused the login; check ESSL_USER and ESSL_PASSWORD'), { fatal: true });
    await this.page(r.location);
  }

  signOut() { return this.open('/LogOut.aspx').catch(() => {}); }

  async devices() { const r = await this.page('/WorkerPage.aspx'); return parseDevices(r.html, r.clock); }

  // All punches of one day ('2026-12-23'). Never ask for a range: eSSL takes 0.1 seconds for a day and 14 for a month.
  async logs(day) {
    const [y, m, d] = day.split('-');
    const q = new URLSearchParams({ Device: 0, FromDay: d, ToDay: d, Month: m, Year: y, VerifyMode: 0, SortBy: 'DownloadDate', SortOrder: 'Desc', PageSize: ONE_DAY });
    return parseLogs((await this.page(`/Manage/DeviceLogList.aspx?${q}`)).html);
  }
}

// ---------- one pass ----------
async function send(cfg, body) {
  const res = await fetch(new URL('/api/punches', cfg.hub), { method: 'POST', signal: AbortSignal.timeout(TIMEOUT_MS), headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.key}` }, body: JSON.stringify(body) });
  const j = await res.json().catch(() => null);
  if (!res.ok || !j?.ok) throw new Error(`CampusHub answered ${res.status}: ${j?.error || 'no details'}`);
  return j;
}

const idOf = (r) => `${r.code}|${r.at}|${r.device}`;
async function pass(cfg, sent) {
  const essl = new Essl(cfg.essl, cfg.user, cfg.password);
  await essl.signIn();
  const today = Date.now() + 5.5 * 3600e3, rows = []; // India time
  let devices;
  try {
    devices = await essl.devices();
    for (let t = cfg.from ? Date.parse(cfg.from) : today - (DAYS - 1) * 864e5; t <= today; t += 864e5) rows.push(...await essl.logs(new Date(t).toISOString().slice(0, 10)));
  } finally { await essl.signOut(); }

  const fresh = rows.filter((r) => !sent.has(idOf(r))), sum = { added: 0, changed: 0, rejected: 0, unknown: new Set() };
  if (!cfg.dry) for (let i = 0; i === 0 || i < fresh.length; i += BATCH) { // an empty first batch still reports the devices; an empty device list is an eSSL hiccup and is not sent
    const r = await send(cfg, { rows: fresh.slice(i, i + BATCH), ...(i === 0 && devices.length ? { devices } : {}) });
    sum.added += r.added; sum.changed += r.changed; sum.rejected += r.rejected; r.unknown.forEach((c) => sum.unknown.add(c));
    fresh.slice(i, i + BATCH).forEach((x) => sent.add(idOf(x)));
  }
  const on = devices.filter((d) => d.idleSec !== null && d.idleSec <= 600).length;
  console.log(`${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}  devices online ${on}/${devices.length}, punches read ${rows.length}`
    + (cfg.dry ? ' (dry run, nothing sent)' : `, new ${sum.added}, attendance updated ${sum.changed}${sum.rejected ? `, rejected ${sum.rejected}` : ''}${sum.unknown.size ? `, codes not in CampusHub ${sum.unknown.size}` : ''}`));
}

// Messages go to a file; one over 5 MB is started again.
function logTo(file) {
  if (fs.statSync(file, { throwIfNoEntry: false })?.size > 5e6) fs.rmSync(file);
  console.log = console.error = (m) => fs.appendFileSync(file, `${m}\n`);
}

async function main(args) {
  if (args.includes('--log')) logTo(args[args.indexOf('--log') + 1]);
  const env = fileURLToPath(new URL('../.env.local', import.meta.url));
  if (fs.existsSync(env)) process.loadEnvFile(env); // the real environment wins
  const from = args.includes('--from') ? args[args.indexOf('--from') + 1] : '';
  const cfg = { essl: process.env.ESSL_URL, user: process.env.ESSL_USER, password: process.env.ESSL_PASSWORD, key: process.env.PUNCH_SYNC_KEY, hub: process.env.CAMPUSHUB_URL || 'http://localhost:3000', from, dry: args.includes('--dry') };
  if (args.includes('--from') && (!/^20\d\d-\d\d-\d\d$/.test(from || '') || Number.isNaN(Date.parse(from)))) throw new Error('Use --from YYYY-MM-DD');
  const missing = [['ESSL_URL', cfg.essl], ['ESSL_USER', cfg.user], ['ESSL_PASSWORD', cfg.password], ...(cfg.dry ? [] : [['PUNCH_SYNC_KEY', cfg.key]])].filter(([, v]) => !v).map(([k]) => k);
  if (missing.length) throw new Error(`Missing ${missing.join(', ')}`);
  const sent = new Set();
  if (!args.includes('--watch')) return pass(cfg, sent);
  for (;;) {
    // A refused login stops the sync, so a wrong password is not tried every 5 minutes. Anything else is retried.
    try { await pass(cfg, sent); cfg.from = ''; } catch (e) { if (e.fatal) throw e; console.error(`${new Date().toISOString()}  ${e.message}; trying again in 5 minutes`); }
    if (sent.size > 50000) sent.clear();
    await new Promise((r) => setTimeout(r, EVERY_MS));
  }
}

const samePath = (a, b) => a.toLowerCase() === b.toLowerCase(); // Windows may write C:\ or c:\
if (process.argv[1] && samePath(fileURLToPath(import.meta.url), path.resolve(process.argv[1]))) main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exitCode = 1; });
