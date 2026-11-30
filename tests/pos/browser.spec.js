import {test,expect} from "@playwright/test";
import {randomUUID} from "node:crypto";
import {writeFile} from "node:fs/promises";
import {database,ids,prescription} from "../prescriptions/helpers.js";
import {evaluation} from "../evaluation-data.js";
import {inventoryDemo} from "../inventory/data.js";
const branchId=inventoryDemo.branches[0];
test.beforeEach(async()=>{const db=database();try{await db.public_request_rate_limits.deleteMany();}finally{await db.$disconnect();}});
async function login(page,email=evaluation.adminEmail){await page.goto("/ingresar");await page.getByLabel("Correo electrónico",{exact:true}).fill(email);await page.getByLabel("Contraseña",{exact:true}).fill(evaluation.password);await page.getByRole("button",{name:"Ingresar de forma segura",exact:true}).click();await expect(page).toHaveURL(/\/app$/);}
async function open(page){
  const name=`Caja navegador ${randomUUID()}`;
  const result=await page.request.post("/api/cash-register/terminals",{data:{branchId,name}});expect(result.status()).toBe(201);const terminal=(await result.json()).data;
  await page.goto("/app/ventas");await page.getByRole("combobox",{name:"Sucursal de la venta",exact:true}).selectOption(branchId);
  await page.getByRole("combobox",{name:"Punto de cobro",exact:true}).selectOption(terminal.id);
  await page.getByLabel("Fondo inicial de efectivo",{exact:true}).fill("10000");
  const response=page.waitForResponse((r)=>new URL(r.url()).pathname === "/api/cash-register"&&r.request().method()==="POST");
  await page.getByRole("button",{name:"Abrir caja",exact:true}).click();const created=await response;expect(created.status()).toBe(201);const session=(await created.json()).data;
  await expect(page.getByRole("status").filter({hasText:"Caja abierta y asociada"})).toBeVisible();return {terminal,name,session};
}
async function search(page,sku){await page.getByRole("textbox",{name:"Buscar productos",exact:true}).fill(sku);const button=page.locator(".product-results button").filter({hasText:sku});await expect(button).toHaveCount(1);return button;}
async function confirmPayment(page) {
  await page.getByRole("button", { name: "Revisar cobro", exact: true }).click();
  await page.getByRole("button", { name: "Confirmar cobro", exact: true }).click();
}
test("Apertura, pago dividido con vuelto, retiro, arqueo e historial persistente",async({page},info)=>{
  const errors=[];page.on("pageerror",e=>errors.push(e.message));await login(page);const {terminal,name,session}=await open(page);
  const sku=`INV-NAVEGADOR-${info.project.name==="movil"?2:1}`;await(await search(page,sku)).click();
  await page.getByRole("button",{name:"Continuar al cobro",exact:true}).click();await expect(page.getByRole("heading",{name:/Cobrar venta/})).toBeVisible();
  await page.getByRole("button",{name:"Dividir pago / agregar medio",exact:true}).click();
  await page.getByLabel("Importe del pago 1",{exact:true}).fill("600");await page.getByLabel("Efectivo recibido 1",{exact:true}).fill("1000");
  await expect(page.getByLabel("Importe del pago 2",{exact:true})).toHaveValue("400");
  await expect(page.getByText(/Vuelto.*400/)).toBeVisible();
  await page.getByRole("combobox",{name:"Medio de pago 2",exact:true}).selectOption("TRANSBANK");await page.getByLabel("Referencia o folio 2",{exact:true}).fill("TERMINAL-SINTETICO-SIN-COBRO-REAL");
  await confirmPayment(page);await expect(page.getByText("Venta pagada. Existencias descontadas de Sucursal sintética A.",{exact:true})).toBeVisible();
  await expect(page.getByRole("link", {name:/Comprobante N.º/})).toHaveCount(2);
  await page.getByText("Administrar caja",{exact:true}).click();
  await page.getByText("Ingreso, egreso o retiro de efectivo",{exact:true}).click();await page.getByRole("combobox",{name:"Movimiento",exact:true}).selectOption("WITHDRAWAL");await page.getByLabel("Monto del movimiento",{exact:true}).fill("200");await page.getByLabel("Motivo del movimiento",{exact:true}).fill("Retiro sintético de jornada");await page.getByRole("button",{name:"Registrar movimiento",exact:true}).click();await expect(page.getByRole("status").filter({hasText:"Movimiento registrado."})).toBeVisible();
  const summary=(await(await page.request.get(`/api/cash-register/${session.id}`)).json()).data;expect(summary.expectedAmountCents).toBe(10400);expect(summary.electronicPaymentsCents).toBe(400);
  await page.getByText("Cerrar y arquear caja",{exact:true}).click();await page.getByLabel("Efectivo contado al cierre",{exact:true}).fill("10400");await page.getByRole("button",{name:"Confirmar cierre de caja",exact:true}).click();await expect(page.getByRole("status").filter({hasText:"Cierre guardado."})).toBeVisible();
  await page.reload();await expect(page.getByRole("combobox",{name:"Sucursal de la venta",exact:true})).toHaveValue(branchId);await page.getByRole("combobox",{name:"Punto de cobro",exact:true}).selectOption(terminal.id);
  await page.getByText("Administrar caja",{exact:true}).click();
  await page.getByText("Historial de aperturas y cierres",{exact:true}).click();await page.locator("tr").filter({hasText:name}).getByRole("button",{name:"Ver cierre",exact:true}).click();await expect(page.getByText(/Caja cerrada · Contado:/)).toContainText("10.400");
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);expect(errors).toEqual([]);
});
test("Cliente comercial, cotización y stock del local; empleado no puede operar caja ajena",async({page})=>{
  await login(page);const {terminal}=await open(page),sku=`POS-UI-${randomUUID()}`.toUpperCase(),productName=`Marco de prueba ${sku}`;
  const created=await page.request.post("/api/products",{data:{sku,name:productName,category:"FRAME",unitPriceCents:1000,requiresPrescription:false}});expect(created.status()).toBe(201);const product=(await created.json()).data;
  const count=await page.request.post("/api/inventory",{headers:{"X-Idempotency-Key":randomUUID()},data:{branchId,productId:product.id,kind:"COUNT",quantity:2,expectedVersion:null,reason:"Conteo sintético del caso de navegador"}});expect(count.status()).toBe(200);
  await page.getByText("Cliente e historial (opcional)",{exact:true}).click();await page.getByRole("button",{name:"+ Crear cliente",exact:true}).click();await page.getByLabel("Nombre",{exact:true}).fill("Comprador POS sintético");await page.getByLabel("Correo opcional",{exact:true}).fill(`pos-ui-${randomUUID()}@example.invalid`);await page.getByRole("button",{name:"Crear y seleccionar",exact:true}).click();await expect(page.getByRole("status").filter({hasText:"Cliente creado y seleccionado"})).toBeVisible();await expect(page.getByRole("heading",{name:"Paciente",exact:true})).toHaveCount(0);
  const button=await search(page,sku);await button.click();await button.click();await expect(button).toBeDisabled();await page.getByRole("button",{name:`Restar una unidad de ${productName}`,exact:true}).click();
  await page.locator(".pos-discount summary").click();
  await page.getByLabel("Descuento manual (CLP)",{exact:true}).fill("100");await page.getByLabel("Motivo obligatorio",{exact:true}).fill("Convenio sintético autorizado");await page.getByLabel("Correo del supervisor",{exact:true}).fill(evaluation.adminEmail);await page.getByLabel("Contraseña del supervisor",{exact:true}).fill(evaluation.password);await page.getByRole("button",{name:"Autorizar descuento",exact:true}).click();await expect(page.getByRole("status").filter({hasText:"Descuento autorizado temporalmente"})).toBeVisible();
  const quotedResponse=page.waitForResponse((r)=>r.url().endsWith("/api/sales")&&r.request().method()==="POST");await page.getByRole("button",{name:"Crear cotización",exact:true}).click();const quote=(await(await quotedResponse).json()).data;await expect(page.getByRole("status").filter({hasText:/Cotización N.º.*creada/})).toBeVisible();
  await page.getByRole("button",{name:"Nueva venta",exact:true}).click();await page.getByRole("button",{name:"Cotizaciones",exact:true}).click();await page.getByRole("article",{name:`Cotización N.º ${quote.saleNumber}`, exact:true}).getByRole("button",{name:"Cargar para vender",exact:true}).click();await page.getByRole("button",{name:"Confirmar y cobrar",exact:true}).click();
  await page.getByRole("combobox",{name:"Medio de pago 1",exact:true}).selectOption("BANK_TRANSFER");await page.getByLabel("Referencia o folio 1",{exact:true}).fill("TRANSFERENCIA-VERIFICADA-SINTETICA");await confirmPayment(page);await expect(page.getByText("Venta pagada. Existencias descontadas de Sucursal sintética A.",{exact:true})).toBeVisible();
  await page.getByText("Compras anteriores del cliente",{exact:true}).click();await expect(page.getByRole("button",{name:/Ver compra N.º/})).toBeVisible();
  await page.request.post("/api/auth/logout");await login(page,inventoryDemo.staffEmail);await page.goto("/app/ventas");await expect(page.getByRole("combobox",{name:"Sucursal de la venta",exact:true}).locator(`option[value="${inventoryDemo.branches[1]}"]`)).toHaveCount(0);
  await page.getByRole("combobox",{name:"Sucursal de la venta",exact:true}).selectOption(branchId);await page.getByRole("combobox",{name:"Punto de cobro",exact:true}).selectOption(terminal.id);await expect(page.getByRole("alert").filter({hasText:"otro responsable"})).toBeVisible();await expect(page.getByRole("button",{name:"Abrir caja",exact:true})).toHaveCount(0);
});
test("Reabrir una cotización óptica conserva la receta externa y sus valores autorizados",async({page})=>{
  await login(page);const {session}=await open(page);
  const db = database();
  try {
    const patientBranch = { patient_id: evaluation.patientId, branch_id: branchId };
    const customerBranch = { customer_id: evaluation.customerId, branch_id: branchId };
    await db.patient_branches.upsert({ where: { patient_id_branch_id: patientBranch }, update: {}, create: patientBranch });
    await db.customer_branches.upsert({ where: { customer_id_branch_id: customerBranch }, update: {}, create: customerBranch });
  } finally {
    await db.$disconnect();
  }
  const externalResponse=await page.request.post("/api/external-prescriptions",{data:{branchId,customerId:evaluation.customerId,patientId:evaluation.patientId,confirmedData:prescription}});expect(externalResponse.status(), await externalResponse.text()).toBe(201);const external=(await externalResponse.json()).data;
  const quoteResponse=await page.request.post("/api/sales",{headers:{"X-Idempotency-Key":randomUUID()},data:{operation:"QUOTATION",branchId,cashSessionId:session.id,customerId:evaluation.customerId,patientId:evaluation.patientId,externalPrescriptionId:external.id,items:[{productId:ids.frame,quantity:1},{productId:ids.lens,quantity:1,mount:{source:"SOLD_FRAME",frameProductId:ids.frame}}]}});expect(quoteResponse.status()).toBe(201);const quote=(await quoteResponse.json()).data;
  expect((await page.request.patch("/api/auth/me", { data: { branchId: inventoryDemo.branches[1] } })).status()).toBe(200);
  expect((await page.request.get(`/api/external-prescriptions/${external.id}?branchId=${inventoryDemo.branches[1]}`)).status()).toBe(404);
  await page.reload();
  await page.getByRole("button",{name:"Cotizaciones",exact:true}).click();await page.getByRole("article",{name:`Cotización N.º ${quote.saleNumber}`,exact:true}).getByRole("button",{name:"Cargar para vender",exact:true}).click();
  await expect(page.getByLabel("OD sphere",{exact:true})).toHaveValue("-1.25");await expect(page.getByLabel("Distancia pupilar",{exact:true})).toHaveValue("62");const confirmed=page.waitForResponse((r)=>r.url().endsWith(`/api/sales/${quote.id}/confirm`)&&r.request().method()==="POST");await page.getByRole("button",{name:"Confirmar y cobrar",exact:true}).click();expect((await confirmed).status()).toBe(200);
  const persisted=(await(await page.request.get(`/api/sales/${quote.id}`)).json()).data;expect(persisted.status).toBe("PENDING");expect(persisted.externalPrescription.id).toBe(external.id);expect(persisted.patient.id).toBe(evaluation.patientId);
});

