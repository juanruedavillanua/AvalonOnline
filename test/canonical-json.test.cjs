const test = require('node:test');
const assert = require('node:assert/strict');
const { canonicalJsonStringify } = require('../.test-dist/game/canonical-json.js');

test('canonicalJsonStringify es independiente del orden de claves', () => {
  const a = { z: 1, a: { d: true, b: [3, 2, 1] }, m: null };
  const b = { m: null, a: { b: [3, 2, 1], d: true }, z: 1 };
  assert.equal(canonicalJsonStringify(a), canonicalJsonStringify(b));
  assert.equal(canonicalJsonStringify(a), '{"a":{"b":[3,2,1],"d":true},"m":null,"z":1}');
});

test('canonicalJsonStringify normaliza -0 y omite propiedades undefined', () => {
  assert.equal(canonicalJsonStringify({ a: -0, b: undefined, c: 'ok' }), '{"a":0,"c":"ok"}');
});

test('canonicalJsonStringify rechaza NaN, Infinity, undefined raíz y referencias circulares', () => {
  assert.throws(() => canonicalJsonStringify(Number.NaN));
  assert.throws(() => canonicalJsonStringify(Number.POSITIVE_INFINITY));
  assert.throws(() => canonicalJsonStringify(undefined));
  const cyclic = {};
  cyclic.self = cyclic;
  assert.throws(() => canonicalJsonStringify(cyclic), /circular/);
});
