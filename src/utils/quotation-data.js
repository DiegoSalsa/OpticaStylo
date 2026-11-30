export const QUOTATION_EMAIL = "QUOTATION_EMAIL";

export function quotationState(sale, now = Date.now()) {
  if (sale.status === "CANCELLED" && sale.isQuotation) return "cancelled";
  if (sale.status !== "QUOTATION") return null;
  if (sale.quotationValidUntil && new Date(sale.quotationValidUntil).getTime() <= now) return "expired";
  if (sale.discount && !sale.discount.authorizedBy) return "approval";
  return "current";
}

export const QUOTATION_STATES = {
  approval: "Pendiente de autorización",
  cancelled: "Cancelada",
  current: "Vigente",
  expired: "Vencida",
};

export const QUOTATION_NOTICE = "Los precios y las existencias se revalidan al confirmar la venta.";
export const QUOTATION_DISCLAIMER = "Cotización comercial. No acredita un pago.";

export function quotationDocumentData(sale) {
  return {
    branch: sale.branch ? { address: sale.branch.address, name: sale.branch.name } : null,
    createdAt: sale.createdAt,
    customer: sale.customer ? {
      firstNames: sale.customer.firstNames,
      lastNames: sale.customer.lastNames,
    } : null,
    discount: sale.discount ? {
      amountCents: sale.discount.amountCents,
      authorized: Boolean(sale.discount.authorizedBy),
    } : null,
    items: (sale.items ?? []).map((item) => ({
      configuration: item.mount && (item.mount.source === "CUSTOMER_FRAME" ? "Montura del cliente"
        : (sale.items.find((frame) => frame.productId === item.mount.frameProductId)?.name ?? "Montura incluida")),
      lineTotalCents: item.lineTotalCents,
      name: item.name,
      quantity: item.quantity,
      sku: item.sku,
      unitPriceCents: item.unitPriceCents,
    })),
    opticalAdditions: (sale.opticalAdditions ?? []).map((item) => ({
      description: item.description,
      lineTotalCents: item.lineTotalCents,
      name: item.name,
      quantity: item.quantity,
      unitPriceCents: item.unitPriceCents,
    })),
    quotationValidUntil: sale.quotationValidUntil,
    saleNumber: sale.saleNumber,
    shippingFeeCents: sale.shippingFeeCents ?? 0,
    state: quotationState(sale),
    subtotalCents: sale.subtotalCents,
    totalCents: sale.totalCents,
    updatedAt: sale.updatedAt,
  };
}
