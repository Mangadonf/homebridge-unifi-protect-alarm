'use strict';
/*
 * Property-based (fuzz) tests: fast-check generates thousands of random inputs
 * for the functions that parse data coming from the console or the config.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const fc = require('fast-check');
const { decodeUpdatePacket, splitHost, normaliseFingerprint } = require('../lib/protect/client');
const { metaValue, armProfileFields, normaliseArmProfile } = require('../lib/protect/types');
const { deepMerge, sirenDuration } = require('../lib/accessories/devices');

const RUNS = { numRuns: 2000 };

function frame(format, deflated, payload) {
  const body = deflated ? zlib.deflateSync(payload) : payload;
  const header = Buffer.alloc(8);
  header.writeUInt8(1, 0);
  header.writeUInt8(format, 1);
  header.writeUInt8(deflated ? 1 : 0, 2);
  header.writeUInt32BE(body.length, 4);
  return Buffer.concat([header, body]);
}

test('decodeUpdatePacket: random bytes either decode or throw an Error', () => {
  fc.assert(
    fc.property(fc.uint8Array({ maxLength: 512 }), (bytes) => {
      try {
        assert.ok(Array.isArray(decodeUpdatePacket(Buffer.from(bytes))));
      } catch (err) {
        assert.ok(err instanceof Error);
      }
    }),
    RUNS,
  );
});

test('decodeUpdatePacket: well-formed frames round-trip', () => {
  const jsonFrame = fc.record({ kind: fc.constant(1), value: fc.jsonValue(), deflated: fc.boolean() });
  const textFrame = fc.record({ kind: fc.constant(2), value: fc.string(), deflated: fc.boolean() });
  const rawFrame = fc.record({ kind: fc.constant(3), value: fc.uint8Array({ maxLength: 64 }), deflated: fc.boolean() });
  fc.assert(
    fc.property(fc.array(fc.oneof(jsonFrame, textFrame, rawFrame), { maxLength: 4 }), (frames) => {
      const packet = Buffer.concat(frames.map(({ kind, value, deflated }) => {
        const payload = kind === 1 ? Buffer.from(JSON.stringify(value)) : Buffer.from(value);
        return frame(kind, deflated, payload);
      }));
      const decoded = decodeUpdatePacket(packet);
      assert.equal(decoded.length, frames.length);
      frames.forEach(({ kind, value }, i) => {
        if (kind === 1) {
          assert.deepEqual(decoded[i], JSON.parse(JSON.stringify(value)));
        } else if (kind === 2) {
          assert.equal(decoded[i], Buffer.from(value).toString('utf8'));
        } else {
          assert.deepEqual(new Uint8Array(decoded[i]), value);
        }
      });
    }),
    RUNS,
  );
});

test('splitHost: always returns a hostname and a valid port', () => {
  fc.assert(
    fc.property(fc.string(), (host) => {
      const { hostname, port } = splitHost(host);
      assert.equal(typeof hostname, 'string');
      assert.ok(Number.isInteger(port) && port >= 0);
    }),
    RUNS,
  );
  fc.assert(
    fc.property(fc.domain(), fc.integer({ min: 1, max: 65535 }), (name, port) => {
      assert.deepEqual(splitHost(`${name}:${port}`), { hostname: name, port });
      assert.deepEqual(splitHost(name), { hostname: name, port: 443 });
    }),
    RUNS,
  );
  fc.assert(
    fc.property(fc.ipV6(), fc.integer({ min: 1, max: 65535 }), (ip, port) => {
      assert.deepEqual(splitHost(`[${ip}]:${port}`), { hostname: ip, port });
    }),
    RUNS,
  );
});

test('normaliseFingerprint: upper-case hex only, idempotent', () => {
  fc.assert(
    fc.property(fc.oneof(fc.string(), fc.constant(undefined), fc.constant('')), (fp) => {
      const out = normaliseFingerprint(fp);
      if (!fp) {
        assert.equal(out, undefined);
        return;
      }
      assert.match(out, /^[0-9A-F]*$/);
      assert.equal(normaliseFingerprint(out || undefined), out || undefined);
    }),
    RUNS,
  );
});

test('sirenDuration: always one of the supported durations', () => {
  fc.assert(
    fc.property(fc.anything(), (value) => {
      let n;
      try {
        n = sirenDuration(value);
      } catch {
        return; // Number(Symbol()) throws by design of the language
      }
      assert.ok([5, 10, 20, 30].includes(n));
    }),
    RUNS,
  );
  fc.assert(
    fc.property(fc.double({ min: 0.001, max: 30, noNaN: true }), (value) => {
      assert.ok(sirenDuration(value) >= value);
    }),
    RUNS,
  );
});

test('deepMerge: never mutates its inputs or Object.prototype', () => {
  fc.assert(
    fc.property(fc.object(), fc.object({ withNullPrototype: false }), (base, patch) => {
      const before = [structuredClone(base), structuredClone(patch)];
      const merged = deepMerge(base, patch);
      assert.deepEqual([base, patch], before);
      for (const [k, v] of Object.entries(patch)) {
        if (['__proto__', 'constructor', 'prototype'].includes(k)) {
          assert.ok(!Object.hasOwn(merged, k));
          continue;
        }
        if (v !== undefined && !(v && typeof v === 'object' && !Array.isArray(v))) {
          assert.deepEqual(merged[k], v);
        }
      }
      assert.equal(Object.getPrototypeOf(merged), Object.prototype);
      assert.equal(({}).polluted, undefined);
    }),
    RUNS,
  );
  const merged = deepMerge({ a: { b: 1 } }, JSON.parse('{"__proto__":{"polluted":true},"a":{"c":2}}'));
  assert.deepEqual(merged.a, { b: 1, c: 2 });
  assert.equal(merged.polluted, undefined);
  assert.equal(({}).polluted, undefined);
});

test('arm profile parsing accepts any JSON without throwing', () => {
  const raw = fc.dictionary(
    fc.oneof(fc.constantFrom('id', 'title', 'state', 'activation_delay', 'activeBreachId', 'has_pin'), fc.string()),
    fc.jsonValue(),
  );
  fc.assert(
    fc.property(raw, fc.option(raw, { nil: undefined }), (r, base) => {
      armProfileFields(r);
      const p = normaliseArmProfile(r, base);
      if (p !== undefined) {
        assert.equal(typeof p.id, 'string');
        assert.equal(typeof p.state, 'string');
        assert.equal(typeof p.title, 'string');
      }
      metaValue(r, 'id');
    }),
    RUNS,
  );
});
