import assert from "node:assert/strict";
import test from "node:test";
import { countQuantity, projectMovement } from "../../src/app/app/inventario/inventory-movement-model.js";

test("distingue cantidad vacía e inválida de un cero explícito", () => {
  assert.equal(countQuantity(""), null);
  assert.equal(countQuantity("-1"), null);
  assert.equal(countQuantity("1.5"), null);
  assert.equal(countQuantity("1000001"), null);
  assert.equal(countQuantity("0"), 0);
  assert.equal(countQuantity("12"), 12);
});

test("proyecta cantidades resultantes y detecta operaciones que afectan reservas", () => {
  const stock = { onHand: 10, reserved: 5 };
  assert.deepEqual(projectMovement(stock, "ENTRY", "3"), { quantity: 3, onHand: 13, available: 8, valid: true });
  assert.deepEqual(projectMovement(stock, "EXIT", "3"), { quantity: 3, onHand: 7, available: 2, valid: true });
  assert.deepEqual(projectMovement(stock, "ADJUST", "6"), { quantity: 6, onHand: 6, available: 1, valid: true });
  assert.equal(projectMovement(stock, "EXIT", "6").valid, false);
  assert.equal(projectMovement(stock, "ADJUST", "4").valid, false);
  assert.equal(projectMovement(stock, "ENTRY", "0"), null);
  assert.equal(projectMovement(stock, "ENTRY", ""), null);
});
