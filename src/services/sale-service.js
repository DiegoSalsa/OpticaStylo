import { operationBranch } from "../auth/branch-identity.js";
import { createHash } from "node:crypto";
import { verifyPassword } from "../auth/password.js";
import { PERMISSIONS } from "../auth/permissions.js";
import { assertSaleBranch, saleBranchScope } from "../auth/sale-branch-access.js";
import { requirePermissions } from "../auth/require-permission.js";
import {
  beginDiscountAuthorizationAttempt,
  completeDiscountAuthorizationAttempt,
} from "../repositories/discount-authorization-repository.js";
import { createDiscountAuthorizationGrant } from "../repositories/discount-authorization-grant-repository.js";
import {
  changeSaleStatus as changeSaleStatusRepository,
  confirmSale as confirmSaleRepository,
  createSale as createSaleRepository,
  countSalesByStatus,
  findReceiptBySaleId,
  findSaleById,
  findSalePaymentBatch,
  issueSaleReceipt as issueSaleReceiptRepository,
  listSaleEvents,
  listSales,
  registerSalePayment as registerSalePaymentRepository,
  updateSaleDraft as updateSaleDraftRepository,
} from "../repositories/sale-repository.js";
import { findUserForPermissionAuthorization } from "../repositories/user-repository.js";
import { enqueueQuotationEmail, listQuotationEmails } from "../repositories/transactional-email-repository.js";
import { getTransactionalEmailDiagnostic } from "../config/transactional-email.js";
import { AppError } from "../utils/app-error.js";
import { quotationDocumentData, quotationState } from "../utils/quotation-data.js";
import { createQuotationPdf } from "../utils/quotation-pdf.js";
import { expireInventoryReservations, inventoryBranchAccess } from "../repositories/inventory-repository.js";
import {
  validateReceiptInput,
  validateSaleDraftInput,
  validateSaleId,
  validateSaleListQuery,
  validateSaleOperation,
  validateSalePaymentsInput,
  validateSaleStatusInput,
} from "../validations/sale-validation.js";
import { validateDiscountAuthorizationInput } from "../validations/discount-authorization-validation.js";

