const test = require('node:test');
const assert = require('node:assert/strict');
const d = require('../.test-dist/game/role-dealer.js');
const r = require('../.test-dist/game/rules.js');

function deterministicRng(seed = 1) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

test('todos los presets recomendados generan listas de roles válidas', () => {
  for (let n = 5; n <= 10; n++) {
    const presets = d.RECOMMENDED_PRESETS[n];
    assert.ok(Array.isArray(presets) && presets.length >= 1, `Faltan presets para ${n}`);
    for (const preset of presets) {
      const roles = d.buildRoleList(n, preset.options);
      assert.equal(roles.length, n);
      assert.doesNotThrow(() => r.validateRoleSetup(n, roles));
    }
  }
});

test('rechaza combinaciones con demasiados roles especiales del Mal para 5 o 6 jugadores', () => {
  assert.throws(() => d.buildRoleList(5, { useMorgana: true, useMordred: true }), r.RuleError);
  assert.throws(() => d.buildRoleList(6, { useMorgana: true, useOberon: true }), r.RuleError);
});

test('dealRoles asigna exactamente un rol por jugador sin duplicados', () => {
  const playerIds = Array.from({ length: 10 }, (_, i) => `p${i + 1}`);
  const roles = d.buildRoleList(10, { usePercival: true, useMorgana: true, useMordred: true, useOberon: true });
  const dealt = d.dealRoles(playerIds, roles, deterministicRng(42));
  assert.equal(dealt.length, 10);
  assert.equal(new Set(dealt.map((a) => a.playerId)).size, 10);
  assert.doesNotThrow(() => r.validateRoleSetup(10, dealt.map((a) => a.role)));
});

test('generateRoomCode solo usa caracteres del alfabeto permitido por BD', () => {
  const rng = deterministicRng(12345);
  for (let i = 0; i < 50; i++) {
    const code = d.generateRoomCode(rng);
    assert.match(code, /^[A-HJ-NP-Z2-9]{6}$/);
  }
});

test('pickInitialLeaderIndex y generateRoomCode rechazan RNG inválido', () => {
  assert.throws(() => d.pickInitialLeaderIndex(5, () => 1), r.RuleError);
  assert.throws(() => d.generateRoomCode(() => -0.1), r.RuleError);
  assert.throws(() => d.pickInitialLeaderIndex(4, () => 0.2), r.RuleError);
});

test('ROLE_METADATA_ES cubre los 8 personajes oficiales', () => {
  for (const roleId of Object.keys(r.ROLE_SIDE)) {
    const meta = d.ROLE_METADATA_ES[roleId];
    assert.ok(meta, `Falta metadata para ${roleId}`);
    assert.equal(meta.side, r.ROLE_SIDE[roleId]);
    assert.ok(meta.name.length > 0 && meta.description.length > 0);
  }
});
