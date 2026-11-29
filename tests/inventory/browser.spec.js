import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { database } from "../prescriptions/helpers.js";
import { evaluation } from "../evaluation-data.js";
import { inventoryDemo } from "./data.js";

const [origin, destination] = inventoryDemo.branches;
const stockTable = (page) => page.getByRole("table", { name: /Existencias por producto/ });
const stockRow = (page, sku) => stockTable(page).getByRole("row").filter({ hasText: sku });
const chooseBranch = (page, id) => page.getByRole("combobox", { name: "Sucursal", exact: true }).selectOption(id);

test.beforeEach(async () => {
  const db = database();
  try { await db.public_request_rate_limits.deleteMany(); } finally { await db.$disconnect(); }
});

async function login(page, email = evaluation.adminEmail) {
  await page.goto("/ingresar");
  await page.getByLabel("Correo electrónico", { exact: true }).fill(email);
  await page.getByLabel("Contraseña", { exact: true }).fill(evaluation.password);
  await page.getByRole("button", { name: "Ingresar de forma segura", exact: true }).click();
  await expect(page).toHaveURL(/\/app$/);
}

async function search(page, sku) {
  await page.getByRole("searchbox", { name: "Buscar producto", exact: true }).fill(sku);
  await expect(stockRow(page, sku)).toHaveCount(1);
}

