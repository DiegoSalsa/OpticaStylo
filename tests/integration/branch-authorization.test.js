import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { after, before, test } from "node:test";
import { connectEvaluationDatabase, requireEvaluationDatabase } from "../../scripts/evaluation-support/evaluation-data.js";
import { fixtureRut } from "../../scripts/evaluation-support/rut-fixture.js";
import { createSessionToken, hashSessionToken, SESSION_COOKIE_NAME } from "../../src/auth/session-token.js";
import { hashPassword } from "../../src/auth/password.js";
import { mutateInventory } from "../../src/repositories/inventory-repository.js";

requireEvaluationDatabase(process.env.DATABASE_URL, process.env.STORE_E2E_SCHEMA);
const origin = process.env.EVALUATION_HTTP_URL;
assert.match(origin ?? "", /^http:\/\/127\.0\.0\.1:\d+$/);
const password = "Solo-local-autorizacion-2026!";
const branch = {};
const people = {};
const records = {};
const rangeStart = new Date(Date.now() + 86_400_000);
rangeStart.setUTCHours(0, 0, 0, 0);
const at = (hour) => new Date(rangeStart.getTime() + hour * 3_600_000);
const appointmentsRange = { from: at(0).toISOString(), to: at(24).toISOString() };
const availableDay = at(12).toISOString().slice(0, 10);
const query = (entries) => "?" + new URLSearchParams(entries);
const url = (path, id) => "/api/" + path + "/" + id;
let database;
let product;
let past;
let encounter;
let prescription;
let event;
let historicalAppointment;

async function session(user, branchId = null) {
  const token = createSessionToken();
  await database.user_sessions.create({ data: {
    user_id: user.id, active_branch_id: branchId, token_hash: hashSessionToken(token), expires_at: new Date(Date.now() + 3_600_000),
  } });
  return { ...user, token };
}

