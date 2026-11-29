import { prisma } from "../db/prisma.js";
import { inventoryError } from "./inventory-repository.js";

function mapProduct(row) {
  if (!row) return null;
  return {
    category: row.category, createdAt: row.created_at, id: row.id,
    inventoryMode: row.inventory_mode,
    isActive: row.is_active, isTestData: row.is_test_data, name: row.name,
    requiresPrescription: row.requires_prescription, sku: row.sku,
    unitPriceCents: Number(row.unit_price_cents), updatedAt: row.updated_at,
  };
}

async function insertEvent(client, productId, eventType, changedFields, actorUserId) {
  // Registrar el evento de dominio para conservar la trazabilidad histórica de la operación
  await client.product_events.create({ data: {
    changed_fields: changedFields,
    event_type: eventType,
    performed_by: actorUserId,
    product_id: productId,
  } });
}

export async function createProduct(product, actorUserId) {
  // Ejecutar las operaciones relacionadas en una transacción para evitar estados parciales
  return prisma.$transaction(async (client) => {
    const created = await client.products.create({ data: {
      category: product.category, created_by: actorUserId, is_active: true,
      inventory_mode: product.inventoryMode,
      name: product.name, requires_prescription: product.requiresPrescription,
      sku: product.sku, unit_price_cents: product.unitPriceCents, updated_by: actorUserId,
    } });
    await insertEvent(client, created.id, "CREATED", [], actorUserId);
    return mapProduct(created);
  });
}

export async function findProductById(productId) {
  return mapProduct(await prisma.products.findUnique({ where: { id: productId } }));
}

export async function listProducts({ category, excludeCategory = null, includeTestData = true, isActive, page, pageSize, search, sku, sort = "featured", prescription = "all", availability = "all" }) {
  const onlineBranch = { is_active: true, OR: [{ pickup_enabled: true }, { shipping_enabled: true }] };
  const hasOnlineBranch = availability === "available" && Boolean(await prisma.branches.findFirst({where:onlineBranch,select:{id:true}}));
  const where = {
    ...(category ? { category } : {}),
    ...(sku ? { sku } : {}),
    ...(excludeCategory ? { NOT: { category: excludeCategory } } : {}),
    ...(typeof isActive === "boolean" ? { is_active: isActive } : {}),
    ...(!includeTestData ? { is_test_data: false } : {}),
    // El marco permite configurar cristales; su compra individual nunca exige receta.
    AND: [
      ...(prescription === "optional" ? [{ category: "FRAME" }] : []),
      ...(prescription === "not-required" ? [{ category: { not: "FRAME" } }] : []),
      ...(availability === "available" ? [{ OR: [
        ...(hasOnlineBranch ? [{ inventory_mode: "ON_DEMAND" }] : []),
        { inventory_mode: "TRACKED", inventory_stocks: { some: {
          branches: onlineBranch, on_hand: { gt: prisma.inventory_stocks.fields.reserved },
        } } },
      ] }] : []),
    ],
    ...(search ? { OR: [
      { sku: { contains: search, mode: "insensitive" } },
      { name: { contains: search, mode: "insensitive" } },
    ] } : {}),
  };
  // Ordenar todo el catálogo antes de paginar y desempatar por ID evita saltos entre páginas.
  const orderBy = sort === "price-asc" ? [{ unit_price_cents: "asc" }, { id: "asc" }]
    : sort === "price-desc" ? [{ unit_price_cents: "desc" }, { id: "asc" }]
      : sort === "newest" ? [{ created_at: "desc" }, { id: "asc" }]
        : [{ is_active: "desc" }, { category: "asc" }, { name: "asc" }, { id: "asc" }];
  // Ejecutar las operaciones relacionadas en una transacción para evitar estados parciales
  const [items, total] = await prisma.$transaction([
    prisma.products.findMany({
      orderBy,
      skip: (page - 1) * pageSize, take: pageSize, where,
    }),
    prisma.products.count({ where }),
  ]);
  return { items: items.map(mapProduct), page, pageSize, total, totalPages: total ? Math.ceil(total / pageSize) : 0 };
}

export async function updateProduct(productId, product, changedFields, actorUserId) {
  // Ejecutar las operaciones relacionadas en una transacción para evitar estados parciales
  return prisma.$transaction(async (client) => {
    await client.$queryRaw`SELECT id FROM products WHERE id = ${productId}::uuid FOR UPDATE`;
    const existing = await client.products.findUnique({ where: { id: productId } });
    if (!existing) return null;
    if (existing.inventory_mode !== product.inventoryMode && (await client.inventory_stocks.count({ where: { product_id: productId, OR: [{ on_hand: { gt: 0 } }, { reserved: { gt: 0 } }] } }) || await client.inventory_transfers.count({ where: { product_id: productId, status: "DISPATCHED" } }))) inventoryError("INVENTORY_MODE_LOCKED", "Debe conciliar las existencias y transferencias antes de cambiar el modo de inventario.");
    const updated = await client.products.update({ data: {
      category: product.category, is_active: product.isActive, name: product.name,
      inventory_mode: product.inventoryMode,
      requires_prescription: product.requiresPrescription, sku: product.sku,
      unit_price_cents: product.unitPriceCents, updated_by: actorUserId,
    }, where: { id: productId } });
    await insertEvent(client, productId, "UPDATED", changedFields, actorUserId);
    return mapProduct(updated);
  });
}

export async function listProductEvents(productId) {
  const events = await prisma.product_events.findMany({
    orderBy: [{ created_at: "asc" }, { id: "asc" }], where: { product_id: productId },
  });
  return events.map((row) => ({
    changedFields: row.changed_fields, createdAt: row.created_at,
    eventType: row.event_type, id: Number(row.id), performedBy: row.performed_by,
  }));
}
