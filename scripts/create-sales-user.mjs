import { randomBytes } from "node:crypto";

import { loadProjectEnvironment } from "./load-environment.mjs";

loadProjectEnvironment();

const { PERMISSIONS } = await import("../src/auth/permissions.js");
const { prisma, disconnectPrisma } = await import("../src/db/prisma.js");
const { configureStaffBranch } = await import("../src/repositories/user-repository.js");
const { createUser, updateUser } = await import("../src/services/user-service.js");

const email = (process.env.POS_SALES_EMAIL ?? "ventas.pos@opticastylo.cl")
  .trim()
  .toLowerCase();
const password = process.env.POS_SALES_PASSWORD?.trim()
  || `${randomBytes(18).toString("base64url")}Aa1!`;

try {
  const admin = await prisma.users.findFirst({
    orderBy: { created_at: "asc" },
    select: { id: true },
    where: {
      is_active: true,
      user_roles_user_roles_user_idTousers: { some: { roles: { code: "ADMIN" } } },
    },
  });
  if (!admin) {
    throw new Error("Debe existir un administrador activo antes de crear la cuenta de ventas.");
  }

  const actor = {
    permissions: [
      PERMISSIONS.BRANCHES_ACCESS_ALL,
      PERMISSIONS.USERS_CREATE,
      PERMISSIONS.USERS_UPDATE,
      PERMISSIONS.USERS_DEACTIVATE,
      PERMISSIONS.USERS_ASSIGN_ROLES,
    ],
    userId: admin.id,
  };
  const branchId = process.env.POS_SALES_BRANCH_ID?.trim();
  const branches = await prisma.branches.findMany({ where: { is_active: true, ...(branchId && { id: branchId }) }, select: { id: true } });
  if (branches.length !== 1) throw new Error("Indique POS_SALES_BRANCH_ID con el identificador de una sucursal activa.");
  const selected = branches[0].id;
  const existing = await prisma.users.findFirst({ where: { email }, select: { id: true } });
  const input = { email, firstName: "Ventas", lastName: "POS", password };
  let user;
  if (existing) {
    user = await updateUser(existing.id, { ...input, isActive: true }, actor);
    const membership = user.branchAssignments.find((entry) => entry.branchId === selected);
    await configureStaffBranch(existing.id, selected, [...new Set([...(membership?.roles ?? []), "SALES"])], admin.id);
  } else {
    user = await createUser({ ...input, branchId: selected, roles: ["SALES"] }, actor);
  }

  console.log(JSON.stringify({
    email: user.email,
    password,
    roles: user.roles,
    userId: user.id,
  }, null, 2));
} finally {
  await disconnectPrisma();
}