test("Escaneo exacto, ticket con varios productos y borrador aislado por sucursal", async ({ page }) => {
  await login(page);
  await page.goto("/app/ventas");
  const branch = page.getByRole("combobox", { name: "Sucursal de la venta", exact: true });
  await branch.selectOption(branchId);
  const scanner = page.getByRole("textbox", { name: "Ingresar SKU con escáner" });
  const exactLookup = page.waitForResponse((response) => new URL(response.url()).searchParams.get("sku") === "INV-NAVEGADOR-1");
  await scanner.fill("inv-navegador-1");
  await scanner.press("Enter");
  expect((await exactLookup).status()).toBe(200);
  const ticket = page.locator(".pos-ticket");
  await expect(ticket.locator(".ticket-line")).toHaveCount(1);
  await (await search(page, "INV-NAVEGADOR-2")).click();
  await expect(ticket.locator(".ticket-line")).toHaveCount(2);
  page.once("dialog", (dialog) => dialog.dismiss());
  await branch.selectOption(inventoryDemo.branches[1]);
  await expect(branch).toHaveValue(branchId);
  await expect(ticket.locator(".ticket-line")).toHaveCount(2);
  await page.getByRole("button", { name: "Pausar ticket" }).click();
  await expect(ticket.locator(".ticket-line")).toHaveCount(0);
  await branch.selectOption(inventoryDemo.branches[1]);
  await expect(page.getByRole("button", { name: "Recuperar ticket pausado" })).toHaveCount(0);
  await branch.selectOption(branchId);
  await page.getByRole("button", { name: "Recuperar ticket pausado" }).click();
  await expect(ticket.locator(".ticket-line")).toHaveCount(2);
  page.once("dialog", (dialog) => dialog.accept());
  await page.reload();
  await expect(ticket.locator(".ticket-line")).toHaveCount(2);
  await ticket.getByRole("button", { name: /^Quitar / }).first().click();
  await expect(ticket.locator(".ticket-line")).toHaveCount(1);
});