const REPOSITORY_ERRORS = Object.freeze({
  SHIPMENT_CANCELLATION_REQUIRES_REVIEW: ["SHIPMENT_CANCELLATION_REQUIRES_REVIEW", "La OT requiere revisión logística. Cancelar la venta no cancela el transporte ni autoriza reponer stock.", 409],
  SHIPMENT_DELIVERY_REQUIRES_TRACKING: ["SHIPMENT_DELIVERY_REQUIRES_TRACKING", "La entrega del despacho debe verificarse mediante seguimiento del transportista.", 409],
  CUSTOMER_NOT_FOUND: ["CUSTOMER_NOT_FOUND", "No se encontró el cliente de la venta.", 404],
  CASH_REGISTER_CLOSED: ["CASH_REGISTER_CLOSED", "Abre una caja de esta sucursal antes de registrar el cobro.", 409],
  DISCOUNT_EXCEEDS_SUBTOTAL: ["DISCOUNT_EXCEEDS_SUBTOTAL", "El descuento debe ser menor que el subtotal de la venta.", 409],
  DISCOUNT_EXCEEDS_TOTAL: ["DISCOUNT_EXCEEDS_TOTAL", "El descuento debe ser menor que el total de la venta.", 409],
  DISCOUNT_AUTHORIZATION_INVALID: ["DISCOUNT_AUTHORIZATION_INVALID", "La autorización de descuento venció, ya fue utilizada o no coincide con esta operación.", 409],
  RECEIPT_PAYMENT_REQUIRED: ["RECEIPT_PAYMENT_REQUIRED", "El comprobante de un abono debe identificar el pago registrado.", 409],
  EXTERNAL_PRESCRIPTION_NOT_FOUND: ["EXTERNAL_PRESCRIPTION_NOT_FOUND", "No se encontró la receta externa indicada.", 404],
  EXTERNAL_PRESCRIPTION_NOT_USABLE: ["EXTERNAL_PRESCRIPTION_NOT_USABLE", "La receta externa debe pertenecer al cliente y paciente de la venta.", 409],
  INVALID_STATUS_TRANSITION: ["INVALID_SALE_STATUS_TRANSITION", "La venta no admite ese cambio de estado.", 409],
  INVALID_LENS_MOUNT: ["INVALID_LENS_MOUNT", "Los cristales deben vincularse a una montura incluida en la venta.", 409],
  LENS_MOUNT_REQUIRED: ["LENS_MOUNT_REQUIRED", "Debe indicar la montura vendida o la montura del cliente para los cristales.", 409],
  PATIENT_NOT_FOUND: ["PATIENT_NOT_FOUND", "No se encontró el paciente de la venta.", 404],
  PAYMENT_ATTEMPT_ACTIVE: ["PAYMENT_ATTEMPT_ACTIVE", "Existe un cobro electrónico pendiente para esta venta.", 409],
  PAYMENT_EXCEEDS_BALANCE: ["PAYMENT_EXCEEDS_BALANCE", "El abono supera el saldo pendiente.", 409],
  PAYMENT_NOT_FOUND: ["PAYMENT_NOT_FOUND", "No se encontró el abono indicado para el comprobante.", 404],
  PAYMENT_METHOD_MISMATCH: ["PAYMENT_METHOD_MISMATCH", "El checkout de Mercado Pago no admite combinar cobros manuales.", 409],
  PRESCRIPTION_NOT_FOUND: ["PRESCRIPTION_NOT_FOUND", "No se encontró la receta indicada.", 404],
  PRESCRIPTION_NOT_USABLE: ["PRESCRIPTION_NOT_USABLE", "La receta debe estar activa y utilizable.", 409],
  PRESCRIPTION_PATIENT_MISMATCH: ["PRESCRIPTION_PATIENT_MISMATCH", "La receta no pertenece al paciente seleccionado.", 409],
  PRODUCT_INACTIVE: ["PRODUCT_INACTIVE", "La venta contiene un producto inactivo.", 409],
  PRODUCT_NOT_FOUND: ["PRODUCT_NOT_FOUND", "No se encontró uno de los productos.", 404],
  QUOTATION_EXPIRED: ["QUOTATION_EXPIRED", "La cotización venció y debe actualizarse.", 409],
  RECEIPT_NOT_AVAILABLE: ["RECEIPT_NOT_AVAILABLE", "El comprobante requiere una venta confirmada.", 409],
  SALE_HAS_PAYMENTS: ["SALE_HAS_PAYMENTS", "Una venta con abonos no puede cancelarse por este flujo.", 409],
  SALE_NOT_CANCELLABLE: ["SALE_NOT_CANCELLABLE", "La venta ya no puede cancelarse.", 409],
  SALE_NOT_CONFIRMABLE: ["SALE_NOT_CONFIRMABLE", "Solo una cotización puede confirmarse.", 409],
  SALE_NOT_EDITABLE: ["SALE_NOT_EDITABLE", "Solo una cotización puede editarse.", 409],
  SALE_NOT_FOUND: ["SALE_NOT_FOUND", "No se encontró la venta.", 404],
  SALE_NOT_PAYABLE: ["SALE_NOT_PAYABLE", "Solo una venta pendiente puede recibir abonos.", 409],
  SALE_PRICE_CHANGED: ["SALE_PRICE_CHANGED", "Los precios cambiaron. Revisa el total actualizado antes de continuar.", 409],
  QUOTATION_NOT_EMAILABLE: ["QUOTATION_NOT_EMAILABLE", "Solo las cotizaciones vigentes pueden enviarse por correo.", 409],
  QUOTATION_EMAIL_PROCESSING: ["QUOTATION_EMAIL_PROCESSING", "Se está enviando la cotización. Intenta realizar el cambio de nuevo en unos segundos.", 409],
  UNEXPECTED_LENS_MOUNT: ["UNEXPECTED_LENS_MOUNT", "Solo los cristales pueden tener una montura asociada.", 409],
});

function throwRepositoryReason(reason) {
  const [code, message, status] = REPOSITORY_ERRORS[reason] ?? [
    "SALE_OPERATION_REJECTED", "No fue posible realizar la operación comercial.", 409,
  ];
  throw new AppError({ code, message, status });
}

function unwrap(result) {
  if (result.reason) throwRepositoryReason(result.reason);
  return result.sale;
}

