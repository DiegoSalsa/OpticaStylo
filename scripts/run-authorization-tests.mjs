import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, readdir, unlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import { auditDatabase, loadReference } from "./lib/schema-audit.mjs";
import { hashPassword } from "../src/auth/password.js";
import { fixtureRut } from "./evaluation-support/rut-fixture.js";

const root = fileURLToPath(new URL("../", import.meta.url));
process.chdir(root);
const bin = process.env.AUTH_TEST_POSTGRES_BIN;
const system = /^(path|systemroot|windir|comspec|pathext|temp|tmp|tmpdir|userprofile|home|homedrive|homepath|appdata|localappdata|programfiles.*|programdata|lang|lc_all|playwright_browsers_path|display|xdg_runtime_dir)$/i;
const os = Object.fromEntries(Object.entries(process.env).filter(([key]) => system.test(key)));
const randomHex = (bytes = 8) => randomBytes(bytes).toString("hex");
const node = process.execPath;
const newMigrations = ["20261202000000_admin_commercial_prescriptions", "20261202001000_branch_roles"];
const pgExe = (command) => bin ? path.join(bin, command + (process.platform === "win32" ? ".exe" : "")) : command;

function run(command, args, env = os) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, windowsHide: true, stdio: "inherit" });
    child.once("error", reject);
    child.once("close", (code) => code === 0 ? resolve() : reject(new Error(path.basename(command) + " " + args[0] + " terminó con código " + code)));
  });
}

async function port() {
  const listener = createServer();
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const selected = listener.address().port;
  await new Promise((resolve) => listener.close(resolve));
  return selected;
}

async function existingInstallation(environment, directory) {
  const prismaDir = path.join(directory, "original-prisma");
  await mkdir(path.join(prismaDir, "migrations"), { recursive: true });
  await cp("prisma/schema.prisma", path.join(prismaDir, "schema.prisma"));
  for (const entry of await readdir("prisma/migrations")) {
    if (!newMigrations.includes(entry)) {
      await cp(path.join("prisma/migrations", entry), path.join(prismaDir, "migrations", entry), { recursive: true });
    }
  }
  await run(node, ["node_modules/prisma/build/index.js", "migrate", "deploy", "--schema", path.join(prismaDir, "schema.prisma")], environment);
  const db = new PrismaClient({ datasourceUrl: environment.DATABASE_URL });
  try {
    const local = await db.branches.create({ data: { code: "UPGRADE-SYNTHETIC", name: "Sede de actualización", information_source: "Prueba automatizada" } });
    const worker = await db.users.create({ data: { email: "upgrade@example.invalid", password_hash: await hashPassword("Synthetic-Upgrade-Only-2026!"), first_name: "Upgrade", last_name: "Synthetic" } });
    const role = await db.roles.findUniqueOrThrow({ where: { code: "CLINICAL_PROFESSIONAL" } });
    const oldRole = await db.user_roles.create({ data: { user_id: worker.id, role_id: role.id } });
    await db.user_branches.create({ data: { user_id: worker.id, branch_id: local.id } });
    await db.professional_profiles.create({ data: {
      user_id: worker.id, appointment_duration_minutes: 30, slot_interval_minutes: 30, created_by: worker.id, updated_by: worker.id,
    } });
    const patient = await db.patients.create({ data: {
      rut: fixtureRut(4600), first_names: "Paciente", last_names: "Upgrade", birth_date: new Date("1990-01-01"),
      phone: "+56912345678", email: "upgrade-patient@example.invalid", address: "Local",
    } });
    const appointment = await db.appointments.create({ data: {
      patient_id: patient.id, professional_id: worker.id, branch_id: local.id, status: "COMPLETED",
      start_at: new Date("2024-01-02T13:00:00Z"), end_at: new Date("2024-01-02T13:30:00Z"),
    } });
    const encounter = await db.clinical_encounters.create({ data: {
      appointment_id: appointment.id, patient_id: patient.id, professional_id: worker.id, branch_id: local.id,
      created_by: worker.id, updated_by: worker.id, reason_for_visit: "Historial de prueba para actualización",
    } });
    const audit = await db.clinical_encounter_events.create({ data: { encounter_id: encounter.id, event_type: "VIEWED", performed_by: worker.id } });
    await run(node, ["node_modules/prisma/build/index.js", "migrate", "deploy"], environment);
    assert.deepEqual(await db.user_roles.findUnique({ where: { user_id_role_id: { user_id: worker.id, role_id: role.id } } }), oldRole);
    const migrated = await db.user_branch_roles.findUniqueOrThrow({ where: { user_id_branch_id_role_code: {
      user_id: worker.id, branch_id: local.id, role_code: "CLINICAL_PROFESSIONAL",
    } } });
    assert.equal(migrated.assigned_at.getTime(), oldRole.assigned_at.getTime());
    assert.deepEqual(await db.appointments.findUnique({ where: { id: appointment.id } }), appointment);
    assert.deepEqual(await db.clinical_encounters.findUnique({ where: { id: encounter.id } }), encounter);
    assert.deepEqual(await db.clinical_encounter_events.findUnique({ where: { id: audit.id } }), audit);
    const checked = await auditDatabase(db, await loadReference());
    assert.equal(checked.status, "PRISMA_MANAGED", JSON.stringify(checked.errors));
    assert.deepEqual(checked.pending, []);
    console.log("Actualización conservó asignaciones, cita, atención y auditoría con las 19 migraciones registradas.");
  } finally { await db.$disconnect(); }
}

