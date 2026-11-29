export const movementNames = {
  COUNT: "Conteo inicial", ENTRY: "Ingreso", EXIT: "Salida", ADJUST: "Ajuste",
  RESERVE: "Reserva", RELEASE: "Liberación", EXPIRE: "Vencimiento", SALE: "Venta",
  TRANSFER_OUT: "Despacho de traslado", TRANSFER_IN: "Recepción de traslado", TRANSFER_RETURN: "Devolución de traslado",
};

export function countQuantity(value) {
  const quantity = /^\d+$/.test(value) ? Number(value) : NaN;
  return Number.isSafeInteger(quantity) && quantity <= 1_000_000 ? quantity : null;
}

export function projectMovement(stock, kind, entered) {
  const quantity = countQuantity(entered);
  if (quantity === null) return null;
  const absolute = kind === "COUNT" || kind === "ADJUST";
  if (!absolute && quantity === 0) return null;
  const onHand = absolute ? quantity : stock.onHand + (kind === "ENTRY" ? quantity : -quantity);
  return { quantity, onHand, available: onHand - stock.reserved, valid: onHand >= stock.reserved && onHand <= 1_000_000_000 };
}
