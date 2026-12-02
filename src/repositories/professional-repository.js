import { lockProfessionalEligibility } from "../auth/clinical-branch.js";
import { retryTransaction } from "../db/retry-transaction.js";
import { clinicalRole } from "../auth/branch-role-access.js";
import { prisma } from "../db/prisma.js";

const userRelation = "users_professional_profiles_user_idTousers";

function mapProfessional(row) {
  if (!row) return null;
  const user = row[userRelation];
  return {
    appointmentDurationMinutes: row.appointment_duration_minutes,
    createdAt: row.created_at,
    email: user.email,
    firstName: user.first_name,
    id: row.user_id,
    isBookable: row.is_bookable,
    lastName: user.last_name,
    slotIntervalMinutes: row.slot_interval_minutes,
    updatedAt: row.updated_at,
  };
}

const includeUser = { [userRelation]: true };

export async function createProfessionalProfile(profileData, actorUserId) {
  // Ejecutar las operaciones relacionadas en una transacción para evitar estados parciales
  return prisma.$transaction(async (client) => {
    const clinicalUser = await client.users.findFirst({
      select: { id: true },
      where: {
        id: profileData.userId,
        is_active: true,
        user_branches: { some: { branches: { is_active: true }, ...clinicalRole } },
      },
    });
    if (!clinicalUser) return null;
    return mapProfessional(await client.professional_profiles.create({
      data: {
        appointment_duration_minutes: profileData.appointmentDurationMinutes,
        created_by: actorUserId,
        is_bookable: profileData.isBookable,
        slot_interval_minutes: profileData.slotIntervalMinutes,
        updated_by: actorUserId,
        user_id: profileData.userId,
      },
      include: includeUser,
    }));
  });
}

function professionalScope(branchIds) {
  return { [userRelation]: {
    is_active: true,
    user_branches: { some: {
      ...(branchIds && { branch_id: { in: branchIds } }),
      branches: { is_active: true }, ...clinicalRole,
    } },
  } };
}

export async function findProfessionalById(professionalId, branchIds) {
  return mapProfessional(await prisma.professional_profiles.findFirst({
    include: includeUser, where: { user_id: professionalId, ...(branchIds !== undefined && professionalScope(branchIds)) },
  }));
}

export async function listProfessionalProfiles(branchIds) {
  const rows = await prisma.professional_profiles.findMany({
    include: includeUser,
    where: professionalScope(branchIds),
    orderBy: [
      { [userRelation]: { last_name: "asc" } },
      { [userRelation]: { first_name: "asc" } },
      { user_id: "asc" },
    ],
  });
  return rows.map(mapProfessional);
}

export async function updateProfessionalProfile(professionalId, profileData, actorUserId) {
  return retryTransaction(prisma, async (client) => {
    await lockProfessionalEligibility(client, professionalId, true);
    const result = await client.professional_profiles.updateMany({
      data: {
        appointment_duration_minutes: profileData.appointmentDurationMinutes,
        is_bookable: profileData.isBookable,
        slot_interval_minutes: profileData.slotIntervalMinutes,
        updated_by: actorUserId,
      },
      where: { user_id: professionalId },
    });
    return result.count ? mapProfessional(await client.professional_profiles.findUnique({
      where: { user_id: professionalId }, include: includeUser,
    })) : null;
  }, { isolationLevel: "Serializable" });
}
