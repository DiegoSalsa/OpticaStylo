import { prisma } from "../db/prisma.js";
import { createHash } from "node:crypto";
import { cashError, lockPaymentSession } from "./cash-register-repository.js";
import { rutSearchValues } from "../utils/rut-search.js";
import { transactionalEmailDeduplicationKey } from "../utils/transactional-email-key.js";
import { retryTransaction } from "../db/retry-transaction.js";
import { customerIdentityScope, patientIdentityScope } from "../auth/branch-identity.js";
import { hasGlobalBranchAccess } from "../auth/permissions.js";
import { externalPrescriptionScope } from "./external-prescription-repository.js";
import { assertOperationSession } from "../auth/operation-session.js";
import { assertSaleBranch } from "../auth/sale-branch-access.js";
import { QUOTATION_EMAIL } from "../utils/quotation-data.js";
import { assertBranch, inventoryBranchAccess, reserveSaleInventory, settleSaleInventory } from "./inventory-repository.js";
import {
  consumeDiscountAuthorizationWithClient,
  lockDiscountAuthorizationWithClient,
} from "./discount-authorization-grant-repository.js";

const quotationCancellation = { previous_status: "QUOTATION", new_status: "CANCELLED" };
const quotationEvents = { where: quotationCancellation, select: { id: true }, take: 1 };
const saleInclude = {
  sale_events: quotationEvents,
  users_sales_created_byTousers: { select: { id: true, first_name: true, last_name: true } },
  branches: true,
  inventory_reservations: true,
  customers: true,
  external_prescriptions: true,
  optical_prescriptions: { include: { clinical_encounters: { include: { patients: true } } } },
  patients: true,
  sale_items: { orderBy: { position: "asc" } },
  sale_optical_additions: { orderBy: { position: "asc" } },
  sale_payments: {
    include: { sale_receipts: { orderBy: [{ issued_at: "desc" }, { receipt_number: "desc" }] } },
    orderBy: [{ paid_at: "asc" }, { id: "asc" }],
  },
  sale_receipts: { orderBy: [{ issued_at: "desc" }, { receipt_number: "desc" }] },
  store_carts: true,
  users_sales_discount_authorized_byTousers: true,
};

// The list preserves its summary contract without loading line items, clinical
// records, prescription files, receipt payloads or payment provider details.
export const saleListInclude = {
  sale_events: quotationEvents,
  users_sales_created_byTousers: { select: { id: true, first_name: true, last_name: true } },
  branches: true,
  customers: { select: { email: true, first_names: true, last_names: true, phone: true, rut: true } },
  external_prescriptions: { select: { source: true, status: true } },
  optical_prescriptions: { select: {
    id: true, status: true, version: true,
    clinical_encounters: { select: { patient_id: true, patients: { select: { id: true, first_names: true, last_names: true, rut: true } } } },
  } },
  patients: { select: { id: true, first_names: true, last_names: true, rut: true } },
  sale_payments: { select: { amount_cents: true } },
  sale_receipts: {
    orderBy: [{ issued_at: "desc" }, { receipt_number: "desc" }], take: 1,
    select: { email_status: true, emailed_to: true, id: true, issued_at: true, payment_id: true, receipt_number: true, receipt_type: true },
  },
  store_carts: { select: { buyer_email: true, buyer_first_names: true, buyer_last_names: true, buyer_phone: true, buyer_rut: true } },
  users_sales_discount_authorized_byTousers: { select: { first_name: true, id: true, last_name: true } },
};

export const ORDER_STATUSES = ["PENDING", "PAID", "IN_PREPARATION", "READY", "DELIVERED", "CANCELLED"];