async function request(path, { actor, body, method = "GET", status = 200, idempotency } = {}) {
  const response = await fetch(origin + path, {
    method,
    headers: {
      ...(actor && { Cookie: SESSION_COOKIE_NAME + "=" + actor.token }),
      ...(body && { "Content-Type": "application/json", Origin: origin }),
      ...(idempotency && { "X-Idempotency-Key": idempotency }),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(12_000),
  });
  const media = response.headers.get("content-type");
  const payload = media?.includes("application/json") ? await response.json() : null;
  assert.equal(response.status, status, path + ": " + (payload?.error?.code ?? "") + " " + (payload?.error?.message ?? ""));
  return { data: payload?.data, error: payload?.error, media };
}

const choose = (actor, branchId, status = 200) => request("/api/auth/me", { actor, method: "PATCH", body: { branchId }, status });
const get = (actor, path, status = 200) => request(path, { actor, status });
const members = (items) => items.map(({ id }) => id).sort();

before(async () => {
  database = await connectEvaluationDatabase();
  for (const name of ["A", "B", "C"]) {
    const saved = await database.branches.create({ data: { code: "AUTH-" + name, name: "Sucursal sintética " + name, information_source: "Prueba" } });
    branch[name] = saved.id;
  }
  const hash = await hashPassword(password);
  const globalRole = await database.roles.findUniqueOrThrow({ where: { code: "ADMIN" } });
  for (const [name, grants, active] of [
    ["admin", {}, null],
    ["manager", { A: ["BRANCH_ADMIN"] }, "A"],
    ["mixed", { A: ["BRANCH_ADMIN"], B: ["CLINICAL_PROFESSIONAL"] }, null],
    ["sales", { A: ["SALES"] }, "A"],
    ["otherSales", { A: ["SALES"] }, "A"],
    ["sellerB", { B: ["SALES"] }, "B"],
    ["doctor", { A: ["CLINICAL_PROFESSIONAL"] }, "A"],
    ["peer", { A: ["CLINICAL_PROFESSIONAL"] }, "A"],
    ["dual", { A: ["SALES", "CLINICAL_PROFESSIONAL"], B: ["CLINICAL_PROFESSIONAL"] }, "A"],
    ["doctorC", { C: ["CLINICAL_PROFESSIONAL"] }, "C"],
    ["orphan", {}, null],
  ]) {
    const user = await database.users.create({ data: {
      first_name: "Sintético", last_name: name, email: name.toLowerCase() + "@authorization.example.invalid", password_hash: hash,
    } });
    if (name === "admin") await database.user_roles.create({ data: { user_id: user.id, role_id: globalRole.id } });
    for (const [seat, roles] of Object.entries(grants)) {
      await database.user_branches.create({ data: {
        user_id: user.id, branch_id: branch[seat], branch_roles: { create: roles.map((role_code) => ({ role_code })) },
      } });
    }
    if (Object.values(grants).flat().includes("CLINICAL_PROFESSIONAL")) {
      await database.professional_profiles.create({ data: {
        user_id: user.id, appointment_duration_minutes: 30, slot_interval_minutes: 30, created_by: people.admin.id, updated_by: people.admin.id,
      } });
      for (const [seat, roles] of Object.entries(grants)) {
        if (!roles.includes("CLINICAL_PROFESSIONAL")) continue;
        await database.professional_weekly_schedules.create({ data: {
          professional_id: user.id, branch_id: branch[seat], day_of_week: at(12).getUTCDay(),
          start_time: new Date("1970-01-01T09:00:00Z"), end_time: new Date("1970-01-01T17:00:00Z"),
        } });
      }
    }
    people[name] = await session(user, branch[active]);
  }
  const oldSalesRole = await database.roles.findUniqueOrThrow({ where: { code: "SALES" } });
  await database.user_roles.create({ data: { user_id: people.orphan.id, role_id: oldSalesRole.id } });
  product = await database.products.create({ data: {
    sku: "AUTH-LOCAL", name: "Estuche sintético", inventory_mode: "TRACKED", category: "ACCESSORY", unit_price_cents: 5000,
    created_by: people.admin.id, updated_by: people.admin.id,
  } });
  for (const [i, seat] of ["A", "B", "C"].entries()) {
    const branch_id = branch[seat];
    const contact = { last_names: seat, phone: "+56912345678", address: "Prueba local" };
    const patient = await database.patients.create({ data: {
      ...contact, rut: fixtureRut(4700 + i), first_names: "Paciente", email: "patient-" + seat.toLowerCase() + "@example.invalid",
      birth_date: new Date("1990-01-01"),
    } });
    const customer = await database.customers.create({ data: {
      ...contact, rut: fixtureRut(4800 + i), first_names: "Cliente", email: "customer-" + seat.toLowerCase() + "@example.invalid",
    } });
    await database.patient_branches.create({ data: { patient_id: patient.id, branch_id } });
    await database.customer_branches.create({ data: { customer_id: customer.id, branch_id } });
    await mutateInventory({ branchId: branch_id, productId: product.id, kind: "COUNT", quantity: 5+i, expectedVersion: null, reason: "Conteo de prueba" },
      { userId: people.admin.id, permissions: ["branches.access_all"] }, "auth-test-count-" + seat);
    const terminal = await database.cash_register_terminals.create({ data: { branch_id, name: "Caja " + seat } });
    const sale = await database.sales.create({ data: {
      branch_id, customer_id: customer.id, subtotal_cents: 5000 * (i+1), total_cents: 5000 * (i+1), status: "PENDING",
      origin: "IN_STORE", fulfillment_method: "PICKUP", created_by: people.admin.id,
    } });
    const professional = seat === "A" ? people.doctor : seat === "B" ? people.mixed : people.doctorC;
    const appointment = await database.appointments.create({ data: {
      branch_id, patient_id: patient.id, professional_id: professional.id, status: "CONFIRMED",
      start_at: at(14), end_at: at(15), created_by: people.admin.id,
    } });
    const clinical = await database.medical_records.create({ data: {
      branch_id, patient_id: patient.id, created_by: professional.id, updated_by: professional.id, allergies: "Antecedente restringido",
    } });
    records[seat] = { patient, customer, terminal, appointment, clinical, sale };
  }
  const ownB = await database.appointments.create({ data: { branch_id: branch.B, patient_id: records.B.patient.id, professional_id: people.dual.id,
    start_at: at(16), end_at: at(17), status: "CONFIRMED" } });
  records.B.dualAppointment = ownB;
  records.B.draft = await database.clinical_encounters.create({ data: {
    branch_id: branch.B, patient_id: records.B.patient.id, professional_id: people.dual.id, appointment_id: ownB.id,
    reason_for_visit: "Atención de B", created_by: people.dual.id, updated_by: people.dual.id,
  } });
  await database.professional_schedule_blocks.create({ data: { branch_id: branch.A, professional_id: people.peer.id,
    start_at: at(12), end_at: at(13), reason: "Motivo privado sintético", created_by: people.peer.id } });
  await database.customer_branches.create({ data: { customer_id: records.B.customer.id, branch_id: branch.A } });
  await database.customer_commercial_notes.createMany({ data: ["A","B"].map(seat => ({
    branch_id: branch[seat], customer_id: records.B.customer.id, content: "Nota " + seat, created_by: people.admin.id,
  })) });
  past = new Date(Date.now() - 7 * 86_400_000);
  historicalAppointment = await database.appointments.create({ data: { branch_id: branch.A, patient_id: records.A.patient.id,
    professional_id: people.peer.id, start_at: past, end_at: new Date(past.getTime()+1800000), status: "COMPLETED" } });
  encounter = await database.clinical_encounters.create({ data: {
    branch_id: branch.A, patient_id: records.A.patient.id, professional_id: people.peer.id, appointment_id: historicalAppointment.id,
    reason_for_visit: "Antecedente privado", diagnosis: "Diagnóstico sintético", examination: "Examen sintético",
    status: "FINALIZED", finalized_at: past, created_by: people.peer.id, updated_by: people.peer.id,
  } });
  prescription = await database.optical_prescriptions.create({ data: { encounter_id: encounter.id, issued_by: people.peer.id, version: 1,
    right_sphere: -1, right_cylinder: 0, left_sphere: -1, left_cylinder: 0,
  } });
  event = await database.clinical_encounter_events.create({ data: { encounter_id: encounter.id, performed_by: people.peer.id, event_type: "VIEWED" } });
});

after(async () => { await database?.$disconnect(); });

test("una cuenta multisede tiene solamente los roles de la sucursal activa", async () => {
  const { mixed, orphan, dual } = people;
  const initial = (await get(mixed, "/api/auth/me")).data;
  assert.deepEqual(initial.permissions, []);
  assert.deepEqual(members(initial.branches), [branch.A, branch.B].sort());
  await get(mixed, "/api/sales", 403);
  await choose(mixed, branch.C, 403);
  await choose(mixed, branch.A);
  const local = (await get(mixed, "/api/auth/me")).data;
  assert.deepEqual(local.roles, ["BRANCH_ADMIN"]);
  assert.ok(local.permissions.includes("sales.read"));
  assert.ok(!local.permissions.includes("medical_records.read_assigned"));
  await get(mixed, url("sales", records.A.sale.id));
  await get(mixed, url("sales", records.B.sale.id), 403);
  await get(mixed, "/api/reports/sales" + query({ branchId: branch.B }), 403);
  await choose(mixed, branch.B);
  const clinical = (await get(mixed, "/api/auth/me")).data;
  assert.deepEqual(clinical.roles, ["CLINICAL_PROFESSIONAL"]);
  await get(mixed, url("patients", records.B.patient.id) + "/medical-record");
  await get(mixed, url("sales", records.B.sale.id), 403);
  await get(mixed, "/api/users", 403);
  assert.deepEqual((await get(orphan, "/api/auth/me")).data.permissions, []);
  await get(orphan, "/api/sales", 403);
  assert.deepEqual((await get(dual, "/api/auth/me")).data.roles.sort(), ["CLINICAL_PROFESSIONAL", "SALES"]);
  await get(dual, url("clinical-encounters", records.B.draft.id), 403);
  await choose(dual, branch.B);
  await get(dual, url("clinical-encounters", records.B.draft.id));
  await get(dual, "/api/inventory" + query({ branchId: branch.B }), 403);
  await choose(dual, branch.A);
});

test("lecturas privadas de Agenda exigen ser titular o administrador de esa sucursal", async () => {
  for (const suffix of ["/schedule", "/schedule/blocks" + query(appointmentsRange),
    "/schedule/overrides" + query({ from: availableDay, to: availableDay })]) {
    await get(people.doctor, url("professionals", people.peer.id) + suffix, 403);
    await get(people.manager, url("professionals", people.peer.id) + suffix);
  }
  const own = (await get(people.doctor, "/api/appointments" + query(appointmentsRange))).data;
  assert.deepEqual(members(own), [records.A.appointment.id]);
  await get(people.doctor, url("appointments", records.B.appointment.id), 404);
  await get(people.manager, url("professionals", people.doctorC.id) + "/schedule" + query({ branchId: branch.C }), 403);
});

test("aislamiento operativo de inventario, caja, cotizaciones, clientes y reportes", async () => {
  const { sales, manager, otherSales } = people;
  const stock = (await get(sales, "/api/inventory" + query({ branchId: branch.A, productId: product.id }))).data;
  assert.deepEqual(stock.items[0].locations.map((location) => location.branchId), [branch.A]);
  await get(sales, "/api/inventory" + query({ branchId: branch.B }), 403);
  await get(manager, "/api/inventory?consolidated=true", 403);
  const cash = (await request("/api/cash-register", { actor: sales, status: 201, method: "POST",
    body: { branchId: branch.A, terminalId: records.A.terminal.id, openingAmountCents: 1000 } })).data;
  await get(sales, url("cash-register", cash.id));
  await get(otherSales, url("cash-register", cash.id), 403);
  await get(manager, url("cash-register", cash.id));
  await get(people.sellerB, url("cash-register", cash.id), 403);
  const draft = { branchId: branch.A, operation: "QUOTATION", customerId: records.A.customer.id, items: [{ productId: product.id, quantity: 1 }] };
  const quotation = (await request("/api/sales", { actor: sales, method: "POST", status: 201, body: draft, idempotency: "authorization-quote-A" })).data;
  assert.equal(quotation.status, "QUOTATION");
  assert.equal((await get(sales, url("sales", quotation.id) + "/quotation/pdf")).media, "application/pdf");
  await get(people.sellerB, url("sales", quotation.id) + "/quotation/pdf", 403);
  await request("/api/sales", { actor: sales, method: "POST", status: 403, body: { ...draft, branchId: branch.B }, idempotency: "authorization-quote-B" });
  assert.equal((await get(manager, "/api/reports/sales")).data.summary.totalCents, 5000);
  await get(manager, "/api/reports/sales" + query({ branchId: branch.C }), 403);
  const order = (await request("/api/sales", { actor: sales, method: "POST", status: 201,
    body: { ...draft, operation: "SALE" }, idempotency: "authorization-sale-A" })).data;
  const payment = { cashSessionId: cash.id, amountCents: order.totalCents, paymentMethod: "CASH", cashReceivedCents: order.totalCents };
  const paymentUrl = url("sales", order.id) + "/payments";
  await request(paymentUrl, { actor: people.sellerB, method: "POST", status: 403, body: payment, idempotency: "authorization-payment-B" });
  const paid = (await request(paymentUrl, { actor: sales, method: "POST", status: 201,
    body: payment, idempotency: "authorization-payment-A" })).data;
  assert.equal(paid.status, "PAID");
  assert.equal(paid.balanceCents, 0);
  const stocks = await database.inventory_stocks.findMany({ where: { product_id: product.id, branch_id: { in: [branch.A, branch.B] } } });
  assert.equal(stocks.find(({ branch_id }) => branch_id === branch.A).on_hand, 4);
  assert.equal(stocks.find(({ branch_id }) => branch_id === branch.B).on_hand, 6);
  await get(sales, url("customers", records.C.customer.id), 404);
  const notes = (await get(sales, url("customers", records.B.customer.id) + "/notes")).data;
  assert.deepEqual(notes.items.map(({ content }) => content), ["Nota A"]);
});

test("una autorización de descuento tiene sucursal y un supervisor con autoridad allí", async () => {
  const sale = { branchId: branch.A, amountCents: 500, reason: "Descuento de prueba", authorizerEmail: people.manager.email, authorizerPassword: password };
  const approved = (await request("/api/sales/discount-authorization", { actor: people.sales, method: "POST", body: sale, status: 201 })).data;
  assert.equal((await database.discount_authorization_grants.findUnique({ where: { id: approved.id } })).branch_id, branch.A);
  await request("/api/sales/discount-authorization", { actor: people.sellerB, method: "POST", body: { ...sale, branchId: branch.B }, status: 403 });
  await request("/api/sales", { actor: people.sellerB, method: "POST", status: 409, idempotency: "authorization-scope-discount",
    body: { branchId: branch.B, operation: "QUOTATION", customerId: records.B.customer.id, items: [{ productId: product.id, quantity: 1 }],
      discount: { amountCents: approved.amountCents, reason: approved.reason, authorizationId: approved.id } } });
});

test("separación clínica/comercial y alcance de administración de roles", async () => {
  await get(people.admin, url("clinical-encounters", encounter.id), 403);
  await get(people.sales, url("clinical-encounters", encounter.id), 403);
  const limited = (await get(people.admin, url("prescriptions", prescription.id))).data;
  assert.ok(limited.rightEye);
  assert.equal(limited.diagnosis, undefined);
  await get(people.sellerB, url("prescriptions", prescription.id), 403);
  await get(people.doctor, url("patients", records.A.patient.id) + "/medical-record");
  await get(people.doctor, url("patients", records.B.patient.id) + "/medical-record", 403);
  await get(people.sales, url("patients", records.A.patient.id) + "/medical-record", 403);
  await request(url("users", people.sales.id), { actor: people.manager, method: "PATCH", body: { roles: ["ADMIN"] }, status: 403 });
  await request(url("users", people.sellerB.id), { actor: people.manager, method: "PATCH", body: { roles: ["SALES"] }, status: 404 });
  await request("/api/inventory/branches", { actor: people.manager, method: "POST", status: 403,
    body: { action: "ASSIGN", userId: people.sales.id, branchId: branch.A, roles: ["BRANCH_ADMIN"] } });
});

test("revocar una asignación clínica conserva el motivo y corta el acceso de la sesión", async () => {
  const path = "/api/clinical-care-assignments";
  const patientId = records.A.patient.id;
  const recordPath = url("patients", patientId) + "/medical-record";
  await get(people.dual, recordPath, 403);
  const assigned = (await request(path, {
    actor: people.manager, method: "POST", status: 201,
    body: { patientId, professionalId: people.dual.id, branchId: branch.A, reason: "Derivación sintética", confirmPatient: true },
  })).data;
  await get(people.dual, recordPath);
  const reason = "Atención derivada a otro profesional";
  const revoke = { action: "REVOKE", id: assigned.id, reason };
  await request(path, { actor: people.sellerB, method: "POST", status: 403, body: revoke });
  await request(path, { actor: people.manager, method: "POST", status: 201, body: revoke });
  await get(people.dual, recordPath, 403);
  const entry = await database.clinical_care_assignments.findUniqueOrThrow({ where: { id: assigned.id } });
  assert.ok(entry.revoked_at);
  assert.equal(entry.revoke_reason, reason);
  assert.equal(entry.revoked_by, people.manager.id);
});

test("revocar rol o sede surte efecto durante la sesión y preserva el historial", async () => {
  const change = (actor, subject, body, status) => request(url("users", subject.id), { actor, method: "PATCH", body, status });
  const pending = await change(people.admin, people.doctor, { branchId: branch.A, roles: ["SALES"] }, 409);
  assert.equal(pending.error.code, "PROFESSIONAL_APPOINTMENTS_PENDING");
  assert.equal((await database.appointments.findUnique({ where: { id: records.A.appointment.id } })).status, "CONFIRMED");
  const removeWithAppointment = await request("/api/inventory/branches", { actor: people.admin, method: "POST", status: 409,
    body: { action: "ASSIGN", userId: people.doctor.id, branchId: branch.A, remove: true } });
  assert.equal(removeWithAppointment.error.code, "PROFESSIONAL_APPOINTMENTS_PENDING");
  await change(people.admin, people.peer, { branchId: branch.A, roles: ["SALES"] }, 200);
  await get(people.peer, "/api/auth/me", 401);
  const replacedSession = await session(people.peer, branch.A);
  await get(replacedSession, "/api/clinical-encounters/patients", 403);
  assert.deepEqual(await database.appointments.findUnique({ where: { id: historicalAppointment.id } }), historicalAppointment);
  assert.deepEqual(await database.clinical_encounters.findUnique({ where: { id: encounter.id } }), encounter);
  assert.deepEqual(await database.clinical_encounter_events.findUnique({ where: { id: event.id } }), event);
  await request("/api/clinical-care-assignments", { actor: people.manager, method: "POST", status: 403,
    body: { patientId: records.A.patient.id, professionalId: people.peer.id, branchId: branch.A, reason: "Asignación de prueba", confirmPatient: true } });
  const list = (await get(null, "/api/store/booking/professionals")).data;
  assert.ok(list.some(({ id }) => id === people.doctor.id));
  const published = (await get(null, url("store/booking/professionals", people.doctor.id) + "/availability" + query({ branchId: branch.A, date: availableDay }))).data;
  assert.ok(published.slots.length > 0);
  const book = (professionalId, status) => request("/api/store/booking", {
    method: "POST", status, body: {
      professionalId, branchId: branch.A, startAt: published.slots[0].startAt, acceptsPrivacy: true,
      patient: { rut: fixtureRut(4910), firstNames: "Paciente", lastNames: "Reserva sintética", birthDate: "1990-01-01",
        email: "booking@example.invalid", phone: "+56912345678", address: "Prueba local" },
    },
  });
  await book(people.peer.id, 404);
  assert.ok(!list.some(({ id }) => id === people.peer.id));
  await get(null, url("store/booking/professionals", people.peer.id) + "/availability" + query({ branchId: branch.A, date: availableDay }), 404);
  await request(url("professionals", people.doctor.id), { actor: people.admin, method: "PATCH", body: { isBookable: false } });
  await get(null, url("store/booking/professionals", people.doctor.id) + "/availability" + query({ branchId: branch.A, date: availableDay }), 404);
  await book(people.doctor.id, 404);
  const cancellationReason = "Cancelación explícita de prueba para retirar el acceso";
  await request(url("appointments", records.A.appointment.id) + "/status", {
    actor: people.manager, method: "PATCH", body: { status: "CANCELLED", cancellationReason },
  });
  await change(people.admin, people.doctor, { branchId: branch.A, roles: ["SALES"] }, 200);
  assert.equal((await database.appointments.findUnique({ where: { id: records.A.appointment.id } })).cancellation_reason, cancellationReason);
  assert.equal(await database.appointment_events.count({ where: {
    appointment_id: records.A.appointment.id, event_type: "CANCELLED", performed_by: people.manager.id,
  } }), 1);
  await request("/api/inventory/branches", { actor: people.admin, method: "POST",
    body: { action: "ASSIGN", userId: people.dual.id, branchId: branch.A, remove: true } });
  const remaining = (await get(people.dual, "/api/auth/me")).data;
  assert.deepEqual(members(remaining.branches), [branch.B]);
  assert.equal(remaining.activeBranchId, branch.B);
  await get(people.dual, "/api/inventory" + query({ branchId: branch.A }), 403);
});

test("Ventas recibe estadísticas de clientes limitadas a la sede activa", async () => {
  const scoped = (await get(people.sales, "/api/reports/customers" + query({ branchId: branch.A }))).data;
  const global = (await get(people.admin, "/api/reports/customers")).data;
  const related = await database.customers.count({ where: { OR: [
    { customer_branches: { some: { branch_id: branch.A } } },
    { sales: { some: { branch_id: branch.A } } },
  ] } });
  assert.equal(scoped.scope, "AUTHORIZED_BRANCHES");
  assert.equal(scoped.registeredCustomers, related);
  assert.equal(scoped.newCustomers, related);
  assert.ok(global.registeredCustomers > scoped.registeredCustomers);
  await get(people.sales, "/api/reports/customers" + query({ branchId: branch.B }), 403);
});

test("la persona que registra la asignación no puede otorgarse la ficha", async () => {
  const operator = await session(people.dual, branch.B);
  const patientId = records.C.patient.id;
  await database.patient_branches.create({ data: { patient_id: patientId, branch_id: branch.B } });
  await database.user_branch_roles.create({ data: { user_id: people.dual.id, branch_id: branch.B, role_code: "SALES" } });
  const path = "/api/clinical-care-assignments";
  try {
    const candidates = (await get(operator, path + query({ branchId: branch.B, options: "true" }))).data;
    assert.ok(!candidates.some(({ id }) => id === operator.id));
    const denied = await request(path, { actor: operator, method: "POST", status: 403,
      body: { branchId: branch.B, patientId, professionalId: operator.id, reason: "Prueba sintética", confirmPatient: true } });
    assert.equal(denied.error.code, "CARE_SELF_ASSIGNMENT_DENIED");
    await get(operator, url("patients", patientId) + "/medical-record", 403);
  } finally {
    await database.user_branch_roles.deleteMany({ where: { user_id: operator.id, branch_id: branch.B, role_code: "SALES" } });
  }
});

test("la edición de antecedentes y la nueva atención conservan la sucursal del borrador", async () => {
  const clinician = await session(people.mixed, branch.B);
  await database.user_branch_roles.create({ data: {
    user_id: clinician.id, branch_id: branch.A, role_code: "CLINICAL_PROFESSIONAL",
  } });
  const patientId = records.C.patient.id;
  for (const branchId of [branch.A, branch.B]) {
    await database.patient_branches.upsert({ where: { patient_id_branch_id: { patient_id: patientId, branch_id: branchId } },
      create: { patient_id: patientId, branch_id: branchId }, update: {} });
    await database.clinical_care_assignments.create({ data: {
      patient_id: patientId, professional_id: clinician.id, assigned_by: people.admin.id, branch_id: branchId, reason: "Prueba sintética",
    } });
  }
  const path = url("patients", patientId) + "/medical-record";
  assert.equal((await get(clinician, path)).data.branchId, branch.B);
  await choose(clinician, branch.A);
  const record = { expectedRevision: 0, allergies: "Dato sintético del borrador en B" };
  await request(path, { actor: clinician, method: "PATCH", body: record, status: 400 });
  const missed = await request(path, { actor: clinician, method: "PATCH", body: { ...record, branchId: branch.B }, status: 409 });
  assert.equal(missed.error.code, "CLINICAL_BRANCH_CHANGED");
  const encounterData = { patientId, branchId: branch.B, reasonForVisit: "Atención sintética con borrador en B" };
  await request("/api/clinical-encounters", { actor: clinician, method: "POST", body: encounterData,
    idempotency: "clinical-stale-branch", status: 409 });
  assert.equal(await database.medical_records.count({ where: { patient_id: patientId, branch_id: branch.A } }), 0);
  await choose(clinician, branch.B);
  await request(path, { actor: clinician, method: "PATCH", body: { ...record, branchId: branch.B } });
  const created = (await request("/api/clinical-encounters", { actor: clinician, method: "POST", body: encounterData,
    idempotency: "clinical-original-branch", status: 201 })).data;
  assert.equal(created.branchId, branch.B);
  assert.equal(await database.medical_records.count({ where: { patient_id: patientId, branch_id: branch.B } }), 1);
});

test("una operación en espera no conserva permisos de caja después de revocarlos", async () => {
  const supervisor = await session(people.manager, branch.A);
  const cash = await database.cash_register_sessions.findFirstOrThrow({ where: { branch_id: branch.A, status: "OPEN" } });
  let unlock;
  let lockAcquired;
  const waitForRelease = new Promise((resolve) => { unlock = resolve; });
  const acquired = new Promise((resolve) => { lockAcquired = resolve; });
  const lock = database.$transaction(async (client) => {
    await client.$queryRaw`SELECT id FROM cash_register_sessions WHERE id=${cash.id}::uuid FOR UPDATE`;
    lockAcquired();
    await waitForRelease;
  }, { timeout: 15_000 });
  await Promise.race([lock, acquired]);
  const movement = request(url("cash-register", cash.id) + "/movements", {
    actor: supervisor, method: "POST", status: 401, idempotency: "test-revocation-while-waiting",
    body: { movementType: "MANUAL_IN", amountCents: 300, reason: "Operación sintética en espera" },
  }).then(() => null, (error) => error);

  try {
    let waiting = false;
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const [state] = await database.$queryRaw`SELECT EXISTS (
        SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
          AND wait_event_type='Lock' AND query LIKE '%FROM cash_register_sessions%FOR UPDATE%'
      ) AS waiting`;
      if (state.waiting) { waiting = true; break; }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.ok(waiting, "El movimiento debe estar esperando el bloqueo de la caja.");
    await request(url("users", supervisor.id), { actor: people.admin, method: "PATCH", status: 200,
      body: { branchId: branch.A, roles: ["SALES"] } });
  } finally {
    unlock();
    await lock;
  }
  assert.ifError(await movement);
  assert.equal(await database.cash_register_movements.count({ where: { request_key: "test-revocation-while-waiting" } }), 0);
});

test("la renovación del POS rechaza cuentas con privilegios superiores y mantiene sus credenciales", async () => {
  const beforeUser = await database.users.findUniqueOrThrow({ where: { id: people.admin.id } });
  const runSales = async (email) => {
    const child = spawn(process.execPath, ["scripts/create-sales-user.mjs"], {
      env: { ...process.env, POS_SALES_EMAIL: email, POS_SALES_PASSWORD: password, POS_SALES_BRANCH_ID: branch.A },
      stdio: "ignore",
    });
    return (await once(child, "exit"))[0];
  };

  assert.equal(await runSales(people.admin.email), 1);
  assert.deepEqual(await database.users.findUniqueOrThrow({ where: { id: people.admin.id } }), beforeUser);
  await get(people.admin, "/api/auth/me");
  assert.equal(await runSales(people.otherSales.email), 0);
  const renewed = await session(people.otherSales, branch.A);
  assert.deepEqual((await get(renewed, "/api/auth/me")).data.roles, ["SALES"]);
});

test("una modificación de Agenda conserva su sucursal y su responsable", async () => {
  const clinician = await session(people.dual, branch.B);
  const endpoint = url("professionals", clinician.id) + "/schedule/blocks";
  const block = { branchId: branch.B, startAt: at(19).toISOString(), endAt: at(20).toISOString(), reason: "Bloqueo sintético de B" };
  await request(endpoint, { actor: clinician, method: "POST", body: { ...block, branchId: branch.A }, status: 403 });
  const stored = (await request(endpoint, { actor: clinician, method: "POST", body: block, status: 201 })).data;
  const actual = await database.professional_schedule_blocks.findUniqueOrThrow({ where: { id: stored.id } });
  assert.equal(actual.branch_id, branch.B);
  assert.equal(actual.created_by, clinician.id);
});

test("el editor de roles de un trabajador compartido conserva su sucursal de origen", async () => {
  const baseUser = await database.users.findUniqueOrThrow({ where: { id: people.manager.id } });
  const manager = await database.users.create({ data: {
    first_name: "Supervisor", last_name: "Sintético", email: "admin-multisede@example.invalid", password_hash: baseUser.password_hash,
  } });
  const target = people.otherSales;
  for (const branch_id of [branch.A, branch.B]) {
    await database.user_branches.create({ data: {
      user_id: manager.id, branch_id, branch_roles: { create: { role_code: "BRANCH_ADMIN" } },
    } });
  }
  await database.user_branches.create({ data: {
    user_id: target.id, branch_id: branch.B, branch_roles: { create: { role_code: "SALES" } },
  } });
  const clerk = await session(manager, branch.A);
  const endpoint = url("users", target.id);
  await get(clerk, endpoint);
  await choose(clerk, branch.B);
  await request(endpoint, { actor: clerk, method: "PATCH", status: 403, body: { branchId: branch.A, roles: ["CLINICAL_PROFESSIONAL"] } });
  await request(endpoint, { actor: clerk, method: "PATCH", status: 400, body: { roles: ["CLINICAL_PROFESSIONAL"] } });
  assert.deepEqual((await get(clerk, endpoint)).data.roles, ["SALES"]);
  await choose(clerk, branch.A);
  await request(endpoint, { actor: clerk, method: "PATCH", body: { branchId: branch.A, roles: ["CLINICAL_PROFESSIONAL"] } });
  await choose(clerk, branch.B);
  assert.deepEqual((await get(clerk, endpoint)).data.roles, ["SALES"]);
});
