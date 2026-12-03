import { loadProjectEnvironment } from "./load-environment.mjs";
import { auditDatabase, loadReference } from "./lib/schema-audit.mjs";

const vercelProduction = process.argv.includes("--vercel-production");
if (vercelProduction && process.env.VERCEL_ENV !== "production") process.exit(0);

loadProjectEnvironment();
const { prisma } = await import("../src/db/prisma.js");
try {
  const audit=await auditDatabase(prisma,await loadReference());
  console.log(JSON.stringify(audit,null,2));
  if(audit.status==="BLOCKED") process.exitCode=1;
  if (vercelProduction && (audit.status !== "PRISMA_MANAGED" || audit.pending.length)) {
    console.error("Despliegue detenido: la base de producción debe tener las migraciones aplicadas y verificadas.");
    process.exitCode = 1;
  }
} finally {await prisma.$disconnect();}
