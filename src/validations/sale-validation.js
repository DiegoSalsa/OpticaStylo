import { AppError } from "../utils/app-error.js";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const SALE_STATUSES = Object.freeze([
  "QUOTATION",
  "PENDING",
  "PAID",
  "IN_PREPARATION",
  "READY",
  "DELIVERED",
  "CANCELLED",
]);
export const PAYMENT_METHODS = Object.freeze([
  "CASH",
  "BANK_TRANSFER",
  "MERCADO_PAGO",
  "TRANSBANK",
  "GETNET",
]);
export const SALE_OPERATIONS = Object.freeze(["QUOTATION", "SALE"]);
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;
const MAX_DISCOUNT_REASON_LENGTH = 300;
const LENS_MOUNT_SOURCES = new Set(["SOLD_FRAME", "CUSTOMER_FRAME"]);

function fail(message) {
  throw new AppError({ code: "INVALID_SALE_DATA", message, status: 400 });
}

export function validateSaleId(value, label = "venta") {
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) {
    fail(`El identificador de la ${label} no es válido.`);
  }
  return value.toLowerCase();
}

function optionalId(value, label) {
  if (value == null) return null;
  return validateSaleId(value, label);
}

function lensMount(value, index) {
  if (value == null) return null;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    fail(`La montura de los cristales en la posición ${index + 1} no es válida.`);
  }
  const source = typeof value.source === "string" ? value.source.trim().toUpperCase() : "";
  if (!LENS_MOUNT_SOURCES.has(source)) {
    fail(`Debe indicar una montura vendida o la montura del cliente para los cristales en la posición ${index + 1}.`);
  }
  if (source === "CUSTOMER_FRAME") {
    if (value.frameProductId != null) {
      fail(`La montura del cliente no debe apuntar a un producto en la posición ${index + 1}.`);
    }
    return { frameProductId: null, source };
  }
  return {
    frameProductId: validateSaleId(value.frameProductId, "montura"),
    source,
  };
}

function items(value) {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100) {
    fail("La venta debe incluir entre 1 y 100 productos diferentes.");
  }
  const normalized = value.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      fail(`El producto en la posición ${index + 1} no es válido.`);
    }
    if (
      !Number.isInteger(item.quantity) ||
      item.quantity < 1 ||
      item.quantity > 1000
    ) {
      fail(
        `La cantidad del producto en la posición ${index + 1} no es válida.`,
      );
    }
    return {
      mount: lensMount(item.mount, index),
      productId: validateSaleId(item.productId, "producto"),
      quantity: item.quantity,
    };
  });
  if (
    new Set(normalized.map((item) => item.productId)).size !== normalized.length
  ) {
    fail("Un producto no puede repetirse en la misma venta.");
  }
  return normalized;
}

function opticalAdditions(value) {
  if (value == null || (Array.isArray(value) && value.length === 0)) return [];
  fail("Los adicionales deben agregarse desde el catálogo con su precio controlado.");
}

function discount(value) {
  if (value == null) return null;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    fail("El descuento no es válido.");
  }
  if (value.amountCents === 0) {
    if (value.reason || value.authorizationId) {
      fail("El motivo y la autorización solo corresponden cuando existe un descuento.");
    }
    return null;
  }
  if (!Number.isSafeInteger(value.amountCents) || value.amountCents <= 0) {
    fail("El descuento debe ser un entero positivo expresado en pesos chilenos.");
  }
  const reason = typeof value.reason === "string"
    ? value.reason.trim().replace(/\s+/g, " ")
    : "";
  if (!reason || reason.length > MAX_DISCOUNT_REASON_LENGTH) {
    fail(`El descuento requiere un motivo de hasta ${MAX_DISCOUNT_REASON_LENGTH} caracteres.`);
  }
  return {
    amountCents: value.amountCents,
    authorizationId: validateSaleId(value.authorizationId, "autorización de descuento"),
    reason,
  };
}

