import assert from "node:assert/strict";
import test from "node:test";

import { normalizeChileanRut } from "../../src/utils/chilean-rut.js";

test("UNI-01 · normaliza un RUT chileno válido", () => {
  assert.equal(normalizeChileanRut("12.345.678-5"), "12345678-5");
});

test("UNI-05 · normaliza el dígito verificador K", () => {
  assert.equal(normalizeChileanRut("10.000.013-k"), "10000013-K");
});

test("UNI-06 · rechaza un RUT con dígito incorrecto", () => {
  assert.equal(normalizeChileanRut("12.345.678-0"), null);
});
