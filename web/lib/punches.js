/* Biometric punches: checks what the eSSL sync script sends. Pure, so test/punches.check.mjs can run it. */
export const MAX_ROWS = 1000, MAX_DEVICES = 200;
const real = (at) => { const d = new Date(`${at}Z`); return !Number.isNaN(+d) && d.toISOString().slice(0, 19) === at; };

// Raw rows -> { rows, rejected }. A punch needs a code and a real local time ('2026-12-23T09:01:05') that is not in the
// future (a machine with a wrong clock); `now` is the current time. Bad rows are counted, not stored.
export function cleanPunches(raw, now = new Date()) {
  const latest = new Date(+now + 5.5 * 3600e3 + 3600e3).toISOString().slice(0, 19); // India time, plus an hour of clock drift
  const rows = [];
  for (const x of raw) {
    const code = String(x?.code ?? '').trim().toUpperCase(), at = String(x?.at ?? '');
    if (!code || code.length > 40 || !/^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d$/.test(at) || !real(at) || at > latest) continue;
    rows.push({ code, at, device: String(x.device ?? '').trim().slice(0, 80), direction: String(x.direction ?? '').trim().slice(0, 20) });
  }
  return { rows, rejected: raw.length - rows.length };
}

// The machines registered in eSSL: [{ serial, name, location, idleSec }], idleSec = seconds since the machine last contacted
// the eSSL server (null = never). Returns null when no list was sent, so the known machines stay as they are.
export function cleanDevices(raw) {
  if (!Array.isArray(raw)) return null;
  const text = (v) => String(v ?? '').trim().slice(0, 80), seen = new Map();
  for (const x of raw) {
    const serial = text(x?.serial).toUpperCase(), idle = typeof x?.idleSec === 'number' && Number.isFinite(x.idleSec) ? Math.max(0, Math.floor(x.idleSec)) : null;
    if (serial && !seen.has(serial)) seen.set(serial, { serial, name: text(x.name), location: text(x.location), idleSec: idle });
  }
  return [...seen.values()];
}
