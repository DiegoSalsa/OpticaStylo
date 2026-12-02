import { hashPassword } from "../src/auth/password.js";
import { prisma } from "../src/db/prisma.js";
import { evaluation as data, requireEvaluationDatabase } from "./evaluation-support/evaluation-data.js";
import { seedStoreE2e, ids } from "./seed-store-e2e.mjs";
import { mutateInventory } from "../src/repositories/inventory-repository.js";
import { PERMISSIONS } from "../src/auth/permissions.js";

requireEvaluationDatabase(process.env.DATABASE_URL, process.env.STORE_E2E_SCHEMA);
try {
  // Reutiliza el catálogo sintético y su guardia de aislamiento existentes.
  await seedStoreE2e();
  const passwordHash = await hashPassword(data.password);
  for (const [id, email, roleCode] of [
    [data.adminId, data.adminEmail, "ADMIN"],
    [data.restrictedId, data.restrictedEmail, null],
    [data.professionalId, "evaluacion-profesional@example.invalid", "CLINICAL_PROFESSIONAL"],
  ]) {
    await prisma.users.create({ data: {
      id, email, password_hash: passwordHash, first_name: "Evaluación", last_name: roleCode ?? "Sin permisos",
    } });
    if (roleCode === "ADMIN") {
      const role = await prisma.roles.findUniqueOrThrow({ where: { code: roleCode } });
      await prisma.user_roles.create({ data: { user_id: id, role_id: role.id } });
    }
  }
  await prisma.professional_profiles.create({ data: {
    user_id: data.professionalId, appointment_duration_minutes: 60, slot_interval_minutes: 60,
    created_by: data.adminId, updated_by: data.adminId,
  } });
  await prisma.products.update({ where: { id: data.productId }, data: { inventory_mode: "TRACKED" } });
  for (const [index, branch] of data.branches.entries()) {
    await prisma.branches.create({ data: {
      id: branch.id, code: `EVALUACION-${index + 1}`, name: `Sucursal sintética ${index + 1}`,
      information_source: "Datos sintéticos de evaluación",
    } });
    await mutateInventory({
      branchId: branch.id, productId: data.productId, kind: "COUNT", quantity: branch.quantity,
      expectedVersion: null, reason: "Conteo inicial sintético",
    }, { userId: data.adminId, permissions: [PERMISSIONS.BRANCHES_ACCESS_ALL] }, `revision-2-stock-${index + 1}`);
  }
  const branchId = data.branches[0].id;
  await prisma.user_branches.create({ data: {
    user_id: data.professionalId, branch_id: branchId,
    branch_roles: { create: { role_code: "CLINICAL_PROFESSIONAL" } },
  } });
  await prisma.professional_weekly_schedules.createMany({
    data: Array.from({ length: 7 }, (_, dayOfWeek) => ({
      professional_id: data.professionalId, branch_id: branchId, day_of_week: dayOfWeek,
      start_time: new Date("1970-01-01T09:00:00Z"), end_time: new Date("1970-01-01T13:00:00Z"),
    })),
  });
  await prisma.patients.create({ data: {
    id: data.patientId, rut: data.patientRut, first_names: "PacienteEvaluacion", last_names: "Sintético",
    birth_date: new Date("1990-01-15"), email: "paciente-evaluacion@example.invalid",
    phone: "+56912345678", address: "Calle Sintética 123",
  } });
  await prisma.appointments.create({ data: {
    id: data.appointmentId, patient_id: data.patientId, professional_id: data.professionalId, branch_id: branchId,
    start_at: new Date(data.startAt), end_at: new Date(data.endAt), status: "CONFIRMED",
    internal_notes: "Reserva sintética de evaluación", created_by: data.adminId,
  } });
  await prisma.customers.create({ data: {
    id: data.customerId, rut: data.customerRut, first_names: "ClientePedidoEvaluacion", last_names: "Sintético",
    email: "pedido-evaluacion@example.invalid", phone: "+56912345678", address: "Calle Sintética 456",
  } });
  await prisma.patient_branches.create({ data: { patient_id: data.patientId, branch_id: branchId } });
  await prisma.customer_branches.create({ data: { customer_id: data.customerId, branch_id: branchId } });
  await prisma.sales.create({ data: {
    id: data.saleId, customer_id: data.customerId, branch_id: branchId, status: "PAID",
    subtotal_cents: 5000, total_cents: 5000, origin: "IN_STORE", fulfillment_method: "PICKUP",
    created_by: data.adminId,
    sale_items: { create: {
      product_id: ids.accessory, product_sku: "ESTUCHE-TEST", product_name: "Estuche de prueba",
      product_category: "ACCESSORY", requires_prescription: false, position: 1, quantity: 1, unit_price_cents: 5000,
    } },
    // Registro sintético, sin invocar proveedores ni cobrar dinero.
    sale_payments: { create: {
      amount_cents: 5000, payment_method: "BANK_TRANSFER", reference: "SINTETICO-EVALUACION",
      received_by: data.adminId,
    } },
  } });
  console.log("Datos sintéticos de evaluación preparados.");
} finally {
  await prisma.$disconnect();
}