test("Abono recupera una respuesta perdida y reintenta solo el comprobante", async ({ page }) => {
  await login(page);
  const { session } = await open(page);
  await (await search(page, "INV-NAVEGADOR-1")).click();
  await expect(page.getByRole("heading", { name: "Paciente", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Continuar al cobro", exact: true }).click();
  await expect(page.getByRole("heading", { name: /Cobrar venta/ })).toBeVisible();
  expect(new URL(page.url()).searchParams.get("saleId")).toBeTruthy();
  await page.reload();
  await expect(page.getByLabel("Importe del pago 1", { exact: true })).toHaveValue("1000");
  await expect(page.getByRole("combobox", { name: "Sucursal de la venta" })).toBeDisabled();
  const id = new URL(page.url()).searchParams.get("saleId");
  const paymentPath = `/api/sales/${id}/payments`;
  const receiptPath = `/api/sales/${id}/receipt`;
  let posts = 0;
  await page.route((url) => url.pathname === paymentPath, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    posts += 1;
    if (posts > 1) return route.continue();
    expect((await route.fetch()).status()).toBe(201);
    await route.abort("failed");
  });
  const receiptRequest = (url) => url.pathname === receiptPath;
  const receiptFailure = (route) => route.fulfill({ status: 503, json: { success: false, error: { message: "Fallo sintético del comprobante" } } });
  await page.route(receiptRequest, receiptFailure);
  await page.getByRole("radio", { name: "Abono parcial" }).check();
  await page.getByLabel("Importe del abono").fill("400");
  await page.getByLabel("Efectivo recibido 1").fill("500");
  await confirmPayment(page);
  await expect(page.getByRole("alert").filter({ hasText: "El cobro quedó registrado" })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "Abono confirmado" })).toContainText("600");
  expect(posts).toBe(1);
  const getSale = async () => (await (await page.request.get(`/api/sales/${id}`)).json()).data;
  const abono = await getSale();
  expect(abono.payments).toHaveLength(1);
  expect(abono.payments[0]).toMatchObject({ amountCents: 400, changeCents: 100, cashSessionId: session.id });
  await page.unroute(receiptRequest, receiptFailure);
  await page.reload();
  await page.getByRole("button", { name: "Emitir comprobante del pago" }).click();
  await expect(page.getByRole("link", { name: /Comprobante N.º/ })).toBeVisible();
  expect(posts).toBe(1);
  await expect(page.getByLabel("Importe del pago 1", { exact: true })).toHaveValue("600");
  await page.getByLabel("Efectivo recibido 1").fill("1000");
  await confirmPayment(page);
  await expect(page.getByText(/Venta pagada. Existencias descontadas/)).toBeVisible();
  expect(posts).toBe(2);
  expect((await getSale()).payments).toHaveLength(2);
  await page.reload();
  await expect(page.getByRole("button", { name: "Confirmar cobro", exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Comprobante N.º/ })).toHaveCount(2);
});