export function validateSaleDraftInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    fail("El cuerpo de la solicitud no es válido.");
  }
  const prescriptionId = optionalId(input.prescriptionId, "receta");
  const externalPrescriptionId = optionalId(input.externalPrescriptionId, "receta externa");
  if (prescriptionId && externalPrescriptionId) {
    fail("Debe seleccionar una receta interna o externa, no ambas.");
  }

  const patientId = optionalId(input.patientId, "paciente");
  if ((prescriptionId || externalPrescriptionId) && !patientId) {
    fail("Debe seleccionar al paciente de la receta.");
  }

  if (input.discount == null && (input.discountCents ?? 0) === 0 && input.discountReason) {
    fail("El motivo solo corresponde cuando existe un descuento.");
  }
  const normalizedDiscount = input.discount == null && (input.discountCents ?? 0) === 0
    ? null
    : discount(input.discount ?? {
        amountCents: input.discountCents,
        authorizationId: input.discountAuthorizationId,
        reason: input.discountReason,
      });
  const expectedTotalCents = input.expectedTotalCents;
  if (expectedTotalCents != null && (!Number.isSafeInteger(expectedTotalCents) || expectedTotalCents <= 0)) {
    fail("El total revisado debe ser un entero positivo en pesos chilenos.");
  }

  return {
    customerId: optionalId(input.customerId, "cliente"),
    cashSessionId: optionalId(input.cashSessionId, "sesión de caja"),
    branchId: optionalId(input.branchId, "sucursal"),
    discount: normalizedDiscount,
    discountCents: normalizedDiscount?.amountCents ?? 0,
    discountReason: normalizedDiscount?.reason ?? null,
    ...(expectedTotalCents != null ? { expectedTotalCents } : {}),
    externalPrescriptionId,
    items: items(input.items),
    opticalAdditions: opticalAdditions(input.opticalAdditions),
    patientId,
    prescriptionId,
  };
}

export function validateReceiptInput(input) {
  if (input == null) return { email: null, paymentId: null };
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    fail("El cuerpo de la solicitud no es válido.");
  }
  let email = null;
  if (input.email != null && input.email !== "") {
    email = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      fail("El correo del comprobante no es válido.");
    }
  }
  return {
    email,
    paymentId: optionalId(input.paymentId, "abono"),
  };
}

export function validateSaleStatusInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    fail("El cuerpo de la solicitud no es válido.");
  }
  const status =
    typeof input.status === "string" ? input.status.trim().toUpperCase() : "";
  if (
    !SALE_STATUSES.includes(status) ||
    ["QUOTATION", "PENDING", "PAID"].includes(status)
  ) {
    fail("El estado solicitado no puede asignarse manualmente.");
  }
  let cancellationReason = null;
  if (status === "CANCELLED") {
    cancellationReason =
      typeof input.cancellationReason === "string"
        ? input.cancellationReason.trim().replace(/\s+/g, " ")
        : "";
    if (!cancellationReason || cancellationReason.length > 500) {
      fail("La cancelación requiere un motivo de hasta 500 caracteres.");
    }
  } else if (Object.hasOwn(input, "cancellationReason")) {
    fail("El motivo solo corresponde al estado CANCELLED.");
  }
  return { cancellationReason, status };
}

export function validateSalePaymentInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    fail("El cuerpo de la solicitud no es válido.");
  }
  if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0 || input.amountCents > 1_000_000_000) {
    fail("El abono debe ser un entero positivo expresado en pesos chilenos.");
  }
  const paymentMethod =
    typeof input.paymentMethod === "string"
      ? input.paymentMethod.trim().toUpperCase()
      : "";
  if (!PAYMENT_METHODS.includes(paymentMethod)) {
    fail(`El medio de pago debe ser uno de: ${PAYMENT_METHODS.join(", ")}.`);
  }
  if (paymentMethod === "MERCADO_PAGO") {
    fail("Mercado Pago solo puede acreditarse mediante su checkout y webhook seguro.");
  }
  let reference = null;
  if (input.reference != null) {
    reference =
      typeof input.reference === "string" ? input.reference.trim() : "";
    if (!reference || reference.length > 200) {
      fail("La referencia debe tener entre 1 y 200 caracteres.");
    }
  }
  if (["BANK_TRANSFER", "TRANSBANK", "GETNET"].includes(paymentMethod) && !reference) {
    fail("Este medio de pago requiere una referencia o folio.");
  }
  let cashReceivedCents = null;
  let changeCents = null;
  if (paymentMethod === "CASH") {
    if (!Number.isSafeInteger(input.cashReceivedCents) || input.cashReceivedCents < input.amountCents || input.cashReceivedCents > 1_000_000_000) {
      fail("El monto recibido en efectivo debe cubrir el abono.");
    }
    cashReceivedCents = input.cashReceivedCents;
    changeCents = cashReceivedCents - input.amountCents;
  } else if (input.cashReceivedCents != null || input.changeCents != null) {
    fail("El monto recibido y el vuelto solo corresponden al efectivo.");
  }
  return {
    amountCents: input.amountCents,
    cashSessionId: optionalId(input.cashSessionId, "sesión de caja"),
    cashReceivedCents,
    changeCents,
    paymentMethod,
    reference,
  };
}

