import { assertOperationSession } from "../auth/operation-session.js";
import { clinicalRole } from "../auth/branch-role-access.js";
import { retryTransaction } from "../db/retry-transaction.js";
import { operationBranch, patientIdentityScope } from "../auth/branch-identity.js";
import { clinicalBranchIds, requireProfessionalBranch } from "../auth/clinical-branch.js";
import { assertBranchAccess } from "../auth/branch-access.js";
import { prisma } from "../db/prisma.js";
import { requirePermissions } from "../auth/require-permission.js";
import { requireClinicalProfessional } from "../auth/clinical-professional.js";
import { validatePatientId } from "../validations/patient-validation.js";
import { validateEncounterId } from "../validations/clinical-validation.js";
import { clinicalInvalid, clinicalText } from "../validations/clinical-form-validation.js";
export const careScope = (professionalId, branches) => ({
  OR: [{
    appointments: {
      some: {
        professional_id: professionalId,
        ...(branches && { branch_id: { in: branches } }),
        status: {
          in: ["CONFIRMED", "CHECKED_IN", "COMPLETED"]
        }
      }
    }
  }, {
    clinical_care_assignments: {
      some: {
        professional_id: professionalId,
        ...(branches && { branch_id: { in: branches } }),
        revoked_at: null
      }
    }
  }]
});
const userSelect = {
  id: true,
  first_name: true,
  last_name: true
};
export async function clinicalPatients(query, actor) {
  await requireClinicalProfessional(actor);
  const patientId = query.get("patientId"),
    search = (query.get("search") ?? "").trim(),
    page = Number(query.get("page") ?? 1),
    pageSize = Number(query.get("pageSize") ?? 20);
  if (search.length > 100 || !Number.isSafeInteger(page) || page < 1 || page > 100000) clinicalInvalid("La búsqueda o la página no es válida.");
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100) clinicalInvalid("El tamaño de página debe estar entre 1 y 100.");
  const branches = await clinicalBranchIds(actor);
  const requestedBranch = query.get("branchId");
  if (requestedBranch && !branches.includes(requestedBranch)) {
    clinicalInvalid("La sucursal activa cambió. Vuelva a abrir la ficha en la sucursal correspondiente.", "CLINICAL_BRANCH_CHANGED", 409);
  }
  const scope = careScope(actor.userId, branches);
  if (patientId) {
    const row = await prisma.patients.findFirst({
      where: {
        id: validatePatientId(patientId),
        ...scope
      },
      include: {
        appointments: {
          where: {
            professional_id: actor.userId, branch_id: { in: branches },
            status: {
              in: ["CONFIRMED", "CHECKED_IN", "COMPLETED"]
            }
          },
          select: {
            id: true, branch_id: true,
            start_at: true,
            status: true,
            clinical_encounters: {
              select: {
                id: true
              }
            }
          },
          orderBy: {
            start_at: "desc"
          },
          take: 100
        }
      }
    });
    if (!row) clinicalInvalid("No se encontró un paciente autorizado.", "CLINICAL_PATIENT_NOT_FOUND", 404);
    return {
      patient: {
        id: row.id,
        firstNames: row.first_names,
        lastNames: row.last_names,
        rut: row.rut,
        birthDate: row.birth_date.toISOString().slice(0, 10),
        phone: row.phone,
        email: row.email
      },
      appointments: row.appointments.map(a => ({
        id: a.id, branchId: a.branch_id,
        startAt: a.start_at,
        status: a.status,
        encounterId: a.clinical_encounters?.id ?? null
      }))
    };
  }
  const terms = search ? {
    OR: [{
      first_names: {
        contains: search,
        mode: "insensitive"
      }
    }, {
      last_names: {
        contains: search,
        mode: "insensitive"
      }
    }, {
      rut: {
        contains: search.replaceAll(".", ""),
        mode: "insensitive"
      }
    }]
  } : {};
  const where = {
    AND: [scope, terms]
  };
  const [rows, total] = await prisma.$transaction([prisma.patients.findMany({
    where,
    select: {
      id: true,
      first_names: true,
      last_names: true,
      rut: true
    },
    orderBy: [{
      last_names: "asc"
    }, {
      id: "asc"
    }],
    take: pageSize,
    skip: (page - 1) * pageSize
  }), prisma.patients.count({
    where
  })]);
  return {
    items: rows.map(p => ({
      id: p.id,
      firstNames: p.first_names,
      lastNames: p.last_names,
      rut: p.rut
    })),
    page,
    total,
    pageSize,
    totalPages: Math.ceil(total / pageSize)
  };
}
export async function getCareAssignments(query, actor) {
  requirePermissions(actor, ["medical_records.assign_care"]);
  const branchId = await operationBranch(actor, query.get("branchId"));
  if (query.get("options") === "true") {
    const rows = await prisma.professional_profiles.findMany({
      where: {
        user_id: { not: actor.userId },
        users_professional_profiles_user_idTousers: {
          is_active: true, user_branches: { some: { branch_id: branchId, ...clinicalRole } },
        }
      },
      include: {
        users_professional_profiles_user_idTousers: {
          select: userSelect
        }
      }
    });
    return rows.map(p => ({
      id: p.user_id,
      name: `${p.users_professional_profiles_user_idTousers.first_name} ${p.users_professional_profiles_user_idTousers.last_name}`
    }));
  }
  const patientId = validatePatientId(query.get("patientId"));
  const rows = await prisma.clinical_care_assignments.findMany({
    where: {
      patient_id: patientId, branch_id: branchId,
    },
    include: {
      professional_profiles: {
        include: {
          users_professional_profiles_user_idTousers: {
            select: userSelect
          }
        }
      }
    },
    orderBy: {
      created_at: "desc"
    }
  });
  return rows.map(r => ({
    id: r.id,
    professionalId: r.professional_id,
    professional: `${r.professional_profiles.users_professional_profiles_user_idTousers.first_name} ${r.professional_profiles.users_professional_profiles_user_idTousers.last_name}`,
    reason: r.reason,
    createdAt: r.created_at,
    revokedAt: r.revoked_at,
    revokeReason: r.revoke_reason
  }));
}
export async function assignCare(input, actor) {
  requirePermissions(actor, ["medical_records.assign_care"]);
  const reason = clinicalText(input?.reason, "El motivo de asignación", 500);
  if (!reason) clinicalInvalid("Indique el motivo de la asignación o revocación.");
  if (input.action === "REVOKE") {
    const id = validateEncounterId(input.id);
    return retryTransaction(prisma, async (client) => {
      const row = await client.clinical_care_assignments.findUnique({
        where: { id }, select: { branch_id: true, revoked_at: true },
      });
      if (!row?.branch_id) clinicalInvalid("No se encontró la asignación.", "CARE_ASSIGNMENT_NOT_FOUND", 404);
      await assertOperationSession(actor, client);
      await assertBranchAccess(actor, row.branch_id, client);
      if (row.revoked_at) return { revoked: true };
      await client.clinical_care_assignments.updateMany({
        where: { id, revoked_at: null },
        data: { revoked_at: new Date(), revoked_by: actor.userId, revoke_reason: reason },
      });
      return { revoked: true };
    });
  }
  if (!input.branchId) clinicalInvalid("Indique la sucursal de la atención.", "BRANCH_REQUIRED", 400);
  if (input.confirmPatient !== true) clinicalInvalid("Confirme que verificó la identidad del paciente y la atención solicitada.");
  const patientId = validatePatientId(input.patientId),
    professionalId = validateEncounterId(input.professionalId);
  const branchId = await operationBranch(actor, input.branchId);
  if (professionalId === actor.userId) {
    clinicalInvalid("Otro responsable autorizado debe registrar su asignación clínica.", "CARE_SELF_ASSIGNMENT_DENIED", 403);
  }
  try {
    return await retryTransaction(prisma, async (client) => {
      await assertOperationSession(actor, client);
      await assertBranchAccess(actor, branchId, client);
      await requireProfessionalBranch(professionalId, branchId, client, { lock: true });
      const patient = await client.patients.findFirst({
        where: { id: patientId, ...patientIdentityScope([branchId]) }, select: { id: true },
      });
      if (!patient) clinicalInvalid("Seleccione un paciente habilitado en esta sucursal.");
      return client.clinical_care_assignments.create({
        data: { patient_id: patientId, branch_id: branchId, professional_id: professionalId, assigned_by: actor.userId, reason },
        select: { id: true },
      });
    }, { isolationLevel: "Serializable" });
  } catch (error) {
    if (error.code === "P2002") clinicalInvalid("El paciente ya está asignado a ese profesional.", "CARE_ASSIGNMENT_EXISTS", 409);
    throw error;
  }
}