await mkdir("tmp", { recursive: true });
const directory = await mkdtemp(path.join(root, "tmp", "authorization-"));
const data = path.join(directory, "pgdata");
const passFile = path.join(directory, "pg-password.txt");
const password = randomHex(24);
const pgPort = await port();
const appPort = await port();
const origin = "http://127.0.0.1:" + appPort;
const environment = (schema) => ({
  ...os, NODE_ENV: "production", __NEXT_PROCESSED_ENV: "true",
  DATABASE_URL: "postgresql://stylo_test:" + password + "@127.0.0.1:" + pgPort + "/opticastylo_evaluation?schema=" + schema,
  STORE_E2E_SCHEMA: schema, EVALUATION_PG_PORT: String(pgPort), EVALUATION_HTTP_URL: origin,
  OPTICASTYLO_BUILD_DIR: path.relative(root, path.join(directory, "build")).replaceAll("\\", "/"),
  DEPLOYMENT_ENVIRONMENT: "university", UNIVERSITY_INSECURE_HTTP_ALLOWED: "true", STORE_INCLUDE_TEST_DATA: "true",
  NEXT_TELEMETRY_DISABLED: "1", APP_TIME_ZONE: "America/Santiago", EMAIL_MODE: "disabled", CHILEXPRESS_MODE: "disabled",
  OPENAI_PRESCRIPTION_READER_ENABLED: "false",
});
const fresh = environment("stylo_e2e_" + randomHex());
let started = false;
let server;
let closed;
try {
  await writeFile(passFile, password + "\n", { mode: 0o600 });
  try {
    await run(pgExe("initdb"), ["-D", data, "-U", "stylo_test", "-A", "scram-sha-256", "--pwfile", passFile, "--encoding=UTF8", "--no-locale"]);
  } finally { await unlink(passFile); }
  await run(pgExe("pg_ctl"), ["-D", data, "-l", path.join(directory, "postgres.log"), "-o", "-h 127.0.0.1 -p " + pgPort, "-w", "start"]);
  started = true;
  await run(pgExe("createdb"), ["-h", "127.0.0.1", "-p", String(pgPort), "-U", "stylo_test", "opticastylo_evaluation"], { ...os, PGPASSWORD: password });
  await existingInstallation(environment("stylo_e2e_" + randomHex()), directory);
  await run(node, ["node_modules/prisma/build/index.js", "migrate", "deploy"], fresh);
  const db = new PrismaClient({ datasourceUrl: fresh.DATABASE_URL });
  try {
    const checked = await auditDatabase(db, await loadReference());
    assert.equal(checked.status, "PRISMA_MANAGED", JSON.stringify(checked.errors));
    assert.deepEqual(checked.pending, []);
    assert.equal(await db.user_branch_roles.count(), 0);
  } finally { await db.$disconnect(); }
  await run(node, ["scripts/seed-evaluation.mjs"], fresh);
  await run(node, ["node_modules/next/dist/bin/next", "build"], fresh);
  server = spawn(node, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(appPort)], { env: fresh, windowsHide: true, stdio: "inherit" });
  closed = once(server, "exit");
  for (let attempt = 0; ; attempt += 1) {
    if (await fetch(origin + "/api/health", { signal: AbortSignal.timeout(2000) }).then((r) => r.ok).catch(() => false)) break;
    if (attempt >= 60 || server.exitCode !== null) throw new Error("El servidor local de pruebas no está disponible.");
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  await run(node, ["scripts/run-evaluation.mjs", "unit"]);
  await run(node, ["--test", "tests/integration/evaluation.test.js"], fresh);
  await run(node, ["node_modules/playwright/cli.js", "test", "--config", "playwright.evaluation.config.mjs"], fresh);
  await run(node, ["--test", "tests/integration/branch-authorization.test.js"], fresh);
} finally {
  if (server?.exitCode === null && server.signalCode === null) server.kill();
  if (closed) await closed;
  if (started) await run(pgExe("pg_ctl"), ["-D", data, "-w", "stop"]);
}
