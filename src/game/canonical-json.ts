/**
 * Deterministic canonical JSON serialization for idempotency request hashing.
 * Keys in plain objects are sorted lexicographically so equivalent payloads
 * produce identical canonical representations and SHA-256 digests.
 */

export function canonicalJsonStringify(value: unknown): string {
  const seen = new WeakSet<object>();

  const normalize = (input: unknown): unknown => {
    if (input === null) return null;
    if (typeof input === 'boolean' || typeof input === 'string') return input;
    if (typeof input === 'number') {
      if (!Number.isFinite(input)) {
        throw new Error('No se permiten números no finitos en un comando canónico.');
      }
      return Object.is(input, -0) ? 0 : input;
    }
    if (typeof input === 'undefined' || typeof input === 'function' || typeof input === 'symbol' || typeof input === 'bigint') {
      throw new Error(`Tipo no serializable en comando canónico: ${typeof input}.`);
    }
    if (typeof input === 'object') {
      if (seen.has(input)) {
        throw new Error('No se permiten referencias circulares en un comando canónico.');
      }
      seen.add(input);
      try {
        if (Array.isArray(input)) {
          return input.map((item) => normalize(item));
        }
        const proto = Object.getPrototypeOf(input);
        if (proto !== Object.prototype && proto !== null) {
          throw new Error('Solo se permiten objetos planos en un comando canónico.');
        }
        const record = input as Record<string, unknown>;
        const sorted: Record<string, unknown> = {};
        for (const key of Object.keys(record).sort()) {
          const prop = record[key];
          if (prop === undefined) continue;
          sorted[key] = normalize(prop);
        }
        return sorted;
      } finally {
        seen.delete(input);
      }
    }
    throw new Error('Valor no soportado en serialización canónica.');
  };

  return JSON.stringify(normalize(value));
}
