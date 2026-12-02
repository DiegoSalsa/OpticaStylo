import { clinicalRole } from "./branch-role-access.js";
import { AppError } from "../utils/app-error.js";
import { prisma } from "../db/prisma.js";
import { branchAccessDenied } from "./branch-access.js";

export async function lockProfessionalEligibility(client, professionalId, exclusive = false) {
  if (exclusive) await client.$queryRaw`SELECT id FROM users WHERE id = ${professionalId}::uuid FOR UPDATE`;
  else await client.$queryRaw`SELECT id FROM users WHERE id = ${professionalId}::uuid FOR SHARE`;
}

export async function hasPendingProfessionalAppointments(client, professionalId, branchId) {
  return Boolean(await client.appointments.findFirst({
    where: {
      professional_id: professionalId,
      ...(branchId && { branch_id: branchId }),
      OR: [{ status: "CHECKED_IN" }, { status: "CONFIRMED", end_at: { gt: new Date() } }],
    },
    select: { id: true },
  }));
}

export async function assertProfessionalExit(client, professionalId, branchId) {
  if (await hasPendingProfessionalAppointments(client, professionalId, branchId)) {
    throw new AppError({
      code: "PROFESSIONAL_APPOINTMENTS_PENDING",
      message: "El profesional tiene citas pendientes. Reasígnelas, finalícelas o cancélelas expresamente antes de retirar el acceso.",
      status: 409,
    });
  }
}

export async function requireProfessionalBranch(professionalId, branchId, client = prisma, { lock = false, bookable = false } = {}) {
  if (lock) await lockProfessionalEligibility(client, professionalId);
  if (!branchId || !await client.user_branches.findFirst({
    where: {
      user_id: professionalId, branch_id: branchId, branches: { is_active: true }, ...clinicalRole,
      users: { is_active: true, professional_profiles_professional_profiles_user_idTousers: bookable ? { is: { is_bookable: true } } : { isNot: null } },
    },
    select: { user_id: true },
  })) throw branchAccessDenied();
}

export async function assertClinicalBranchAccess(actor, branchId, client = prisma) {
  if (!branchId || branchId !== actor.activeBranchId) throw branchAccessDenied();
  await requireProfessionalBranch(actor.userId, branchId, client);
}

export async function clinicalBranchIds(actor, client = prisma) {
  if (!actor.activeBranchId) return [];
  const rows = await client.user_branches.findMany({
    where: {
      user_id: actor.userId, branch_id: actor.activeBranchId, branches: { is_active: true }, ...clinicalRole,
    },
    select: { branch_id: true },
  });
  return rows.map(({ branch_id }) => branch_id);
}
