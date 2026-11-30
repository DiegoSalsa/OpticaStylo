import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { auditDatabase, baselineName, hash } from "../../scripts/lib/schema-audit.mjs";

const baselineUrl = new URL(
  "../../prisma/migrations/20260908000000_baseline/migration.sql",
  import.meta.url,
);

test("consolida las 32 migraciones históricas en un baseline", async () => {
  const baseline = await readFile(baselineUrl, "utf8");
  for (let version = 1; version <= 32; version += 1) {
    assert.match(baseline, new RegExp(`Fuente histórica: ${String(version).padStart(3, "0")}_`));
  }
});

test("el baseline crea las 49 tablas del esquema", async () => {
  const baseline = await readFile(baselineUrl, "utf8");
  assert.equal((baseline.match(/^CREATE TABLE/gm) ?? []).length, 49);
});

test("conserva las restricciones y funciones históricas", async () => {
  const baseline = await readFile(baselineUrl, "utf8");
  assert.match(baseline, /CREATE FUNCTION set_updated_at_timestamp/);
  assert.match(baseline, /products_prescription_only_for_lenses/);
});

test("usa Prisma Migrate para estado y despliegue", async () => {
  const manifest = JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8"));
  assert.match(manifest.scripts["db:migrate"], /db-migrate\.mjs/);
  assert.match(manifest.scripts["db:migrate:status"], /db-migration-status\.mjs/);
});

test("reconoce el historial alternativo solo con los registros y el esquema verificados", async () => {
  const archiveName = "20261022000000_product_image_provenance";
  const anchorName = "20260924000000_customer_patient_link_otp";
  const pendingName = "20261130000000_quotation_email";
  const archivedObject = "index:product_images:import_key_index";
  const legacyObject = "table:schema_migrations";
  const historical = [{ version: 1, name: "initial", checksum: "legacy" }];
  const reference = {
    legacy: [{ version: 1, name: "initial", checksums: ["legacy"] }],
    legacyShape: { [legacyObject]: hash("historical ledger") },
    stages: [
      { name: baselineName, checksums: ["canonical"], changes: { "table:products": hash("products") } },
      { name: anchorName, checksums: ["anchor"], changes: {} },
      { name: pendingName, checksums: ["pending"], changes: {} },
    ],
    neonHistory: {
      name: "neon-history",
      baselineChecksum: "alternate",
      insertAfter: anchorName,
      archivedStages: [{ name: archiveName, checksum: "archived", changes: { [archivedObject]: hash("import index") } }],
    },
  };
  const completed = [
    { migration_name: baselineName, checksum: "alternate", finished_at: true },
    { migration_name: anchorName, checksum: "anchor", finished_at: true },
    { migration_name: archiveName, checksum: "archived", finished_at: true },
  ];
  let archivedDefinition = "import index";
  const client = {
    async $queryRaw(strings, ...values) {
      const query = strings.join("?");
      if (query.includes("current_schema()")) return [{ schema: "public" }];
      if (query.includes("pg_get_constraintdef")) {
        const rows = [
          { key: "table:products", definition: "products" },
          { key: archivedObject, definition: archivedDefinition },
        ];
        if (values[1]) rows.push({ key: legacyObject, definition: "historical ledger" });
        return rows;
      }
      if (query.includes("to_regclass")) return [{ legacy: true, modern: true }];
      if (query.includes("FROM schema_migrations")) return historical;
      if (query.includes("FROM _prisma_migrations")) return completed;
      assert.fail("Consulta de auditoría inesperada");
    },
  };

  const verified = await auditDatabase(client, reference);
  assert.equal(verified.status, "PRISMA_MANAGED");
  assert.equal(verified.historyVariant, "neon-history");
  assert.deepEqual(verified.pending, [pendingName]);

  archivedDefinition = "different index";
  assert.ok((await auditDatabase(client, reference)).errors.includes("STRUCTURAL_DRIFT"));
  archivedDefinition = "import index";
  completed[2].checksum = "unknown";
  assert.ok((await auditDatabase(client, reference)).errors.includes("PRISMA_HISTORY_MISMATCH"));
  completed[2].checksum = "archived";
  historical[0].checksum = "unknown";
  const invalidLedger = await auditDatabase(client, reference);
  assert.ok(invalidLedger.errors.includes("LEGACY_HISTORY_MISMATCH"));
  assert.equal(invalidLedger.historyVariant, undefined);
});
