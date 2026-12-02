import { prisma } from "../db/prisma.js";
import { AppError } from "../utils/app-error.js";
import { hasGlobalBranchAccess } from "./permissions.js";

export function branchAccessDenied() {
  return new AppError({ code: "BRANCH_ACCESS_DENIED", message: "No tiene autorización para operar en esta sucursal.", status: 403 });
}

export function activeMembershipWhere(userId) {
  return { user_id: userId, users: { is_active: true }, branches: { is_active: true }, branch_roles: { some: {} } };
}

// Las asignaciones se usan para el selector. Las operaciones usan únicamente
// el alcance efectivo que corresponde a la sucursal activa de la sesión.
export async function assignedBranchIds(actor, client = prisma) {
  if (hasGlobalBranchAccess(actor)) return null;
  if (!actor?.userId) return [];
  const rows = await client.user_branches.findMany({
    where: activeMembershipWhere(actor.userId), select: { branch_id: true },
  });
  return rows.map((row) => row.branch_id);
}

export async function authorizedBranchIds(actor, client = prisma) {
  if (hasGlobalBranchAccess(actor)) return null;
  if (!actor?.userId || !actor.activeBranchId) return [];
  const membership = await client.user_branches.findFirst({
    where: { ...activeMembershipWhere(actor.userId), branch_id: actor.activeBranchId }, select: { branch_id: true },
  });
  return membership ? [membership.branch_id] : [];
}

export async function assertBranchAccess(actor, branchId, client = prisma) {
  if (!branchId) throw branchAccessDenied();
  const allowed = await authorizedBranchIds(actor, client);
  if (allowed && !allowed.includes(branchId)) throw branchAccessDenied();
}

export async function branchFilter(actor, branchId, client = prisma) {
  if (branchId) {
    await assertBranchAccess(actor, branchId, client);
    return { branch_id: branchId };
  }
  const allowed = await authorizedBranchIds(actor, client);
  return allowed ? { branch_id: { in: allowed } } : {};
}

export function requireGlobalBranchAccess(actor) {
  if (!hasGlobalBranchAccess(actor)) throw branchAccessDenied();
}