async function authorizeDiscountRequest(input, actor, dependencies, branchId) {
  const findAuthorizer = dependencies.findDiscountAuthorizer ?? findUserForPermissionAuthorization;
  const passwordVerifier = dependencies.verifyPassword ?? verifyPassword;
  const beginAttempt = dependencies.beginDiscountAuthorizationAttempt
    ?? beginDiscountAuthorizationAttempt;
  const completeAttempt = dependencies.completeDiscountAuthorizationAttempt
    ?? completeDiscountAuthorizationAttempt;
  const attempt = await beginAttempt({
    attemptedBy: actor.userId,
    authorizerEmail: input.authorizerEmail,
  });
  if (!attempt.allowed) {
    throw new AppError({
      code: "DISCOUNT_AUTHORIZATION_RATE_LIMITED",
      message: "Se alcanzó el límite temporal de intentos para autorizar descuentos.",
      status: 429,
    });
  }

  let authorizer = null;
  let authorized = false;
  try {
    authorizer = await findAuthorizer(
      input.authorizerEmail,
      PERMISSIONS.SALES_DISCOUNTS_AUTHORIZE,
      branchId,
    );
    const passwordIsValid = authorizer
      ? await passwordVerifier(input.authorizerPassword, authorizer.passwordHash)
      : false;
    const isLocked = authorizer?.lockedUntil && authorizer.lockedUntil > new Date();
    authorized = Boolean(
      authorizer && authorizer.isActive && !isLocked && passwordIsValid,
    );
  } finally {
    await completeAttempt(attempt.attemptId, {
      authorizerUserId: authorizer?.id ?? null,
      succeeded: authorized,
    });
  }
  if (!authorized) {
    throw new AppError({
      code: "DISCOUNT_AUTHORIZATION_FAILED",
      message: "Las credenciales no permiten autorizar descuentos.",
      status: 403,
    });
  }
  return authorizer.id;
}

export async function createSale(input, actor, dependencies = {}) {
  requirePermissions(actor, [PERMISSIONS.SALES_CREATE]);
  const draft = validateSaleDraftInput(input);
  const operation = validateSaleOperation(input.operation);
  if (!dependencies.createSale) {
    await expireInventoryReservations();
    await inventoryBranchAccess(actor, draft.branchId);
  }
  return unwrap(await (dependencies.createSale ?? createSaleRepository)(
    draft,
    actor.userId,
    {
      requestKey: dependencies.requestKey ?? null,
      status: operation === "SALE" ? "PENDING" : "QUOTATION",
      actor,
    },
  ));
}

export async function grantDiscountAuthorization(input, actor, dependencies = {}) {
  requirePermissions(actor, [PERMISSIONS.SALES_CREATE]);
  const request = validateDiscountAuthorizationInput(input);
  const branchId = dependencies.createDiscountAuthorizationGrant ? input.branchId : await operationBranch(actor, input.branchId);
  const authorizedBy = await authorizeDiscountRequest(request, actor, dependencies, branchId);
  const currentDate = dependencies.currentDate ?? new Date();
  const expiresAt = new Date(currentDate.getTime() + 5 * 60 * 1000);
  return (dependencies.createDiscountAuthorizationGrant
    ?? createDiscountAuthorizationGrant)({
    amountCents: request.amountCents,
    authorizedBy,
    branchId,
    expiresAt,
    reason: request.reason,
    requestedBy: actor.userId,
  }, ...(dependencies.createDiscountAuthorizationGrant ? [] : [actor]));
}

export async function getSale(saleId, actor, dependencies = {}) {
  requirePermissions(actor, [PERMISSIONS.SALES_READ]);
  const id = validateSaleId(saleId);
  const sale = await (dependencies.findSaleById ?? findSaleById)(id);
  if (!sale) throwRepositoryReason("SALE_NOT_FOUND");
  if (!dependencies.findSaleById) await assertSaleBranch(sale,actor);
  return sale;
}

export async function getSaleList(searchParams, actor, dependencies = {}) {
  requirePermissions(actor, [PERMISSIONS.SALES_READ]);
  const query=validateSaleListQuery(searchParams);
  return (dependencies.listSales ?? listSales)({...query,...(!dependencies.listSales?await saleBranchScope(actor,query.branchId):{})});
}

