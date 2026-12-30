// Run with: node --test desktop/links.test.js
const test = require('node:test');
const assert = require('node:assert');
const { parseLink, hash, isLocal } = require('./links');

const PUBLIC = 'https://hub/folio/';

test('accepts app links and links to the hub', () => {
  for (const url of ['folio://passage/5', 'folio://passage/5/', `${PUBLIC}#/passage/5`]) {
    assert.strictEqual(hash(parseLink(url, PUBLIC)), '#/passage/5', url);
  }
  assert.strictEqual(hash(parseLink('folio://block/12', '')), '#/block/12');
});

test('refuses everything else', () => {
  for (const url of [
    undefined, '', 'folio://', 'folio://book/1', "folio://passage/5';alert(1)//",
    'folio://passage/5\n', 'folio://passage/-5', 'https://evil/folio/#/passage/5',
    `${PUBLIC}#/book/1`,
  ]) assert.strictEqual(parseLink(url, PUBLIC), null, String(url));
  assert.strictEqual(parseLink(`${PUBLIC}#/passage/5`, ''), null);
});

test('asks the local backend for the passage or block', async () => {
  const asked = [];
  const answer = (ok) => async (url) => { asked.push(url); return { ok }; };
  assert.strictEqual(await isLocal({ kind: 'passage', id: '5' }, 'http://l/folio', answer(true)), true);
  assert.strictEqual(await isLocal({ kind: 'block', id: '6' }, 'http://l/folio', answer(false)), false);
  assert.deepStrictEqual(asked, ['http://l/folio/api/passages/5', 'http://l/folio/api/blocks/6']);
  assert.strictEqual(await isLocal({ kind: 'block', id: '6' }, 'http://l/folio',
    async () => { throw new Error('ECONNREFUSED'); }), false);
});
