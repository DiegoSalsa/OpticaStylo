import { PrismaClient } from "@prisma/client";
import { fixtureRut } from "./rut-fixture.js";

// Identidades sintéticas públicas: solo existen en el clúster efímero de pruebas.
export const evaluation = Object.freeze({
  adminEmail: "evaluacion-admin@example.invalid",
  restrictedEmail: "evaluacion-sin-permisos@example.invalid",
  password: "Solo-evaluacion-local-2026!",
  adminId: "20000000-0000-4000-8000-000000000001",
  restrictedId: "20000000-0000-4000-8000-000000000002",
  professionalId: "20000000-0000-4000-8000-000000000003",
  patientId: "20000000-0000-4000-8000-000000000004",
  appointmentId: "20000000-0000-4000-8000-000000000005",
  customerId: "20000000-0000-4000-8000-000000000006",
  saleId: "20000000-0000-4000-8000-000000000007",
  productId: "00000000-0000-4000-8000-000000000031",
  branches: [
    { id: "20000000-0000-4000-8000-000000000008", quantity: 7 },
    { id: "20000000-0000-4000-8000-000000000009", quantity: 3 },
  ],
  patientRut: fixtureRut(8100),
  customerRut: fixtureRut(8200),
  startAt: "2030-10-16T14:00:00.000Z",
  endAt: "2030-10-16T15:00:00.000Z",
  appointmentQuery: "from=2030-10-16T00:00:00Z&to=2030-10-17T00:00:00Z",
});

export function requireEvaluationDatabase(databaseUrl, schema) {
  const url = new URL(databaseUrl ?? "invalid:missing");
  if (url.protocol !== "postgresql:" || url.hostname !== "127.0.0.1" || url.port !== process.env.EVALUATION_PG_PORT
    || url.pathname !== "/opticastylo_evaluation" || url.username !== "stylo_test"
    || !/^[a-f0-9]{48}$/.test(url.password) || url.hash || [...url.searchParams].length !== 1
    || !/^stylo_e2e_[0-9a-f]{16}$/.test(schema ?? "")
    || url.searchParams.get("schema") !== schema) {
    throw new Error("Se requiere la base local efímera de run-evaluation.mjs.");
  }
}

export async function connectEvaluationDatabase() {
  const { DATABASE_URL: databaseUrl, STORE_E2E_SCHEMA: schema } = process.env;
  requireEvaluationDatabase(databaseUrl, schema);
  const database = new PrismaClient({ datasourceUrl: databaseUrl });
  try {
    const [identity] = await database.$queryRaw`
      SELECT current_user AS username, current_database() AS name, current_schema() AS schema
    `;
    if (identity.username !== "stylo_test" || identity.name !== "opticastylo_evaluation" || identity.schema !== schema) {
      throw new Error("PostgreSQL no corresponde a la sesión local de evaluación.");
    }
    return database;
  } catch (error) {
    await database.$disconnect();
    throw error;
  }
}