async function addProduct(page, sku) {
  const response = await page.request.post("/api/products", {
    data: { sku, name: "Armazón sintético " + sku, category: "FRAME", inventoryMode: "TRACKED",
      requiresPrescription: false, unitPriceCents: 1000 },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).data;
}

async function move(page, productId, kind, quantity) {
  const response = await page.request.post("/api/inventory", {
    headers: { "X-Idempotency-Key": randomUUID() },
    data: { productId, branchId: origin, kind, quantity, reason: "Preparación sintética comprobada" },
  });
  expect(response.status()).toBe(200);
}

async function openStock(page) {
  await page.goto("/app/inventario");
  await chooseBranch(page, origin);
}

async function manage(page, sku) {
  await page.getByRole("button", { name: "Gestionar " + sku, exact: true }).click();
  return page.getByRole("region", { name: /^Gestionar:/ });
}

async function reviewMove(panel, { kind, quantity, reason, result }) {
  if (kind) await panel.getByRole("combobox", { name: "Operación", exact: true }).selectOption(kind);
  const label = kind === "ADJUST" || kind === "COUNT" ? "Cantidad física resultante" : "Cantidad del movimiento";
  await panel.getByLabel(label, { exact: true }).fill(String(quantity));
  await panel.getByLabel("Motivo u origen", { exact: true }).fill(reason);
  await expect(panel.getByText("Físicas resultantes", { exact: true }).locator("..").getByText(String(result), { exact: true })).toBeVisible();
  await panel.getByRole("button", { name: "Revisar movimiento", exact: true }).click();
}

async function dispatch(page, productId, sku, quantity) {
  if (!(await page.getByText("Despachar transferencia", { exact: true }).evaluate((node) => node.parentElement.open))) {
    await page.getByText("Despachar transferencia", { exact: true }).click();
  }
  await page.getByRole("combobox", { name: "Sucursal de origen", exact: true }).selectOption(origin);
  await page.getByRole("searchbox", { name: "Buscar producto para transferir", exact: true }).fill(sku);
  await page.getByRole("combobox", { name: "Producto a transferir", exact: true }).selectOption(productId);
  await page.getByRole("combobox", { name: "Sucursal de destino", exact: true }).selectOption(destination);
  await page.getByLabel("Cantidad a transferir", { exact: true }).fill(String(quantity));
  await page.getByLabel("Motivo de la transferencia", { exact: true }).fill("Traslado sintético desde navegador");
  await expect(page.getByText(/Disponibles en origen:/)).toBeVisible();
  await page.getByRole("button", { name: "Revisar transferencia", exact: true }).click();
  await page.getByRole("button", { name: "Confirmar despacho", exact: true }).click();
  await expect(page.getByText(/Transferencia despachada. Está pendiente de recepción/)).toBeVisible();
}

test("Gestionar ingresos, salidas y ajustes, y transferir con sus propios campos", async ({ page }, info) => {
  const index = info.project.name === "movil" ? 1 : 0;
  const sku = "INV-NAVEGADOR-" + (index + 1);
  await login(page);
  await openStock(page);
  await search(page, sku);
  const panel = await manage(page, sku);
  await reviewMove(panel, { quantity: 2, reason: "Ingreso sintético desde navegador", result: 1002 });
  const confirm = panel.getByRole("button", { name: "Confirmar movimiento", exact: true });
  await confirm.evaluate((button) => { button.click(); button.click(); });
  await expect(panel.getByText("Movimiento registrado y auditado.", { exact: true })).toBeVisible();
  await expect(stockRow(page, sku).getByRole("cell").first()).toHaveText("1002");

  await reviewMove(panel, { kind: "EXIT", quantity: 1, reason: "Salida sintética", result: 1001 });
  await confirm.click();
  await expect(stockRow(page, sku).getByRole("cell").first()).toHaveText("1001");
  await reviewMove(panel, { kind: "ADJUST", quantity: 1004, reason: "Recuento sintético", result: 1004 });
  await confirm.click();
  await expect(stockRow(page, sku).getByRole("cell").first()).toHaveText("1004");
  await panel.getByRole("button", { name: "Ver historial de " + sku }).click();
  await expect(page.getByRole("region", { name: "Historial de movimientos" }).getByText("Recuento sintético")).toBeVisible();
  const db = database();
  try {
    expect(await db.inventory_movements.count({
      where: { branch_id: origin, product_id: inventoryDemo.browserProducts[index], kind: "ENTRY" },
    })).toBe(1);
  } finally { await db.$disconnect(); }

  await page.reload();
  await chooseBranch(page, origin);
  await search(page, sku);
  await expect(stockRow(page, sku).getByRole("cell").first()).toHaveText("1004");
  await expect(page.getByRole("region", { name: /^Gestionar:/ })).toHaveCount(0);
  await dispatch(page, inventoryDemo.browserProducts[index], sku, 2);
  await expect(stockRow(page, sku).getByRole("cell").first()).toHaveText("1002");

  await chooseBranch(page, destination);
  await search(page, sku);
  await expect(stockRow(page, sku).getByRole("cell").first()).toHaveText("3");
  const shipment = page.getByRole("region", { name: "Transferencias" }).locator("article").filter({ hasText: "Armazón inventario navegador " + (index + 1) });
  page.once("dialog", (dialog) => dialog.accept());
  await shipment.getByRole("button", { name: "Confirmar recepción física", exact: true }).click();
  await expect(page.getByText("Recepción física confirmada.", { exact: true })).toBeVisible();
  await expect(stockRow(page, sku).getByRole("cell").first()).toHaveText("5");
  await expect(shipment.getByRole("button", { name: "Confirmar recepción física" })).toHaveCount(0);

  await chooseBranch(page, origin);
  await search(page, sku);
  await dispatch(page, inventoryDemo.browserProducts[index], sku, 1);
  const cancel = shipment.getByRole("button", { name: "Cancelar y devolver al origen", exact: true });
  page.once("dialog", (dialog) => dialog.dismiss());
  await cancel.click();
  await expect(cancel).toBeVisible();
  page.once("dialog", (dialog) => dialog.accept());
  await cancel.click();
  await expect(page.getByText(/Unidades devueltas al origen/)).toBeVisible();
  await expect(stockRow(page, sku).getByRole("cell").first()).toHaveText("1002");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("Importación CSV revisada registra cero y limita las sucursales por usuario", async ({ page }) => {
  await login(page);
  const sku = "CSV-" + randomUUID().toUpperCase();
  await addProduct(page, sku);
  await openStock(page);
  await search(page, sku);
  await expect(stockRow(page, sku)).toContainText("Sin conteo");
  await page.getByText("Cargar o reconciliar un inventario desde CSV", { exact: true }).click();
  await page.getByLabel("Contenido del inventario", { exact: true }).fill("sku,cantidad\n" + sku + ",0");
  await page.getByRole("button", { name: "Previsualizar inventario", exact: true }).click();
  await expect(page.getByRole("table", { name: "Diferencias de la carga", exact: true }).getByRole("row").filter({ hasText: sku })).toContainText("Conteo inicial");
  const confirm = page.getByRole("button", { name: "Confirmar carga de inventario", exact: true });
  await expect(confirm).toBeDisabled();
  await page.getByLabel("Origen del conteo / motivo de conciliación", { exact: true }).fill("Inventario sintético revisado");
  await page.getByRole("checkbox", { name: /He revisado las coincidencias/ }).check();
  await confirm.click();
  await expect(page.getByText(/Lote aplicado/)).toBeVisible();
  await expect(stockRow(page, sku)).toContainText("Agotado");
  await page.request.post("/api/auth/logout");
  await login(page, inventoryDemo.staffEmail);
  await page.goto("/app/inventario");
  const branch = page.getByRole("combobox", { name: "Sucursal", exact: true });
  await expect(branch).toHaveValue(origin);
  await expect(branch.locator("option[value='" + destination + "']")).toHaveCount(0);
  await expect(page.getByText("Configurar sucursales y permisos", { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("Conteo físico parcial conserva cantidades entre búsquedas y sucursales, y concilia el fallo", async ({ page }) => {
  await login(page);
  const prefix = "GUIADO-" + randomUUID().slice(0, 8).toUpperCase();
  const [zero, changed, unchanged, omitted] = await Promise.all(["-CERO", "-AJUSTE", "-IGUAL", "-OMITIDO"]
    .map((suffix) => addProduct(page, prefix + suffix)));
  await move(page, changed.id, "COUNT", 5);
  await move(page, unchanged.id, "COUNT", 4);
  await openStock(page);
  await page.getByRole("button", { name: "Conteo físico", exact: true }).click();
  const panel = page.getByRole("region", { name: "Conteo físico", exact: true });
  const find = panel.getByRole("searchbox", { name: "Buscar producto para contar" });
  for (const [product, quantity] of [[zero, 0], [changed, 8], [unchanged, 4]]) {
    await find.fill(product.sku);
    await panel.getByRole("spinbutton", { name: "Cantidad contada de " + product.sku, exact: true }).fill(String(quantity));
  }
  await chooseBranch(page, destination);
  await expect(panel.getByText("0 de 500 productos incluidos", { exact: true })).toBeVisible();
  await chooseBranch(page, origin);
  await expect(panel.getByText("3 de 500 productos incluidos", { exact: true })).toBeVisible();
  await find.fill(prefix);
  await expect(panel.getByRole("spinbutton", { name: "Cantidad contada de " + omitted.sku })).toHaveValue("");
  const review = panel.getByRole("button", { name: "Revisar diferencias", exact: true });
  await review.click();
  const table = panel.getByRole("table", { name: "Diferencias del conteo físico" });
  await expect(table.getByRole("row").filter({ hasText: zero.sku })).toContainText("Conteo inicial");
  await expect(table.getByRole("row").filter({ hasText: changed.sku })).toContainText("Ajuste positivo (+3)");
  await expect(table.getByRole("row").filter({ hasText: unchanged.sku })).toContainText("Sin diferencia");
  await expect(table.getByText(omitted.sku, { exact: true })).toHaveCount(0);
  const apply = panel.getByRole("button", { name: "Aplicar conteo físico", exact: true });
  await expect(apply).toBeDisabled();
  await panel.getByLabel("Motivo general del conteo").fill("Recuento guiado sintético");
  await move(page, changed.id, "ENTRY", 1);
  const requestKeys = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/inventory/import" && request.postDataJSON()?.action === "APPLY") {
      requestKeys.push(request.headers()["x-idempotency-key"]);
    }
  });
  await page.route((url) => url.pathname === "/api/inventory/import", async (route) => {
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    await route.abort();
  }, { times: 1 });
  await panel.getByRole("checkbox", { name: /He revisado las coincidencias/ }).check();
  await apply.click();
  const retry = panel.getByRole("button", { name: "Reintentar el mismo lote", exact: true });
  await expect(retry).toBeVisible();
  await retry.click();
  const report = panel.getByRole("region", { name: "Resultado del conteo" });
  await expect(report.getByRole("alert")).toContainText("2 actualizados de 3");
  expect(requestKeys).toHaveLength(2);
  expect(requestKeys[0]).toBeTruthy();
  expect(requestKeys[1]).toBe(requestKeys[0]);
  await expect(report.getByText(/Cambiar|cambiaron/)).toBeVisible();
  await expect(panel.getByText("1 de 500 productos incluidos", { exact: true })).toBeVisible();
  await expect(panel.getByRole("spinbutton", { name: "Cantidad contada de " + zero.sku, exact: true })).toBeDisabled();
  await review.click();
  await expect(table.getByRole("row").filter({ hasText: changed.sku })).toContainText("Conflicto de versión");
  await expect(apply).toBeDisabled();
  await panel.getByRole("button", { name: "Conservar cantidad contada de " + changed.sku + " con saldo revisado" }).click();
  await expect(table.getByRole("row").filter({ hasText: changed.sku })).toContainText("Ajuste positivo (+2)");
  await panel.getByRole("checkbox", { name: /He revisado las coincidencias/ }).check();
  await apply.click();
  await expect(report.getByRole("status")).toContainText("Lote aplicado");
  const db = database();
  try {
    const rows = await db.inventory_stocks.findMany({ where: { branch_id: origin, product_id: { in: [zero.id, changed.id, unchanged.id, omitted.id] } } });
    expect(new Map(rows.map((row) => [row.product_id, row.on_hand]))).toEqual(new Map([[zero.id, 0], [changed.id, 8], [unchanged.id, 4]]));
    expect(await db.inventory_movements.count({ where: { branch_id: origin, product_id: zero.id } })).toBe(1);
  } finally { await db.$disconnect(); }
});