export async function getSaleSummary(searchParams, actor, dependencies = {}) {
  requirePermissions(actor, [PERMISSIONS.SALES_READ]);
  const query=validateSaleListQuery(searchParams);
  return (dependencies.countSalesByStatus ?? countSalesByStatus)({...query,...(!dependencies.countSalesByStatus?await saleBranchScope(actor,query.branchId):{})});
}

export async function updateSaleDraft(saleId, input, actor, dependencies = {}) {
  requirePermissions(actor, [PERMISSIONS.SALES_UPDATE]);
  const draft = validateSaleDraftInput(input);
  if (!dependencies.updateSaleDraft) {
    const current = await getSale(saleId, actor);
    if (current.branchId) await inventoryBranchAccess(actor, current.branchId);
    await inventoryBranchAccess(actor, draft.branchId);
  }
  return unwrap(await (dependencies.updateSaleDraft ?? updateSaleDraftRepository)(
    validateSaleId(saleId), draft, actor.userId, actor,
  ));
}

export async function confirmSale(saleId, actor, dependencies = {}) {
  requirePermissions(actor, [PERMISSIONS.SALES_UPDATE]);
  if (!dependencies.confirmSale) {
    await expireInventoryReservations();
    const current = await getSale(saleId, actor);
    if (current.branchId) await inventoryBranchAccess(actor, current.branchId);
  }
  return unwrap(await (dependencies.confirmSale ?? confirmSaleRepository)(
    validateSaleId(saleId), actor.userId, actor,
  ));
}

export async function registerSalePayment(saleId, input, actor, dependencies = {}) {
  requirePermissions(actor, [PERMISSIONS.SALES_PAYMENTS_REGISTER]);
  if (!dependencies.registerSalePayment && !dependencies.requestKey) throw new AppError({code:"IDEMPOTENCY_KEY_REQUIRED",message:"El cobro requiere identificador de operación.",status:400});
  if (!dependencies.registerSalePayment) {
    await expireInventoryReservations();
    const current = await getSale(saleId, actor);
    if (current.branchId) await inventoryBranchAccess(actor, current.branchId);
    if (current.origin === "IN_STORE" || input?.cashSessionId || input?.paymentMethod === "CASH" || input?.payments?.some((p)=>p.paymentMethod === "CASH")) requirePermissions(actor,["cash.operate"]);
  }
  const result = await (dependencies.registerSalePayment ?? registerSalePaymentRepository)(
    validateSaleId(saleId), validateSalePaymentsInput(input), actor.userId,
    { requestKey: dependencies.requestKey ?? null, actor },
  );
  const sale = unwrap(result);
  return result.paymentIds ? { ...sale, registeredPaymentIds: result.paymentIds } : sale;
}

export async function getSalePaymentBatch(saleId, requestKey, actor) {
  requirePermissions(actor, [PERMISSIONS.SALES_READ, PERMISSIONS.SALES_PAYMENTS_REGISTER]);
  if (!requestKey) throw new AppError({ code: "IDEMPOTENCY_KEY_REQUIRED", message: "El cobro requiere identificador de operación.", status: 400 });
  const result = await findSalePaymentBatch(validateSaleId(saleId), requestKey, actor.userId);
  if (!result) throwRepositoryReason("SALE_NOT_FOUND");
  await assertSaleBranch(result.sale, actor);
  return result;
}

function quotationRecipient(value) {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (email.length > 254 || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email)) {
    throw new AppError({ code: "INVALID_QUOTATION_EMAIL", message: "Indica un correo válido para enviar la cotización.", status: 400 });
  }
  return email;
}

function quotationEmailStatus(email) {
  return {
    createdAt: email.createdAt,
    deliveryMode: email.deliveryMode,
    id: email.id,
    lastError: email.lastError,
    nextAttemptAt: email.nextAttemptAt,
    recipientEmail: email.recipientEmail,
    sentAt: email.sentAt,
    skipReason: email.skipReason,
    status: email.status,
    version: email.payload.version,
  };
}