test("Listados independientes y cotización editable con detalle, PDF y envío contextual", async ({ page }, info) => {
  await login(page);
  await page.goto("/app/ventas");
  await page.getByRole("combobox", { name: "Sucursal de la venta" }).selectOption(branchId);
  const scanner = page.getByRole("textbox", { name: "Ingresar SKU con escáner" });
  await scanner.fill("INV-NAVEGADOR-2");
  await scanner.press("Enter");
  await expect(page.locator(".ticket-line")).toHaveCount(1);
  await expect(scanner).toBeFocused();

  if (info.project.name === "escritorio") {
    await page.getByRole("textbox", { name: "Buscar productos", exact: true }).fill("INV-NAVEGADOR");
    await expect(page.locator(".product-results button")).toHaveCount(2);
    for (const [width, height] of [[1600, 1080], [1280, 800], [820, 1040], [390, 844]]) {
      await page.setViewportSize({ width, height });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: info.outputPath(`mostrador-${width}.png`), fullPage: true });
    }
    await page.setViewportSize({ width: 1440, height: 960 });
  }

  const created = page.waitForResponse((res) => new URL(res.url()).pathname === "/api/sales" && res.request().method() === "POST");
  await page.getByRole("button", { name: "Crear cotización", exact: true }).click();
  const quote = (await (await created).json()).data;
  const title = `Cotización N.º ${quote.saleNumber}`;
  await expect(page.locator(".ticket-head h2")).toHaveText(title);

  const listRequest = (view, params) => page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === "/api/sales" && url.searchParams.get("view") === view && params(url.searchParams);
  });
  await page.getByRole("button", { name: "Consultar ventas", exact: true }).click();
  const filtered = listRequest("pos-sales", (params) => params.get("paymentState") === "paid");
  await page.getByRole("combobox", { name: "Estado de cobro" }).selectOption("paid");
  await filtered;
  const all = listRequest("pos-sales", (params) => !params.has("paymentState"));
  await page.getByRole("combobox", { name: "Estado de cobro" }).selectOption("");
  await all;
  await page.getByRole("textbox", { name: "Buscar ventas" }).fill("Cliente residual");
  const residual = listRequest("pos-sales", (params) => params.get("search") === "Cliente residual" && params.get("paymentState") === "paid");
  await page.getByRole("combobox", { name: "Estado de cobro" }).selectOption("paid");
  await residual;
  const clear = listRequest("quotations", (params) => !params.has("paymentState") && !params.has("search"));
  await page.getByRole("button", { name: "Cotizaciones", exact: true }).click();
  await clear;
  await expect(page.getByRole("textbox", { name: "Buscar cotizaciones" })).toHaveValue("");
  const operation = page.getByRole("article", { name: title, exact: true });
  await expect(operation).toBeVisible();
  if (info.project.name === "escritorio") await page.screenshot({ path: info.outputPath("listado-cotizaciones.png"), fullPage: true });
  await operation.getByRole("button", { name: "Ver cotización" }).click();
  const detail = page.getByRole("dialog", { name: title });
  await expect(detail).toBeVisible();
  await expect(detail.getByText("Total cotizado")).toBeVisible();
  await expect(detail.getByRole("link", { name: "Imprimir" })).toHaveAttribute("href", `/api/sales/${quote.id}/quotation/pdf`);
  const download = await detail.getByRole("link", { name: "Descargar PDF" }).getAttribute("href");
  const pdf = await page.request.get(download);
  expect(pdf.status()).toBe(200);
  expect(pdf.headers()["content-type"]).toBe("application/pdf");
  if (info.project.name === "escritorio") {
    await writeFile(info.outputPath("cotizacion-guardada.pdf"), await pdf.body());
    await page.screenshot({ path: info.outputPath("detalle-cotizacion.png"), fullPage: true });
  }
  await detail.getByRole("button", { name: "Enviar por correo" }).click();
  await detail.getByRole("textbox", { name: "Correo del destinatario" }).fill("cliente@example.invalid");
  await expect(detail.getByText("El envío está deshabilitado. Puedes descargar el PDF.")).toBeVisible();
  await expect(detail.getByRole("button", { name: "Confirmar envío" })).toBeDisabled();
  await detail.getByRole("button", { name: "Editar o convertir en venta" }).click();
  await expect(detail).toHaveCount(0);
  await page.locator(".ticket-line").getByRole("button", { name: /^Agregar / }).click();
  const revised = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/sales/${quote.id}` && response.request().method() === "PATCH");
  await page.getByRole("button", { name: "Guardar cotización" }).click();
  expect((await (await revised).json()).data.totalCents).toBe(quote.totalCents * 2);
  const updatedPdf = await page.request.get(download);
  expect((await updatedPdf.body()).equals(await pdf.body())).toBe(false);
});