export function saleListWhere({ customerId, origin, search = "", status, view, branchId, allowedBranchIds, paymentState, quotationState } = {}) {
  const statuses = view === "active" ? ["PENDING", "PAID", "IN_PREPARATION", "READY"]
    : view === "delivered" ? ["DELIVERED"] : ["history", "pos-sales"].includes(view) ? ORDER_STATUSES : null;
  const where = {
    ...(branchId ? { branch_id: branchId } : {}),
    ...(customerId ? { customer_id: customerId } : {}),
    ...(origin ? { origin } : {}),
    ...(statuses ? { status: { in: statuses } } : {}),
  };
  if (status) {
    if (statuses) where.AND = [{ status }];
    else where.status = status;
  }
  if (allowedBranchIds) where.AND = [...(where.AND ?? []), { branch_id: { in: allowedBranchIds } }];
  if (view === "quotations") {
    const now = new Date();
    const unexpired = { OR: [{ quotation_valid_until: null }, { quotation_valid_until: { gt: now } }] };
    const approval = { discount_cents: { gt: 0 }, discount_authorized_by: null };
    const cancelled = { status: "CANCELLED", sale_events: { some: quotationCancellation } };
    const live = { status: "QUOTATION" };
    const groups = {
      approval: { ...live, ...unexpired, ...approval },
      cancelled,
      current: { ...live, ...unexpired, NOT: approval },
      expired: { ...live, quotation_valid_until: { lte: now } },
    };
    where.AND = [...(where.AND ?? []), quotationState ? groups[quotationState] : { OR: [live, cancelled] }];
  }
  if (view === "pos-sales") where.AND = [...(where.AND ?? []), { NOT: { status: "CANCELLED", sale_events: { some: quotationCancellation } } }];
  if (paymentState === "paid" && view !== "quotations") {
    where.AND = [...(where.AND ?? []), { status: { in: ["PAID", "IN_PREPARATION", "READY", "DELIVERED"] } }];
  } else if (paymentState && view !== "quotations") {
    where.AND = [...(where.AND ?? []), { status: "PENDING", sale_payments: { [paymentState === "partial" ? "some" : "none"]: {} } }];
  }
  if (!search) return where;
  const number = search.replace(/^#\s*/, "");
  // Short numeric queries identify a sale number; matching them inside every
  // customer's RUT would drown the exact order in unrelated results.
  if (/^\d{1,18}$/.test(number) && (search.startsWith("#") || number.length < 7)) {
    return { ...where, OR: [{ sale_number: BigInt(number) }] };
  }
  const ruts = rutSearchValues(search);
  const contains = (value) => ({ contains: value, mode: "insensitive" });
  const customerTerms = search.split(/\s+/).map((term) => ({ OR: [
    { first_names: contains(term) }, { last_names: contains(term) },
  ] }));
  const cartTerms = search.split(/\s+/).map((term) => ({ OR: [
    { buyer_first_names: contains(term) }, { buyer_last_names: contains(term) },
  ] }));
  where.OR = [
    ...(/^\d{1,18}$/.test(number) ? [{ sale_number: BigInt(number) }] : []),
    { customers: { is: { OR: [{ AND: customerTerms }, ...ruts.map((rut) => ({ rut: contains(rut) }))] } } },
    { store_carts: { is: { OR: [{ AND: cartTerms }, ...ruts.map((rut) => ({ buyer_rut: contains(rut) }))] } } },
  ];
  return where;
}

function mapReceipt(row) {
  return row ? {
    emailError: row.email_error, emailProviderId: row.email_provider_id,
    emailStatus: row.email_status, emailedTo: row.emailed_to, id: row.id,
    issuedAt: row.issued_at, paymentId: row.payment_id, payload: row.payload,
    receiptNumber: Number(row.receipt_number), saleId: row.sale_id, type: row.receipt_type,
  } : null;
}

function mapSale(row, details = true) {
  if (!row) return null;
  const cart = row.store_carts;
  const customer = row.customers;
  const authorizer = row.users_sales_discount_authorized_byTousers;
  const paidCents = row.sale_payments.reduce((sum, payment) => sum + Number(payment.amount_cents), 0);
  const totalCents = Number(row.total_cents);
  const latestReceipt = row.sale_receipts[0];
  const prescription = row.optical_prescriptions;
  const base = {
    balanceCents: totalCents - paidCents, cancellationReason: row.cancellation_reason,
    cancelledAt: row.cancelled_at, createdAt: row.created_at,
    customer: row.customer_id || cart ? {
      email: cart?.buyer_email ?? customer?.email,
      firstNames: cart?.buyer_first_names ?? customer?.first_names,
      id: row.customer_id, lastNames: cart?.buyer_last_names ?? customer?.last_names,
      phone: cart?.buyer_phone ?? customer?.phone, rut: cart?.buyer_rut ?? customer?.rut,
    } : null,
    discountCents: Number(row.discount_cents ?? 0), discountReason: row.discount_reason,
    discount: Number(row.discount_cents) > 0 ? {
      amountCents: Number(row.discount_cents), authorizedAt: row.discount_authorized_at,
      authorizedBy: authorizer ? { firstName: authorizer.first_name, id: authorizer.id, lastName: authorizer.last_name } : null,
      reason: row.discount_reason,
    } : null,
    externalPrescription: row.external_prescription_id ? {
      id: row.external_prescription_id, source: row.external_prescriptions?.source,
      status: row.external_prescriptions?.status,
    } : null,
    fulfillment: row.fulfillment_method ? {
      branchId: row.branch_id,
      branch: row.branches ? { id: row.branches.id, name: row.branches.name, address: row.branches.address } : null,
      address: row.delivery_address, city: row.delivery_city,
      method: row.fulfillment_method, notes: row.delivery_notes, region: row.delivery_region,
    } : null,
    branchId: row.branch_id, branch: row.branches ? { id: row.branches.id, name: row.branches.name, address: row.branches.address } : null,
    cashSessionId: row.cash_session_id, createdBy: row.created_by,
    seller: row.users_sales_created_byTousers ? { id: row.created_by, name: `${row.users_sales_created_byTousers.first_name} ${row.users_sales_created_byTousers.last_name}` } : null,
    reservation: row.inventory_reservations?.map((r) => ({ productId: r.product_id, quantity: r.quantity, status: r.status, expiresAt: r.expires_at })),
    id: row.id, origin: row.origin, paidCents, paymentMethod: row.payment_method,
    isQuotation: row.status === "QUOTATION" || (row.status === "CANCELLED" && Boolean(row.sale_events?.length)),
    patient: row.patients ? {
      firstNames: row.patients.first_names, id: row.patients.id,
      lastNames: row.patients.last_names, rut: row.patients.rut,
    } : null,
    prescription: prescription ? {
      id: prescription.id,
      patient: {
        firstNames: prescription.clinical_encounters.patients.first_names,
        id: prescription.clinical_encounters.patient_id,
        lastNames: prescription.clinical_encounters.patients.last_names,
        rut: prescription.clinical_encounters.patients.rut,
      },
      status: prescription.status, version: prescription.version,
    } : null,
    quotationValidUntil: row.quotation_valid_until,
    receipt: latestReceipt ? {
      emailStatus: latestReceipt.email_status, emailedTo: latestReceipt.emailed_to,
      id: latestReceipt.id, issuedAt: latestReceipt.issued_at,
      paymentId: latestReceipt.payment_id, receiptNumber: Number(latestReceipt.receipt_number),
      type: latestReceipt.receipt_type,
    } : null,
    saleNumber: Number(row.sale_number), shippingFeeCents: Number(row.shipping_fee_cents),
    shippingQuoteSource: row.shipping_quote_source, status: row.status,
    subtotalCents: Number(row.subtotal_cents), totalCents, updatedAt: row.updated_at,
  };
  if (!details) return base;
  return {
    ...base,
    items: row.sale_items.map((item) => ({
      category: item.product_category, id: item.id,
      lineTotalCents: Number(item.line_total_cents ?? Number(item.unit_price_cents) * item.quantity),
      mount: item.mount_source ? { frameProductId: item.mounted_on_product_id, source: item.mount_source } : null,
      name: item.product_name, position: item.position, productId: item.product_id,
      quantity: item.quantity, requiresPrescription: item.requires_prescription,
      sku: item.product_sku, unitPriceCents: Number(item.unit_price_cents),
    })),
    opticalAdditions: row.sale_optical_additions.map((addition) => ({
      description: addition.description, id: addition.id,
      lineTotalCents: Number(addition.line_total_cents ?? Number(addition.unit_price_cents) * addition.quantity),
      name: addition.name, position: addition.position, quantity: addition.quantity,
      unitPriceCents: Number(addition.unit_price_cents),
    })),
    payments: row.sale_payments.map((payment) => ({
      cashSessionId: payment.cash_session_id,
      amountCents: Number(payment.amount_cents),
      cashReceivedCents: payment.cash_received_cents == null ? null : Number(payment.cash_received_cents),
      changeCents: payment.change_cents == null ? null : Number(payment.change_cents),
      id: payment.id, paidAt: payment.paid_at, paymentMethod: payment.payment_method,
      providerAttemptId: payment.provider_attempt_id, receivedBy: payment.received_by,
      receipt: payment.sale_receipts[0] ? {
        emailStatus: payment.sale_receipts[0].email_status, id: payment.sale_receipts[0].id,
        issuedAt: payment.sale_receipts[0].issued_at,
        receiptNumber: Number(payment.sale_receipts[0].receipt_number),
        type: payment.sale_receipts[0].receipt_type,
      } : null,
      reference: payment.reference, source: payment.source,
    })),
  };
}

async function findSaleWithClient(client, saleId) {
  return mapSale(await client.sales.findUnique({ include: saleInclude, where: { id: saleId } }));
}

export async function findSaleById(saleId) {
  return findSaleWithClient(prisma, saleId);
}

function paymentBatchKey(key, index) {
  return index === 0 ? key : createHash("sha256").update(`${key}:${index}`).digest("hex");
}

function findBatchIds(payments, requestKey, actorUserId) {
  if (!requestKey) return [];
  const allowed = payments.filter((payment) => payment.received_by === actorUserId);
  const first = allowed.find((payment) => payment.request_key === requestKey);
  if (!first) return [];
  return Array.from({ length: 4 }, (_, index) => paymentBatchKey(requestKey, index))
    .map((key) => allowed.find((payment) => payment.request_key === key && payment.request_hash === first.request_hash)?.id)
    .filter(Boolean);
}

export async function findSalePaymentBatch(saleId, requestKey, actorUserId) {
  const [row] = await prisma.$transaction([
    prisma.sales.findUnique({ include: saleInclude, where: { id: saleId } }),
  ], { isolationLevel: "RepeatableRead" });
  return row ? { sale: mapSale(row), paymentIds: findBatchIds(row.sale_payments, requestKey, actorUserId) } : null;
}

async function loadDraftReferences(client, draft, actor) {
  const branches = actor && !hasGlobalBranchAccess(actor) ? [draft.branchId] : null;
  if (draft.customerId && !(await client.customers.findFirst({ select: { id: true }, where: { id: draft.customerId, ...customerIdentityScope(branches) } }))) {
    return { reason: "CUSTOMER_NOT_FOUND" };
  }
  if (draft.patientId && !(await client.patients.findFirst({ select: { id: true }, where: { id: draft.patientId, ...patientIdentityScope(branches) } }))) {
    return { reason: "PATIENT_NOT_FOUND" };
  }
  const productIds = draft.items.map((item) => item.productId);
  const products = await client.products.findMany({ where: { id: { in: productIds } } });
  if (products.length !== productIds.length) return { reason: "PRODUCT_NOT_FOUND" };
  if (products.some((product) => !product.is_active)) return { reason: "PRODUCT_INACTIVE" };
  const byId = new Map(products.map((product) => [product.id, product]));
  for (const item of draft.items) {
    const product = byId.get(item.productId);
    if (product.category !== "PRESCRIPTION_LENS") {
      if (item.mount) return { reason: "UNEXPECTED_LENS_MOUNT" };
    } else if (!item.mount) return { reason: "LENS_MOUNT_REQUIRED" };
    else if (item.mount.source !== "CUSTOMER_FRAME"
      && byId.get(item.mount.frameProductId)?.category !== "FRAME") return { reason: "INVALID_LENS_MOUNT" };
  }
  if (draft.prescriptionId) {
    const prescription = await client.optical_prescriptions.findUnique({
      include: { clinical_encounters: true }, where: { id: draft.prescriptionId },
    });
    if (!prescription || (actor && prescription.clinical_encounters.branch_id !== draft.branchId)) return { reason: "PRESCRIPTION_NOT_FOUND" };
    if (prescription.status !== "ACTIVE" || prescription.clinical_encounters.status !== "FINALIZED") return { reason: "PRESCRIPTION_NOT_USABLE" };
    if (prescription.clinical_encounters.patient_id !== draft.patientId) return { reason: "PRESCRIPTION_PATIENT_MISMATCH" };
  }
  if (draft.externalPrescriptionId) {
    const external = await client.external_prescriptions.findFirst({ where: {
      id: draft.externalPrescriptionId, ...(actor && externalPrescriptionScope({ allowedBranchIds: [draft.branchId] })),
    } });
    if (!external) return { reason: "EXTERNAL_PRESCRIPTION_NOT_FOUND" };
    if (external.status !== "READY" || external.customer_id !== draft.customerId || external.patient_id !== draft.patientId) {
      return { reason: "EXTERNAL_PRESCRIPTION_NOT_USABLE" };
    }
  }
  const lines = draft.items.map((item, index) => ({ ...byId.get(item.productId), mount: item.mount, position: index + 1, quantity: item.quantity }));
  const productSubtotalCents = lines.reduce((sum, line) => sum + Number(line.unit_price_cents) * line.quantity, 0);
  const additionsSubtotalCents = draft.opticalAdditions.reduce((sum, item) => sum + item.unitPriceCents * item.quantity, 0);
  const subtotalCents = productSubtotalCents + additionsSubtotalCents;
  const discountCents = draft.discount?.amountCents ?? 0;
  if (discountCents >= subtotalCents) return { reason: "DISCOUNT_EXCEEDS_SUBTOTAL" };
  return { additionsSubtotalCents, discountCents, lines, productSubtotalCents, reason: null, subtotalCents, totalCents: subtotalCents - discountCents };
}

function itemData(saleId, lines) {
  return lines.map((line) => ({
    mount_source: line.mount?.source ?? null, mounted_on_product_id: line.mount?.frameProductId ?? null,
    position: line.position, product_category: line.category, product_id: line.id,
    product_name: line.name, product_sku: line.sku, quantity: line.quantity,
    requires_prescription: line.requires_prescription, sale_id: saleId,
    unit_price_cents: line.unit_price_cents,
  }));
}

function additionData(saleId, additions) {
  return additions.map((item, index) => ({
    description: item.description, name: item.name, position: index + 1,
    quantity: item.quantity, sale_id: saleId, unit_price_cents: item.unitPriceCents,
  }));
}

async function insertSaleEvent(client, saleId, eventType, actorUserId, { details = null, newStatus = null, previousStatus = null } = {}) {
  // Registrar el evento de dominio para conservar la trazabilidad histórica de la operación
  await client.sale_events.create({ data: {
    details: details == null ? null : JSON.stringify(details), event_type: eventType,
    new_status: newStatus, performed_by: actorUserId, previous_status: previousStatus, sale_id: saleId,
  } });
}

async function authorizeDiscount(client, draft, actorUserId) {
  if (!draft.discount) return draft;
  const authorizedBy = await lockDiscountAuthorizationWithClient(client, { ...draft.discount, requestedBy: actorUserId, branchId: draft.branchId });
  return authorizedBy ? { ...draft, discount: { ...draft.discount, authorizedAt: new Date(), authorizedBy } } : null;
}

async function recordDiscount(client, saleId, draft, actorUserId, status = "QUOTATION") {
  if (!draft.discount) return;
  await insertSaleEvent(client, saleId, "DISCOUNT_AUTHORIZED", actorUserId, {
    details: { amountCents: draft.discount.amountCents, authorizedBy: draft.discount.authorizedBy, reason: draft.discount.reason },
    newStatus: status, previousStatus: status,
  });
  await consumeDiscountAuthorizationWithClient(client, draft.discount.authorizationId, saleId);
}

async function repeatSale(client,existing,draft) {
  const saved=await findSaleWithClient(client,existing.id);
  if(saved.branchId!==draft.branchId || saved.customer?.id!==(draft.customerId??undefined) || saved.items.length!==draft.items.length || saved.items.some((item)=>!draft.items.some((line)=>line.productId===item.productId&&line.quantity===item.quantity))) cashError("IDEMPOTENCY_CONFLICT","La clave de venta corresponde a otro ticket.");
  return {reason:null,sale:saved};
}
export async function createSale(draft, actorUserId, options = {}) {
  // Ejecutar las operaciones relacionadas en una transacción para evitar estados parciales
  return retryTransaction(prisma, async (client) => {
    if (options.actor) {
      await assertOperationSession(options.actor, client);
      await inventoryBranchAccess(options.actor, draft.branchId, client);
      await assertBranch(client, draft.branchId);
    }
    if (options.requestKey) {
      await client.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`sale:${actorUserId}:${options.requestKey}`},0))::text`;
      const existing = await client.sales.findFirst({ where: { created_by: actorUserId, request_key: options.requestKey } });
      if (existing) return repeatSale(client,existing,draft);
    }
    const references = await loadDraftReferences(client, draft, options.actor);
    if (references.reason) return { reason: references.reason, sale: null };
    if (draft.expectedTotalCents != null && draft.expectedTotalCents !== references.totalCents) return { reason: "SALE_PRICE_CHANGED", sale: null };
    const authorized = await authorizeDiscount(client, draft, actorUserId);
    if (!authorized) return { reason: "DISCOUNT_AUTHORIZATION_INVALID", sale: null };
    const status = options.status === "PENDING" ? "PENDING" : "QUOTATION";
    if (draft.cashSessionId) await lockPaymentSession(client,{branch_id:draft.branchId},draft.cashSessionId,options.actor);
    const sale = await client.sales.create({ data: {
      created_by: actorUserId, customer_id: draft.customerId,
      branch_id: draft.branchId,
      cash_session_id: draft.cashSessionId,
      discount_authorized_at: authorized.discount?.authorizedAt ?? null,
      discount_authorized_by: authorized.discount?.authorizedBy ?? null,
      discount_cents: references.discountCents,
      discount_reason: authorized.discount?.reason ?? null,
      external_prescription_id: draft.externalPrescriptionId, patient_id: draft.patientId,
      prescription_id: draft.prescriptionId,
      quotation_valid_until: status === "QUOTATION" ? new Date(Date.now() + 30 * 86_400_000) : null,
      request_key: options.requestKey ?? null, status, subtotal_cents: references.subtotalCents,
      total_cents: references.totalCents, updated_by: actorUserId,
    } });
    await client.sale_items.createMany({ data: itemData(sale.id, references.lines) });
    if (status === "PENDING") await reserveSaleInventory(client, sale.id, actorUserId);
    if (authorized.opticalAdditions.length) await client.sale_optical_additions.createMany({ data: additionData(sale.id, authorized.opticalAdditions) });
    await insertSaleEvent(client, sale.id, "CREATED", actorUserId, {
      details: {
        additionsSubtotalCents: references.additionsSubtotalCents,
        discountCents: references.discountCents, discountReason: authorized.discount?.reason ?? null,
        productSubtotalCents: references.productSubtotalCents,
        subtotalCents: references.subtotalCents, totalCents: references.totalCents,
      }, newStatus: status,
    });
    await recordDiscount(client, sale.id, authorized, actorUserId, status);
    return { reason: null, sale: await findSaleWithClient(client, sale.id) };
  // Usar aislamiento serializable para reducir conflictos entre operaciones concurrentes
  }, { isolationLevel: "Serializable" }).catch(async(error)=>{
    if(error.code==="P2002"&&options.requestKey){const existing=await prisma.sales.findFirst({where:{created_by:actorUserId,request_key:options.requestKey}});if(existing)return repeatSale(prisma,existing,draft);}
    throw error;
  });
}

export async function updateSaleDraft(saleId, draft, actorUserId, actor) {
  // Ejecutar las operaciones relacionadas en una transacción para evitar estados parciales
  return retryTransaction(prisma, async (client) => {
    await client.$queryRaw`SELECT id FROM sales WHERE id=${saleId}::uuid FOR UPDATE`;
    const sale = await client.sales.findUnique({ where: { id: saleId } });
    if (!sale) return { reason: "SALE_NOT_FOUND", sale: null };
    if (sale.status !== "QUOTATION") return { reason: "SALE_NOT_EDITABLE", sale: null };
    if (sale.quotation_valid_until && sale.quotation_valid_until <= new Date()) return { reason: "QUOTATION_EXPIRED", sale: null };
    if (await quotationEmailProcessing(client, saleId)) return { reason: "QUOTATION_EMAIL_PROCESSING", sale: null };
    if (actor) {
      await assertSaleBranch({ branchId: sale.branch_id }, actor, client);
      await inventoryBranchAccess(actor, draft.branchId, client);
      await assertBranch(client, draft.branchId);
    }
    if(draft.cashSessionId) await lockPaymentSession(client,{branch_id:draft.branchId},draft.cashSessionId,actor);
    let references = await loadDraftReferences(client, draft, actor);
    if (references.reason) return { reason: references.reason, sale: null };
    const additions = await client.sale_optical_additions.findMany({ where: { sale_id: saleId } });
    const preserved = additions.reduce((sum, item) => sum + Number(item.line_total_cents ?? Number(item.unit_price_cents) * item.quantity), 0);
    if (preserved > 0) {
      const subtotalCents = references.productSubtotalCents + preserved;
      if (references.discountCents >= subtotalCents) return { reason: "DISCOUNT_EXCEEDS_SUBTOTAL", sale: null };
      references = { ...references, additionsSubtotalCents: preserved, subtotalCents, totalCents: subtotalCents - references.discountCents };
    }
    if (draft.expectedTotalCents != null && draft.expectedTotalCents !== references.totalCents) return { reason: "SALE_PRICE_CHANGED", sale: null };
    const authorized = await authorizeDiscount(client, draft, actorUserId);
    if (!authorized) return { reason: "DISCOUNT_AUTHORIZATION_INVALID", sale: null };
    await client.sale_items.deleteMany({ where: { sale_id: saleId } });
    await client.sales.update({ data: {
      branch_id: draft.branchId,
      cash_session_id: draft.cashSessionId,
      customer_id: authorized.customerId, discount_authorized_at: authorized.discount?.authorizedAt ?? null,
      discount_authorized_by: authorized.discount?.authorizedBy ?? null,
      discount_cents: references.discountCents, discount_reason: authorized.discount?.reason ?? null,
      external_prescription_id: authorized.externalPrescriptionId, patient_id: authorized.patientId,
      prescription_id: authorized.prescriptionId, subtotal_cents: references.subtotalCents,
      total_cents: references.totalCents, updated_by: actorUserId,
    }, where: { id: saleId } });
    await client.sale_items.createMany({ data: itemData(saleId, references.lines) });
    await insertSaleEvent(client, saleId, "UPDATED", actorUserId, {
      details: { discountCents: references.discountCents, discountReason: authorized.discount?.reason ?? null, subtotalCents: references.subtotalCents, totalCents: references.totalCents },
      newStatus: "QUOTATION", previousStatus: "QUOTATION",
    });
    await recordDiscount(client, saleId, authorized, actorUserId);
    return { reason: null, sale: await findSaleWithClient(client, saleId) };
  // Usar aislamiento serializable para reducir conflictos entre operaciones concurrentes
  }, { isolationLevel: "Serializable" });
}

async function enqueueOrder(client, sale) {
  if (!sale.customers?.email) return;
  const key = transactionalEmailDeduplicationKey("ORDER_CONFIRMED", sale.id);
  await client.transactional_email_outbox.upsert({
    create: {
      deduplication_key: key,
      payload: { saleNumber: Number(sale.sale_number), totalCents: Number(sale.total_cents) },
      recipient_email: sale.customers.email, sale_id: sale.id, template_code: "ORDER_CONFIRMED",
    }, update: {}, where: { deduplication_key: key },
  });
}

async function quotationEmailProcessing(client, saleId) {
  return Boolean(await client.transactional_email_outbox.findFirst({
    where: { sale_id: saleId, template_code: QUOTATION_EMAIL, status: "PROCESSING", lock_expires_at: { gt: new Date() } },
    select: { id: true },
  }));
}

export async function confirmSale(saleId, actorUserId, actor) {
  // Ejecutar las operaciones relacionadas en una transacción para evitar estados parciales
  return retryTransaction(prisma, async (client) => {
    await client.$queryRaw`SELECT id FROM sales WHERE id = ${saleId}::uuid FOR UPDATE`;
    const sale = await client.sales.findUnique({
      include: {
        customers: true, external_prescriptions: true,
        optical_prescriptions: { include: { clinical_encounters: true } },
        sale_items: { include: { products_sale_items_product_idToproducts: true } },
      }, where: { id: saleId },
    });
    if (!sale) return { reason: "SALE_NOT_FOUND", sale: null };
    if (actor) await assertSaleBranch({ branchId: sale.branch_id }, actor, client);
    if (sale.status === "PENDING") return { reason: null, sale: await findSaleWithClient(client, saleId) };
    if (sale.status !== "QUOTATION") return { reason: "SALE_NOT_CONFIRMABLE", sale: null };
    if (Number(sale.discount_cents) > 0 && !sale.discount_authorized_by) return { reason: "DISCOUNT_AUTHORIZATION_INVALID", sale: null };
    if(sale.cash_session_id) await lockPaymentSession(client,sale,sale.cash_session_id,actor);
    if (sale.quotation_valid_until && sale.quotation_valid_until <= new Date()) return { reason: "QUOTATION_EXPIRED", sale: null };
    if (await quotationEmailProcessing(client, saleId)) return { reason: "QUOTATION_EMAIL_PROCESSING", sale: null };
    if (sale.sale_items.some((item) => !item.products_sale_items_product_idToproducts.is_active)) return { reason: "PRODUCT_INACTIVE", sale: null };
    if (sale.sale_items.some((item) => Number(item.unit_price_cents)!==Number(item.products_sale_items_product_idToproducts.unit_price_cents))) cashError("QUOTATION_PRICE_CHANGED","Los precios cambiaron. Actualice y revise la cotización antes de convertirla en venta.");
    if (sale.optical_prescriptions) {
      if (actor && sale.optical_prescriptions.clinical_encounters.branch_id !== sale.branch_id) return { reason: "PRESCRIPTION_NOT_FOUND", sale: null };
      if (sale.optical_prescriptions.status !== "ACTIVE" || sale.optical_prescriptions.clinical_encounters.status !== "FINALIZED") return { reason: "PRESCRIPTION_NOT_USABLE", sale: null };
      if (sale.optical_prescriptions.clinical_encounters.patient_id !== sale.patient_id) return { reason: "PRESCRIPTION_PATIENT_MISMATCH", sale: null };
    }
    if (sale.external_prescriptions && (sale.external_prescriptions.status !== "READY"
      || sale.external_prescriptions.customer_id !== sale.customer_id
      || sale.external_prescriptions.patient_id !== sale.patient_id)) return { reason: "EXTERNAL_PRESCRIPTION_NOT_USABLE", sale: null };
    await client.sales.update({ data: { status: "PENDING", updated_by: actorUserId }, where: { id: saleId } });
    await reserveSaleInventory(client, saleId, actorUserId);
    await insertSaleEvent(client, saleId, "STATUS_CHANGED", actorUserId, { newStatus: "PENDING", previousStatus: "QUOTATION" });
    await enqueueOrder(client, sale);
    return { reason: null, sale: await findSaleWithClient(client, saleId) };
  // Usar aislamiento serializable para reducir conflictos entre operaciones concurrentes
  }, { isolationLevel: "Serializable" });
}

export async function registerSalePayment(saleId, batch, actorUserId, options = {}) {
  const payments = batch.payments ?? [batch];
  const fingerprint = createHash("sha256").update(JSON.stringify({ payments, cashSessionId: batch.cashSessionId ?? null })).digest("hex");
  return retryTransaction(prisma, async (client) => {
    await client.$queryRaw`SELECT id FROM sales WHERE id = ${saleId}::uuid FOR UPDATE`;
    const sale = await client.sales.findUnique({ include: { customers: true, sale_payments: true }, where: { id: saleId } });
    if (!sale) return { reason: "SALE_NOT_FOUND", sale: null };
    if (options.actor) await assertSaleBranch({ branchId: sale.branch_id }, options.actor, client);
    const previous = options.requestKey && sale.sale_payments.find((p) => p.request_key === options.requestKey);
    if (previous) {
      if (previous.received_by !== actorUserId || (previous.request_hash && previous.request_hash !== fingerprint)) cashError("IDEMPOTENCY_CONFLICT","La clave de cobro corresponde a otro operador, importe, medio o caja.");
      return { reason: null, sale: await findSaleWithClient(client, saleId), paymentIds: findBatchIds(sale.sale_payments, options.requestKey, actorUserId) };
    }
    if (sale.status !== "PENDING") return { reason: "SALE_NOT_PAYABLE", sale: null };
    if (sale.payment_method === "MERCADO_PAGO") return { reason: "PAYMENT_METHOD_MISMATCH", sale: null };
    if (await client.payment_attempts.findFirst({ where: { expires_at: { gt: new Date() }, sale_id: saleId, status: { in: ["CREATED", "PENDING"] } } })) return { reason: "PAYMENT_ATTEMPT_ACTIVE", sale: null };
    const paidCents = sale.sale_payments.reduce((sum,p) => sum + Number(p.amount_cents),0);
    const amount = payments.reduce((sum,p) => sum + p.amountCents,0);
    if (amount > Number(sale.total_cents)-paidCents) return { reason: "PAYMENT_EXCEEDS_BALANCE", sale: null };
    const needsSession = sale.origin === "IN_STORE" || batch.cashSessionId || payments.some((p)=>p.paymentMethod==="CASH");
    const session = needsSession ? await lockPaymentSession(client,sale,batch.cashSessionId,options.actor) : null;
    await settleSaleInventory(client,saleId,"PAYMENT",actorUserId);
    const paidAt = Date.now();
    const paymentIds = [];
    for (const [index,payment] of payments.entries()) {
      const key = paymentBatchKey(options.requestKey, index);
      const created = await client.sale_payments.create({ data: { amount_cents: payment.amountCents, payment_method: payment.paymentMethod,
        cash_received_cents: payment.cashReceivedCents, change_cents: payment.changeCents, reference: payment.reference, received_by: actorUserId,
        request_key: key, request_hash: fingerprint, cash_session_id: session?.id ?? null, sale_id: saleId, paid_at: new Date(paidAt+index) } });
      paymentIds.push(created.id);
      if (payment.paymentMethod==="CASH") await client.cash_register_movements.create({data:{session_id:session.id,payment_id:created.id,movement_type:"PAYMENT",amount_cents:payment.amountCents,reason:`Cobro de venta N.º ${sale.sale_number}`,created_by:actorUserId}});
      await insertSaleEvent(client,saleId,"PAYMENT_REGISTERED",actorUserId,{details:{amountCents:payment.amountCents,paymentMethod:payment.paymentMethod,cashSessionId:session?.id??null,paymentId:created.id},previousStatus:"PENDING",newStatus:paidCents+amount===Number(sale.total_cents)?"PAID":"PENDING"});
      if (sale.customers?.email) {
        const emailKey = transactionalEmailDeduplicationKey("PAYMENT_CONFIRMED",created.id);
        await client.transactional_email_outbox.upsert({where:{deduplication_key:emailKey},update:{},create:{deduplication_key:emailKey,payload:{amountCents:payment.amountCents,saleNumber:Number(sale.sale_number)},payment_id:created.id,recipient_email:sale.customers.email,sale_id:saleId,template_code:"PAYMENT_CONFIRMED"}});
      }
    }
    const methods = new Set([...sale.sale_payments.map((p)=>p.payment_method),...payments.map((p)=>p.paymentMethod)]);
    const newStatus = paidCents+amount===Number(sale.total_cents)?"PAID":"PENDING";
    if(newStatus==="PAID" && sale.origin==="IN_STORE") await settleSaleInventory(client,saleId,"SALE",actorUserId);
    await client.sales.update({where:{id:saleId},data:{payment_method:methods.size===1?[...methods][0]:"MIXED",status:newStatus,updated_by:actorUserId,...(!sale.cash_session_id && session?{cash_session_id:session.id}:{})}});
    return {reason:null,sale:await findSaleWithClient(client,saleId),paymentIds};
  }, {isolationLevel:"Serializable"});
}

const ALLOWED_TRANSITIONS = Object.freeze({ PAID: ["IN_PREPARATION"], IN_PREPARATION: ["READY"], READY: ["DELIVERED"] });

export async function changeSaleStatus(saleId, change, actorUserId, changedAt, actor) {
  // Ejecutar las operaciones relacionadas en una transacción para evitar estados parciales
  return retryTransaction(prisma, async (client) => {
    await client.$queryRaw`SELECT id FROM sales WHERE id = ${saleId}::uuid FOR UPDATE`;
    const current = await client.sales.findUnique({ include: { sale_payments: true }, where: { id: saleId } });
    if (!current) return { reason: "SALE_NOT_FOUND", sale: null };
    if (actor) await assertSaleBranch({ branchId: current.branch_id }, actor, client);
    if (change.status === "CANCELLED") {
      const shipment = await client.shipping_shipments.findUnique({ where: { sale_id: saleId } });
      if (shipment && !["PENDING_PREPARATION", "PREPARED", "CANCELLED"].includes(shipment.state)) return { reason: "SHIPMENT_CANCELLATION_REQUIRES_REVIEW", sale: null };
      if (!["QUOTATION", "PENDING"].includes(current.status)) return { reason: "SALE_NOT_CANCELLABLE", sale: null };
      if (current.status === "QUOTATION" && await quotationEmailProcessing(client, saleId)) return { reason: "QUOTATION_EMAIL_PROCESSING", sale: null };
      if (current.sale_payments.length) return { reason: "SALE_HAS_PAYMENTS", sale: null };
      await settleSaleInventory(client, saleId, "RELEASE", actorUserId);
      if (shipment) {
        await client.shipping_shipments.update({ where: { id: shipment.id }, data: { state: "CANCELLED" } });
        await client.shipping_operations.create({ data: { shipment_id: shipment.id, actor_id: actorUserId, operation: "ORDER_CANCELLED", details: { reason: change.cancellationReason } } });
      }
      await client.sales.update({ data: {
        cancellation_reason: change.cancellationReason, cancelled_at: changedAt,
        status: "CANCELLED", updated_by: actorUserId,
      }, where: { id: saleId } });
      await insertSaleEvent(client, saleId, "CANCELLED", actorUserId, {
        details: { reason: change.cancellationReason }, newStatus: "CANCELLED", previousStatus: current.status,
      });
    } else {
      if (!(ALLOWED_TRANSITIONS[current.status] ?? []).includes(change.status)) return { reason: "INVALID_STATUS_TRANSITION", sale: null };
      if (change.status === "DELIVERED" && current.fulfillment_method === "DELIVERY") return { reason: "SHIPMENT_DELIVERY_REQUIRES_TRACKING", sale: null };
      if (change.status === "DELIVERED") await settleSaleInventory(client, saleId, "SALE", actorUserId);
      await client.sales.update({ data: { status: change.status, updated_by: actorUserId }, where: { id: saleId } });
      await insertSaleEvent(client, saleId, "STATUS_CHANGED", actorUserId, { newStatus: change.status, previousStatus: current.status });
    }
    return { reason: null, sale: await findSaleWithClient(client, saleId) };
  // Usar aislamiento serializable para reducir conflictos entre operaciones concurrentes
  }, { isolationLevel: "Serializable" });
}

export async function listSales(query, client = prisma) {
  const { page, pageSize } = query;
  const where = saleListWhere(query);
  // Ejecutar las operaciones relacionadas en una transacción para evitar estados parciales
  const [items, total] = await client.$transaction([
    client.sales.findMany({
      include: saleListInclude, orderBy: [{ created_at: "desc" }, { sale_number: "desc" }],
      skip: (page - 1) * pageSize, take: pageSize, where,
    }),
    client.sales.count({ where }),
  ], { isolationLevel: "RepeatableRead" });
  return { items: items.map((row) => mapSale(row, false)), page, pageSize, total, totalPages: total ? Math.ceil(total / pageSize) : 0 };
}

export async function countSalesByStatus(query, client = prisma) {
  const groups = await client.sales.groupBy({ by: ["status"], _count: { _all: true }, where: saleListWhere(query) });
  const byStatus = Object.fromEntries(groups.map((group) => [group.status, group._count._all]));
  return {
    byStatus,
    inProcess: ["PAID", "IN_PREPARATION", "READY"].reduce((sum, status) => sum + (byStatus[status] ?? 0), 0),
    total: groups.reduce((sum, group) => sum + group._count._all, 0),
  };
}

export async function listSaleEvents(saleId) {
  return (await prisma.sale_events.findMany({
    orderBy: [{ created_at: "asc" }, { id: "asc" }], where: { sale_id: saleId },
  })).map((row) => ({
    createdAt: row.created_at,
    details: typeof row.details === "string" ? JSON.parse(row.details) : row.details,
    eventType: row.event_type, id: Number(row.id), newStatus: row.new_status,
    performedBy: row.performed_by, previousStatus: row.previous_status,
  }));
}

export function buildPaymentReceiptSnapshot(sale, paymentId) {
  if (!paymentId) return null;
  const index = sale.payments.findIndex((payment) => payment.id === paymentId);
  if (index === -1) return null;
  const payments = sale.payments.slice(0, index + 1);
  const paidCents = payments.reduce((sum, payment) => sum + payment.amountCents, 0);
  return { balanceCents: sale.totalCents - paidCents, paidCents, payment: payments.at(-1), payments, type: "PAYMENT" };
}

async function enqueueReceipt(client, receipt, emailedTo, saleId, paymentId, templateCode) {
  if (!emailedTo) return;
  const key = transactionalEmailDeduplicationKey(templateCode, receipt.id);
  await client.transactional_email_outbox.upsert({
    create: {
      deduplication_key: key, payload: {}, payment_id: paymentId,
      receipt_id: receipt.id, recipient_email: emailedTo, sale_id: saleId,
      template_code: templateCode,
    }, update: {}, where: { deduplication_key: key },
  });
}

export async function issueSaleReceipt(saleId, request, actorUserId, actor) {
  // Ejecutar las operaciones relacionadas en una transacción para evitar estados parciales
  return retryTransaction(prisma, async (client) => {
    await client.$queryRaw`SELECT id FROM sales WHERE id=${saleId}::uuid FOR UPDATE`;
    const locked = await client.sales.findUnique({ where: { id: saleId } });
    if (!locked) return { reason: "SALE_NOT_FOUND", receipt: null };
    if (actor) await assertSaleBranch({ branchId: locked.branch_id }, actor, client);
    if (["QUOTATION", "CANCELLED"].includes(locked.status)) return { reason: "RECEIPT_NOT_AVAILABLE", receipt: null };
    const sale = await findSaleWithClient(client, saleId);
    const snapshot = buildPaymentReceiptSnapshot(sale, request.paymentId);
    if (request.paymentId && !snapshot) return { reason: "PAYMENT_NOT_FOUND", receipt: null };
    if (!snapshot && sale.status === "PENDING") return { reason: "RECEIPT_PAYMENT_REQUIRED", receipt: null };
    const receiptType = snapshot?.type ?? "FINAL";
    const existing = await client.sale_receipts.findFirst({
      orderBy: [{ issued_at: "desc" }, { receipt_number: "desc" }],
      where: { sale_id: saleId, ...(request.paymentId ? { payment_id: request.paymentId } : { receipt_type: "FINAL" }) },
    });
    if (existing) return { reason: null, receipt: mapReceipt(existing) };
    const emailedTo = request.email ?? sale.customer?.email ?? null;
    const paidCents = snapshot?.paidCents ?? sale.paidCents;
    const balanceCents = snapshot?.balanceCents ?? sale.balanceCents;
    const payload = {
      branch: sale.branch, seller: sale.seller, cashSessionId: sale.cashSessionId,
      additions: sale.opticalAdditions, balanceCents, customer: sale.customer,
      discount: sale.discount, items: sale.items, paidCents, patient: sale.patient,
      payment: snapshot?.payment ?? sale.payments.at(-1) ?? null,
      paymentMethod: snapshot?.payment.paymentMethod ?? sale.paymentMethod,
      payments: snapshot?.payments ?? sale.payments, saleNumber: sale.saleNumber,
      status: balanceCents === 0 ? "PAID" : "PENDING", subtotalCents: sale.subtotalCents,
      totalCents: sale.totalCents,
    };
    const receipt = await client.sale_receipts.create({ data: {
      emailed_to: emailedTo, generated_by: actorUserId, payload,
      payment_id: request.paymentId, receipt_type: receiptType, sale_id: saleId,
    } });
    const template = receiptType === "PAYMENT" ? "POS_PAYMENT_RECEIPT" : "POS_FINAL_RECEIPT";
    await enqueueReceipt(client, receipt, emailedTo, saleId, request.paymentId, template);
    await insertSaleEvent(client, saleId, "RECEIPT_ISSUED", actorUserId, {
      details: { paymentId: request.paymentId, receiptNumber: Number(receipt.receipt_number), receiptType },
      newStatus: sale.status, previousStatus: sale.status,
    });
    if (request.paymentId && balanceCents === 0) {
      const existingFinal = await client.sale_receipts.findFirst({ where: { receipt_type: "FINAL", sale_id: saleId } });
      if (!existingFinal) {
        const finalReceipt = await client.sale_receipts.create({ data: {
          emailed_to: emailedTo, generated_by: actorUserId, payload: {...payload,paymentMethod:sale.paymentMethod},
          payment_id: null, receipt_type: "FINAL", sale_id: saleId,
        } });
        await enqueueReceipt(client, finalReceipt, emailedTo, saleId, null, "POS_FINAL_RECEIPT");
        await insertSaleEvent(client, saleId, "RECEIPT_ISSUED", actorUserId, {
          details: { paymentId: null, receiptNumber: Number(finalReceipt.receipt_number), receiptType: "FINAL" },
          newStatus: sale.status, previousStatus: sale.status,
        });
      }
    }
    return { reason: null, receipt: mapReceipt(receipt) };
  // Usar aislamiento serializable para reducir conflictos entre operaciones concurrentes
  }, { isolationLevel: "Serializable" });
}

export async function findReceiptBySaleId(saleId, receiptId = null) {
  return mapReceipt(await prisma.sale_receipts.findFirst({
    orderBy: [{ issued_at: "desc" }, { receipt_number: "desc" }],
    where: { sale_id: saleId, ...(receiptId ? { id: receiptId } : {}) },
  }));
}
