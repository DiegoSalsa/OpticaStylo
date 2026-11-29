import { createHash } from "node:crypto";
import { prisma } from "../db/prisma.js";
import { retryTransaction } from "../db/retry-transaction.js";
import { requireGlobalBranchAccess } from "../auth/branch-access.js";
import { requirePermissions } from "../auth/require-permission.js";
import { AppError } from "../utils/app-error.js";
import { inventoryId, inventoryQuantity, inventoryText, inventoryVersion, validateInventoryMovement, validateInventoryTransfer } from "../validations/inventory-validation.js";
import { INVENTORY_IMPORT_LIMIT, normalizeInventorySku, parseInventoryCsv } from "../utils/inventory-import.js";
import { INTERNAL_PAGE_SIZE } from "../utils/pagination.js";
import { assertBranch, expireInventoryReservations, inventoryBranchAccess, inventoryError, inventoryOverview, inventoryTransferAvailability, listInventoryBranches, mapBranch, mapStock, mutateInventory, reserveSaleInventory, transferInventory } from "../repositories/inventory-repository.js";

export async function getInventoryBranches(actor, destinations = false) {
  requirePermissions(actor, [destinations ? "inventory.write" : "inventory.read"]);
  const branches = await listInventoryBranches(destinations ? null : actor);
  return destinations ? branches.map(({ id, name }) => ({ id, name })) : branches;
}
export async function getInventory(query, actor) {
  requirePermissions(actor, ["inventory.read"]);
  const consolidated = query.get("consolidated") === "true";
  if (consolidated) {
    requirePermissions(actor, ["inventory.manage_all"]);
    requireGlobalBranchAccess(actor);
  }
  const branchId = consolidated ? null : inventoryId(query.get("branchId"));
  if (branchId) await inventoryBranchAccess(actor, branchId);
  const pagination = inventoryPage(query, 30);
  const search = (query.get("search") ?? "").trim();
  if (search.length > 100) inventoryError("INVALID_INVENTORY_DATA", "La búsqueda supera 100 caracteres.", 400);
  const productId = query.has("productId") ? inventoryId(query.get("productId")) : null;
  const status = query.get("status");
  if (status && (!branchId || !["TRACKED", "UNCOUNTED", "OUT_OF_STOCK", "IN_STOCK", "LOW_STOCK"].includes(status))) {
    inventoryError("INVALID_INVENTORY_DATA", "El filtro de existencias requiere una sucursal y un estado válido.", 400);
  }
  const lowStockThreshold = query.has("lowStockThreshold") ? inventoryQuantity(Number(query.get("lowStockThreshold"))) : 5;
  await expireInventoryReservations();
  return inventoryOverview(branchId, search, { ...pagination, productId, status, lowStockThreshold });
}
function inventoryPage(query, defaultSize = INTERNAL_PAGE_SIZE) {
  const page = Number(query.get("page") ?? 1);
  const pageSize = Number(query.get("pageSize") ?? defaultSize);
  if (!Number.isSafeInteger(page) || page < 1 || page > 1_000_000) {
    inventoryError("INVALID_INVENTORY_DATA", "La página no es válida.", 400);
  }
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    inventoryError("INVALID_INVENTORY_DATA", "El tamaño de página debe estar entre 1 y 100.", 400);
  }
  return { page, pageSize };
}

async function readInventoryPage(model, { page: requestedPage, pageSize }, { where, ...options }) {
  const total = await model.count({ where });
  const totalPages = Math.ceil(total / pageSize);
  const page = Math.min(requestedPage, Math.max(totalPages, 1));
  const items = total === 0 ? [] : await model.findMany({
    ...options, where, skip: (page - 1) * pageSize, take: pageSize,
  });
  return { items, page, pageSize, total, totalPages };
}

const recentInventoryOrder = [{ created_at: "desc" }, { id: "desc" }];
const consistentRead = { isolationLevel: "RepeatableRead" };

function inventoryHistoryCutoff(value) {
  if (value === null) return null;
  const parts = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})\.(\d{3}|\d{6})Z$/.exec(value);
  if (parts) {
    const [, time, fraction] = parts;
    const milliseconds = time + "." + fraction.slice(0, 3) + "Z";
    const date = new Date(milliseconds);
    if (Number.isFinite(date.getTime()) && date.toISOString() === milliseconds) {
      return time + "." + fraction.padEnd(6, "0") + "Z";
    }
  }
  inventoryError("INVALID_INVENTORY_DATA", "La fecha de corte del historial no es válida.", 400);
}