export async function getQuotationEmails(saleId, actor, dependencies = {}) {
  const sale = await getSale(saleId, actor, dependencies);
  if (!quotationState(sale)) throwRepositoryReason("QUOTATION_NOT_EMAILABLE");
  const email = getTransactionalEmailDiagnostic(dependencies.environment);
  const history = await (dependencies.listEmails ?? listQuotationEmails)(sale.id);
  return { available: email.ready && email.mode !== "disabled", mode: email.mode, history: history.map(quotationEmailStatus) };
}

export async function sendQuotationEmail(saleId, input, actor, dependencies = {}) {
  requirePermissions(actor, [PERMISSIONS.SALES_READ, PERMISSIONS.SALES_UPDATE]);
  const sale = await getSale(saleId, actor, dependencies);
  if (quotationState(sale) !== "current") throwRepositoryReason("QUOTATION_NOT_EMAILABLE");
  const version = new Date(sale.updatedAt).toISOString();
  if (input?.version !== version) {
    throw new AppError({ code: "QUOTATION_VERSION_CHANGED", message: "La cotización cambió. Vuelve a abrir el detalle antes de enviarla.", status: 409 });
  }
  const recipientEmail = quotationRecipient(input?.email ?? sale.customer?.email);
  const email = getTransactionalEmailDiagnostic(dependencies.environment);
  if (!email.ready || email.mode === "disabled") {
    throw new AppError({ code: "QUOTATION_EMAIL_UNAVAILABLE", message: "El envío de correos no está habilitado. Puedes descargar la cotización en PDF.", status: 503 });
  }
  const pdf = await (dependencies.createPdf ?? createQuotationPdf)(quotationDocumentData(sale));
  const payload = {
    branchName: sale.branch?.name ?? null,
    pdfBase64: Buffer.from(pdf).toString("base64"),
    saleNumber: sale.saleNumber,
    totalCents: sale.totalCents,
    validUntil: sale.quotationValidUntil ? new Date(sale.quotationValidUntil).toISOString() : null,
    version,
  };
  const deduplicationKey = `quotation:${sale.id}:${createHash("sha256").update(`${version}:${recipientEmail}`).digest("hex")}`;
  return quotationEmailStatus(await (dependencies.enqueueEmail ?? enqueueQuotationEmail)({ deduplicationKey, payload, recipientEmail, saleId: sale.id }));
}

export async function changeSaleStatus(saleId, input, actor, dependencies = {}) {
  requirePermissions(actor, [PERMISSIONS.SALES_UPDATE]);
  if (!dependencies.changeSaleStatus) {
    const current = await getSale(saleId, actor);
    if (current.branchId) await inventoryBranchAccess(actor, current.branchId);
  }
  return unwrap(await (dependencies.changeSaleStatus ?? changeSaleStatusRepository)(
    validateSaleId(saleId), validateSaleStatusInput(input), actor.userId,
    dependencies.currentDate ?? new Date(),
    ...(dependencies.changeSaleStatus ? [] : [actor]),
  ));
}

export async function getSaleHistory(saleId, actor, dependencies = {}) {
  await getSale(saleId, actor, dependencies);
  return (dependencies.listSaleEvents ?? listSaleEvents)(validateSaleId(saleId));
}

export async function issueSaleReceipt(saleId, input, actor, dependencies = {}) {
  requirePermissions(actor, [PERMISSIONS.SALES_READ]);
  if (!dependencies.issueSaleReceipt) await getSale(saleId,actor);
  const id = validateSaleId(saleId);
  const receiptInput = validateReceiptInput(input);
  const result = await (dependencies.issueSaleReceipt ?? issueSaleReceiptRepository)(
    id, receiptInput, actor.userId,
    ...(dependencies.issueSaleReceipt ? [] : [actor]),
  );
  if (result.reason) throwRepositoryReason(result.reason);
  return result.receipt;
}

export async function getSaleReceipt(saleId, receiptId, actor, dependencies = {}) {
  requirePermissions(actor, [PERMISSIONS.SALES_READ]);
  if (!dependencies.findReceiptBySaleId) await getSale(saleId,actor);
  const receipt = await (dependencies.findReceiptBySaleId ?? findReceiptBySaleId)(
    validateSaleId(saleId),
    receiptId ? validateSaleId(receiptId, "comprobante") : null,
  );
  if (!receipt) throwRepositoryReason("RECEIPT_NOT_AVAILABLE");
  return receipt;
}