export function validateSalePaymentsInput(input) {
  if (!Array.isArray(input?.payments)) return { payments: [validateSalePaymentInput(input)], cashSessionId: optionalId(input?.cashSessionId,"sesión de caja") };
  if (input.payments.length < 1 || input.payments.length > 4) fail("Un cobro dividido admite entre 1 y 4 medios.");
  const cashSessionId=optionalId(input.cashSessionId,"sesión de caja");
  const payments=input.payments.map((p)=>validateSalePaymentInput({...p,cashSessionId}));
  if(new Set(payments.map((p)=>p.paymentMethod)).size!==payments.length) fail("Agrupe los importes de un mismo medio en una sola línea.");
  return {payments,cashSessionId};
}

export function validateSaleOperation(value) {
  if (value == null) return "QUOTATION";
  const operation = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (!SALE_OPERATIONS.includes(operation)) {
    fail("La operación comercial no es válida.");
  }
  return operation;
}

export function validateSaleListQuery(searchParams) {
  const page = Number(searchParams.get("page") ?? "1");
  const pageSize = Number(
    searchParams.get("pageSize") ?? String(DEFAULT_PAGE_SIZE),
  );
  const rawStatus = searchParams.get("status");
  const status = rawStatus ? rawStatus.trim().toUpperCase() : null;
  const rawCustomerId = searchParams.get("customerId");
  const search = (searchParams.get("search") ?? "").trim().replace(/\s+/g, " ");
  const rawOrigin = (searchParams.get("origin") ?? "").trim().toUpperCase();
  const origin = ({ WEB: "ONLINE", POS: "IN_STORE" })[rawOrigin] ?? (rawOrigin || null);
  const view = searchParams.get("view") || null;
  const paymentState = searchParams.get("paymentState") || null;
  const quotationState = searchParams.get("quotationState") || null;

  if (!Number.isInteger(page) || page < 1) fail("La página no es válida.");
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > MAX_PAGE_SIZE) {
    fail(`El tamaño de página debe estar entre 1 y ${MAX_PAGE_SIZE}.`);
  }
  if (status && !SALE_STATUSES.includes(status))
    fail("El estado no es válido.");
  if (search.length > 100) fail("La búsqueda no puede superar 100 caracteres.");
  if (origin && !["ONLINE", "IN_STORE"].includes(origin)) fail("El origen no es válido.");
  if (view && !["active", "delivered", "history", "pos-sales", "quotations"].includes(view)) fail("La vista de pedidos no es válida.");
  if (paymentState && !["unpaid", "partial", "paid"].includes(paymentState)) fail("El estado de cobro no es válido.");
  if (quotationState && (view !== "quotations" || !["current", "expired", "cancelled", "approval"].includes(quotationState))) fail("El estado de cotización no es válido.");

  return {
    customerId: rawCustomerId ? validateSaleId(rawCustomerId, "cliente") : null,
    branchId: searchParams.get("branchId") ? validateSaleId(searchParams.get("branchId"), "sucursal") : null,
    page,
    pageSize,
    origin,
    search,
    status,
    view,
    ...(paymentState ? { paymentState } : {}),
    ...(quotationState ? { quotationState } : {}),
  };
}