export async function getInventoryMovements(query, actor) {
  requirePermissions(actor, ["inventory.read"]);
  const branchId = inventoryId(query.get("branchId"));
  await inventoryBranchAccess(actor, branchId);
  const pagination = inventoryPage(query);
  const productId = query.get("productId") ? inventoryId(query.get("productId")) : null;
  const cutoff = inventoryHistoryCutoff(query.get("asOf"));

  return prisma.$transaction(async (client) => {
    // Conservar los microsegundos de PostgreSQL en el parámetro que recibe Prisma.
    const [{ now }] = await client.$queryRaw`
      SELECT to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS now
    `;
    const asOf = cutoff && cutoff < now ? cutoff : now;
    const result = await readInventoryPage(client.inventory_movements, pagination, {
      where: { branch_id: branchId, created_at: { lt: asOf }, ...(productId ? { product_id: productId } : {}) },
      include: {
        inventory_stocks: { include: { products: { select: { name: true, sku: true } } } },
        users: { select: { first_name: true, last_name: true } },
      },
      orderBy: recentInventoryOrder,
    });
    return {
      ...result,
      asOf,
      items: result.items.map((row) => ({
        id: row.id, productId: row.product_id, productName: row.inventory_stocks.products.name,
        productSku: row.inventory_stocks.products.sku, kind: row.kind, before: row.before_on_hand, after: row.after_on_hand,
        difference: row.before_on_hand == null ? null : row.after_on_hand - row.before_on_hand,
        reservedBefore: row.before_reserved, reservedAfter: row.after_reserved, reason: row.reason,
        actor: row.users ? `${row.users.first_name} ${row.users.last_name}` : "Sistema",
        createdAt: row.created_at, saleId: row.sale_id, transferId: row.transfer_id,
      })),
    };
  }, consistentRead);
}
export async function postInventoryMovement(input, actor, requestKey) {
  requirePermissions(actor, ["inventory.write"]);
  if (!requestKey) inventoryError("IDEMPOTENCY_KEY_REQUIRED", "La operación requiere una clave de idempotencia.", 400);
  return mutateInventory(validateInventoryMovement(input), actor, requestKey);
}
export async function postInventoryTransfer(input, actor, requestKey) {
  requirePermissions(actor, ["inventory.write"]);
  if (!input?.id && !requestKey) inventoryError("IDEMPOTENCY_KEY_REQUIRED", "La transferencia requiere una clave de idempotencia.", 400);
  await expireInventoryReservations();
  return transferInventory(validateInventoryTransfer(input), actor, requestKey);
}
export async function getInventoryTransfers(query, actor) {
  if (query.has("destinationId")) {
    requirePermissions(actor, ["inventory.write"]);
    const branchId = inventoryId(query.get("branchId"));
    const destinationId = inventoryId(query.get("destinationId"));
    const productId = inventoryId(query.get("productId"));
    if (branchId === destinationId) inventoryError("INVALID_INVENTORY_DATA", "El origen y destino deben ser diferentes.", 400);
    return inventoryTransferAvailability(branchId, destinationId, productId, actor);
  }
  requirePermissions(actor, ["inventory.read"]);
  const branchId = inventoryId(query.get("branchId"));
  await inventoryBranchAccess(actor, branchId);
  const pagination = inventoryPage(query);
  const status = query.get("status");
  if (status && !["DISPATCHED", "RECEIVED", "CANCELLED"].includes(status)) {
    inventoryError("INVALID_INVENTORY_DATA", "El estado de la transferencia no es válido.", 400);
  }
  return prisma.$transaction((client) => readInventoryPage(client.inventory_transfers, pagination, {
    where: { OR: [{ source_id: branchId }, { destination_id: branchId }], ...(status ? { status } : {}) },
    include: {
      source: { select: { id: true, name: true } },
      destination: { select: { id: true, name: true } },
      products: { select: { name: true, sku: true } },
    },
    orderBy: recentInventoryOrder,
  }), consistentRead);
}

export async function getInventoryMovementProducts(query, actor) {
  requirePermissions(actor, ["inventory.read"]);
  const branchId = inventoryId(query.get("branchId"));
  await inventoryBranchAccess(actor, branchId);
  const pagination = inventoryPage(query);
  const search = (query.get("search") ?? "").trim();
  if (search.length > 100) inventoryError("INVALID_INVENTORY_DATA", "La búsqueda supera 100 caracteres.", 400);
  const match = { contains: search, mode: "insensitive" };
  return prisma.$transaction((client) => readInventoryPage(client.products, pagination, {
    where: {
      inventory_stocks: { some: { branch_id: branchId, inventory_movements: { some: {} } } },
      ...(search ? { OR: [{ name: match }, { sku: match }] } : {}),
    },
    select: { id: true, name: true, sku: true },
    orderBy: [{ sku: "asc" }, { id: "asc" }],
  }), consistentRead);
}

