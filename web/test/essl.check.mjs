// Reading eSSL's pages (scripts/essl-sync.mjs) with made-up rows. No network.   node test/essl.check.mjs
import assert from 'node:assert/strict';
import { hiddenFields, logTime, parseDevices, parseLogs, pingTime } from '../scripts/essl-sync.mjs';

const td = (s, raw) => `<td class="ob_gC" nowrap="nowrap" style="display:none;">${raw ? `<span class="ob_gD">${raw}</span><span>` : ''}<div class="ob_gRC">${s}</div>${raw ? '</span>' : ''}</td>`;
const tr = (cells, cls = 'ob_gR') => `<tr class="${cls}">${cells.map((c) => (Array.isArray(c) ? td(...c) : td(c))).join('')}</tr>`;
const log = (code, at, dev = 'SN1', cls) => tr(['1', ['x', 'x'], '20', code, 'Sample &amp; Co', [at, 'x'], 'FACE 9', dev, 'Check-Out', 'VS_FACE', '0', '0', '\n<a href="#">\n</a>\n', '', '', 'DeviceLogs_12_2026'], cls);
const logs = (rows) => `<table id="DG_DeviceLogRecords_x"><tr class="ob_gH"><td>head</td></tr>${rows}</table>`;
assert.deepEqual(parseLogs(logs(log('AB1', '23 Dec 2026 21:01:53') + log('7', '3 Jan 2027 08:00:00', 'SN2', 'ob_gRA'))),
  [{ code: 'AB1', at: '2026-12-23T21:01:53', device: 'SN1', direction: 'Check-Out' }, { code: '7', at: '2027-01-03T08:00:00', device: 'SN2', direction: 'Check-Out' }]);
assert.deepEqual(parseLogs(logs('')), []); assert.deepEqual(parseLogs(logs(tr(['There are no records available.']))), []); // just after midnight, or a day nobody punched
assert.throws(() => parseLogs('<form id="form1">login</form>'), /did not return/);           // signed out, not "no punches"
assert.throws(() => parseLogs(logs(log('AB1', '2026-12-23 21:01'))), /has changed/); assert.throws(() => parseLogs(logs(tr(['1', '2']))), /has changed/);

const now = Date.UTC(2026, 11, 23, 16, 22, 30); // 21:52:30 in India
const dev = (sn, ping) => tr(['19', 'F1', 'FACE 1', sn, 'altinout', '9999', '9999', 'Block A', ['x', ping], '<span style="color:Green;">online</span>']);
assert.deepEqual(parseDevices(`<table id="grid_Devices_x">${dev('SN1', '12/23/2026 9:52:27 PM')}${dev('SN2', '')}${dev('SN3', '1/1/1900 12:00:00 AM')}</table>`, now).map((d) => [d.serial, d.name, d.location, d.idleSec]),
  [['SN1', 'FACE 1', 'Block A', 3], ['SN2', 'FACE 1', 'Block A', null], ['SN3', 'FACE 1', 'Block A', null]]);
assert.throws(() => parseDevices('<html></html>', now), /dashboard/);

assert.equal(logTime('31 Foo 2026 10:00:00'), null);
assert.equal(pingTime('12/23/2026 12:05:00 AM'), Date.UTC(2026, 11, 22, 18, 35)); assert.equal(pingTime('12/23/2026 12:05:00 PM'), Date.UTC(2026, 11, 23, 6, 35));
assert.deepEqual(hiddenFields('<input type="hidden" name="a" id="a" value="x&amp;y" /><input type="hidden" name="b" id="b" /><input name="c" value="1" />'), { a: 'x&y', b: '' });
console.log('essl.check: all passed');
