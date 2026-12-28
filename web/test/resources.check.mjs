// Learning resources: what an upload may contain.
//   node test/resources.check.mjs
import assert from 'node:assert/strict';
import { checkResource } from '../lib/resources.js';

const base = { title: ' Upper limb ', category: 'Notes', subject: 'ANAT', batch: 'B1', link: 'https://example.com/v' };
const file = (name, head) => ({ name, dataUrl: `data:x/y;base64,${Buffer.from(head).toString('base64')}` });

assert.equal(checkResource(base).row.title, 'Upper limb');
assert.equal(checkResource({ ...base, link: '', file: file('a.PDF', '%PDF-1.7') }).row.file.type, 'application/pdf');
for (const bad of [{ title: '' }, { category: 'Other' }, { link: 'javascript:alert(1)' }, { link: '' },
  { file: file('a.html', '<html>') }, { file: file('a.pdf', '<html>') }, { file: file('a.pdf', `%PDF${'x'.repeat(10e6)}`) }]) {
  assert.ok(checkResource({ ...base, ...bad }).error, JSON.stringify(Object.keys(bad)));
}
console.log('resources: OK');