export async function configureInventoryBranch(input, actor) {
  requirePermissions(actor, ["inventory.manage_all"]);
  requireGlobalBranchAccess(actor);
  if (input.action === "ASSIGN") {
    const branchId = inventoryId(input.branchId), userId = inventoryId(input.userId);
    await assertBranch(prisma, branchId);
    if (input.remove === true) { await prisma.user_branches.deleteMany({ where: { user_id: userId, branch_id: branchId } }); return { assigned: false }; }
    const user = await prisma.users.findUnique({ where: { id: userId } });
    if (!user?.is_active) inventoryError("USER_NOT_FOUND", "No se encontró el empleado activo.", 404);
    await prisma.user_branches.upsert({ where: { user_id_branch_id: { user_id: userId, branch_id: branchId } }, create: { user_id: userId, branch_id: branchId }, update: {} });
    return { assigned: true };
  }
  if (input.action === "LINK_CUSTOMER" || input.action === "LINK_PATIENT") {
    const branchId = inventoryId(input.branchId), identityId = inventoryId(input.identityId);
    if (input.identityVerified !== true) inventoryError("IDENTITY_VERIFICATION_REQUIRED", "Confirme la identidad y su relación con la sucursal.", 400);
    return prisma.$transaction(async (client) => {
      await assertBranch(client, branchId);
      if (input.action === "LINK_CUSTOMER") {
        if (!await client.customers.findUnique({ where: { id: identityId }, select: { id: true } })) {
          inventoryError("CUSTOMER_NOT_FOUND", "No se encontró el cliente.", 404);
        }
        const link = { customer_id: identityId, branch_id: branchId };
        await client.customer_branches.upsert({ where: { customer_id_branch_id: link }, create: link, update: {} });
      } else {
        if (!await client.patients.findUnique({ where: { id: identityId }, select: { id: true } })) {
          inventoryError("PATIENT_NOT_FOUND", "No se encontró el paciente.", 404);
        }
        const link = { patient_id: identityId, branch_id: branchId };
        await client.patient_branches.upsert({ where: { patient_id_branch_id: link }, create: link, update: {} });
      }
      return { linked: true };
    });
  }
  const data = { name: inventoryText(input.name, "El nombre", 200), address: input.address ? inventoryText(input.address, "La dirección") : null,
    information_source: inventoryText(input.informationSource, "La fuente de la información"), pickup_enabled: input.pickupEnabled === true };
  if (input.id) return mapBranch(await prisma.branches.update({ where: { id: inventoryId(input.id) }, data }));
  return mapBranch(await prisma.branches.create({ data: { ...data, code: inventoryText(input.code, "El código", 80).toUpperCase() } }));
}
export async function renewInventoryReservation(saleId, actor) {
  requirePermissions(actor, ["sales.update"]);
  await expireInventoryReservations();
  const id = inventoryId(saleId), sale = await prisma.sales.findUnique({ where: { id } });
  if (!sale) inventoryError("SALE_NOT_FOUND", "No se encontró el pedido.", 404);
  await inventoryBranchAccess(actor, sale.branch_id);
  await retryTransaction(prisma, (client) => reserveSaleInventory(client, id, actor.userId));
  return { reserved: true };
}
function importCounts(input) {
  if (!Array.isArray(input.counts) || !input.counts.length || input.counts.length > INVENTORY_IMPORT_LIMIT) {
    inventoryError("INVALID_INVENTORY_IMPORT", "El conteo debe incluir entre 1 y 500 productos.", 400);
  }
  const entries = input.counts.map((entry, index) => ({
    row: index + 1,
    productId: inventoryId(entry?.productId),
    quantity: entry?.quantity,
    ...(Object.hasOwn(entry, "expectedVersion") ? { expectedVersion: inventoryVersion(entry.expectedVersion) } : {}),
  }));
  if (new Set(entries.map(({ productId }) => productId)).size !== entries.length) {
    inventoryError("INVALID_INVENTORY_IMPORT", "No puede repetir productos en un conteo.", 400);
  }
  return entries;
}

function reviewImportRow(entry, matches, duplicate) {
  const product = matches.length === 1 ? matches[0] : null;
  const current = mapStock(product?.inventory_stocks[0]);
  const validQuantity = Number.isSafeInteger(entry.quantity) && entry.quantity >= 0 && entry.quantity <= 1_000_000;
  let error = null;
  let errorCode = null;
  if (duplicate) error = "SKU repetido en el archivo";
  else if (!validQuantity) error = "Cantidad no válida";
  else if (matches.length > 1) error = "SKU ambiguo. Requiere conciliación.";
  else if (!product) error = "Sin coincidencia. Revise el producto en el catálogo.";
  else if (product.inventory_mode !== "TRACKED") error = "Producto sin control físico configurado";
  else if (Object.hasOwn(entry, "expectedVersion") && entry.expectedVersion !== current.version) {
    errorCode = "STOCK_VERSION_CHANGED";
    error = "Las existencias cambiaron desde que registró el conteo. Revise y reconfirme esta fila.";
  } else if (entry.quantity < current.reserved) {
    errorCode = "INSUFFICIENT_STOCK";
    error = "La cantidad física es menor que las unidades reservadas.";
  }
  return {
    row: entry.row, sku: product?.sku ?? entry.sku ?? "", quantity: validQuantity ? entry.quantity : null,
    productId: product?.id ?? entry.productId ?? null, name: product?.name ?? null, current, error, errorCode,
  };
}

export async function previewInventoryImport(input, actor) {
  requirePermissions(actor, ["inventory.write"]);
  const branchId = inventoryId(input.branchId);
  await inventoryBranchAccess(actor, branchId);
  await assertBranch(prisma, branchId);
  const byId = Object.hasOwn(input, "counts");
  let entries;
  if (byId) entries = importCounts(input);
  else {
    try { entries = parseInventoryCsv(input.csv); }
    catch (error) { inventoryError("INVALID_INVENTORY_IMPORT", error.message, 400); }
  }
  const products = await prisma.products.findMany({
    ...(byId ? { where: { id: { in: entries.map(({ productId }) => productId) } } } : {}),
    select: { id: true, sku: true, name: true, inventory_mode: true, inventory_stocks: { where: { branch_id: branchId } } },
  });
  const matches = new Map();
  const counts = new Map();
  const keyFor = (entry) => byId ? entry.productId : normalizeInventorySku(entry.sku);
  for (const product of products) {
    const key = byId ? product.id : normalizeInventorySku(product.sku);
    if (!matches.has(key)) matches.set(key, []);
    matches.get(key).push(product);
  }
  for (const entry of entries) {
    const key = keyFor(entry);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return { branchId, rows: entries.map((entry) => {
    const key = keyFor(entry);
    return reviewImportRow(entry, matches.get(key) ?? [], counts.get(key) > 1);
  }) };
}

export async function applyInventoryImport(input, actor, requestKey) {
  requirePermissions(actor, ["inventory.write"]);
  if (!requestKey || input.confirm !== true || !Array.isArray(input.rows) || !input.rows.length || input.rows.length > INVENTORY_IMPORT_LIMIT) {
    inventoryError("IMPORT_CONFIRMATION_REQUIRED", "Revise las filas y confirme explícitamente la carga.", 400);
  }
  const branchId = inventoryId(input.branchId);
  await inventoryBranchAccess(actor, branchId);
  const reason = inventoryText(input.reason, "El origen de la carga");
  const rows = input.rows.map((row) => validateInventoryMovement({
    ...row, branchId, kind: row?.current?.version == null ? "COUNT" : "ADJUST", expectedVersion: row?.current?.version, reason,
  }));
  if (new Set(rows.map((r) => r.productId)).size !== rows.length) inventoryError("INVALID_INVENTORY_IMPORT", "No puede repetir productos en una carga.", 400);
  const results = [];
  for (const row of rows) {
    const key = createHash("sha256").update(requestKey + ":" + row.productId).digest("hex");
    try {
      results.push({ productId: row.productId, success: true, stock: await mutateInventory(row, actor, key) });
    } catch (error) {
      const known = error instanceof AppError && error.status < 500;
      results.push({ productId: row.productId, success: false, code: known ? error.code : "RETRY_REQUIRED",
        error: known ? error.message : "No se pudo confirmar el resultado. Reintente la misma carga antes de editarla." });
    }
  }
  return { results, completed: results.every((r) => r.success), batchId: requestKey };
}
