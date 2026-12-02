import { assertBranchAccess, authorizedBranchIds, branchAccessDenied } from "../auth/branch-access.js";
import { BRANCH_ROLES, staffPermissionScope, USER_ROLES_RELATION as roleRelation } from "../auth/branch-role-access.js";
import { assertProfessionalExit, lockProfessionalEligibility } from "../auth/clinical-branch.js";
import { assertOperationSession } from "../auth/operation-session.js";
import { ROLES } from "../auth/roles.js";
import { prisma } from "../db/prisma.js";
import { retryTransaction } from "../db/retry-transaction.js";
import { AppError } from "../utils/app-error.js";

const globalAdmin = { some: { roles: { code: ROLES.ADMIN } } };
const includeRoles = {
  [roleRelation]: { include: { roles: true }, where: { roles: { code: ROLES.ADMIN } } },
  user_branches: {
    include: { branch_roles: { select: { role_code: true } }, branches: { select: { name: true, is_active: true } } },
  },
};

function mapUser(row, branchIds = null) {
  if (!row) return null;
  const globalRoles = row[roleRelation].map((entry) => entry.roles.code);
  const branchAssignments = row.user_branches.filter((entry) => !branchIds || branchIds.includes(entry.branch_id))
    .map((entry) => ({
      branchId: entry.branch_id, name: entry.branches.name, isActive: entry.branches.is_active,
      roles: entry.branch_roles.map((grant) => grant.role_code).sort(),
    })).sort((left, right) => left.name.localeCompare(right.name));
  return {
    createdAt: row.created_at, email: row.email, firstName: row.first_name, globalRoles,
    id: row.id, isActive: row.is_active, lastLoginAt: row.last_login_at, lastName: row.last_name,
    branchAssignments, roles: [...new Set([...globalRoles, ...branchAssignments.flatMap((entry) => entry.roles)])].sort(),
  };
}

function staffScope(branchIds) {
  if (!branchIds) return {};
  return {
    user_branches: { some: {
      branch_id: { in: branchIds }, branches: { is_active: true },
      branch_roles: { some: {}, none: { role_code: ROLES.BRANCH_ADMIN } },
    } },
    [roleRelation]: { none: { roles: { code: ROLES.ADMIN } } },
  };
}

async function findStaff(client, id, branchIds) {
  return client.users.findFirst({ include: includeRoles, where: { id, ...staffScope(branchIds) } });
}

async function insertUserWithRoles(client, userData, assignedBy) {
  const localRoles = userData.roles.filter((role) => BRANCH_ROLES.includes(role));
  const admin = userData.roles.includes(ROLES.ADMIN)
    ? await client.roles.findUniqueOrThrow({ where: { code: ROLES.ADMIN } }) : null;
  const created = await client.users.create({
    data: {
      email: userData.email, first_name: userData.firstName,
      last_name: userData.lastName, password_hash: userData.passwordHash,
      ...(userData.branchId && { user_branches: { create: {
        branch_id: userData.branchId,
        branch_roles: { create: localRoles.map((role_code) => ({ role_code, assigned_by: assignedBy })) },
      } } }),
      ...(admin && { [roleRelation]: { create: { assigned_by: assignedBy, role_id: admin.id } } }),
    },
    include: includeRoles,
  });
  return mapUser(created);
}

export async function createUserWithRoles(userData, assignedBy, actor) {
  return retryTransaction(prisma, async (client) => {
    await assertOperationSession(actor, client);
    if (actor && userData.branchId) await assertBranchAccess(actor, userData.branchId, client);
    return insertUserWithRoles(client, userData, assignedBy);
  }, { isolationLevel: "Serializable" });
}

export async function listUsers({ page, pageSize, search }, actor) {
  const allowed = actor ? await authorizedBranchIds(actor) : null;
  const where = { ...staffScope(allowed), ...(search && { OR: [
    { email: { contains: search, mode: "insensitive" } },
    { first_name: { contains: search, mode: "insensitive" } },
    { last_name: { contains: search, mode: "insensitive" } },
  ] }) };
  const [items, total] = await prisma.$transaction([
    prisma.users.findMany({
      include: includeRoles, where,
      orderBy: [{ is_active: "desc" }, { last_name: "asc" }, { first_name: "asc" }],
      skip: (page - 1) * pageSize, take: pageSize,
    }),
    prisma.users.count({ where }),
  ]);
  return { items: items.map((row) => mapUser(row, allowed)), page, pageSize, total, totalPages: Math.ceil(total / pageSize) };
}

export async function findUserById(userId, actor) {
  const allowed = actor ? await authorizedBranchIds(actor) : null;
  return mapUser(await findStaff(prisma, userId, allowed), allowed);
}

async function replaceBranchRoles(client, userId, branchId, roles, assignedBy) {
  const scope = { user_id: userId, branch_id: branchId };
  const previous = await client.user_branch_roles.findMany({ where: scope, select: { role_code: true } });
  const existing = previous.map(({ role_code }) => role_code);
  const added = roles.filter((code) => !existing.includes(code));
  const removed = existing.filter((code) => !roles.includes(code));
  if (removed.includes(ROLES.CLINICAL_PROFESSIONAL)) {
    const otherClinical = await client.user_branch_roles.findFirst({
      where: { user_id: userId, branch_id: { not: branchId }, role_code: ROLES.CLINICAL_PROFESSIONAL,
        membership: { branches: { is_active: true } } }, select: { branch_id: true },
    });
    await assertProfessionalExit(client, userId, otherClinical ? branchId : null);
  }
  if (removed.length) await client.user_branch_roles.deleteMany({ where: { ...scope, role_code: { in: removed } } });
  if (added.length) await client.user_branch_roles.createMany({
    data: added.map((role_code) => ({ ...scope, role_code, assigned_by: assignedBy })),
  });
  return Boolean(added.length || removed.length);
}

export async function configureStaffBranch(userId, branchId, roles, assignedBy, actor) {
  return retryTransaction(prisma, async (client) => {
    await assertOperationSession(actor, client);
    await lockProfessionalEligibility(client, userId, true);
    const user = await client.users.findUnique({ where: { id: userId }, select: { is_active: true } });
    if (!user || !user.is_active && roles.length) {
      throw new AppError({ code: "USER_NOT_FOUND", message: "No se encontró el empleado activo.", status: 404 });
    }
    const scope = { user_id: userId, branch_id: branchId };
    if (roles.length) {
      await client.user_branches.upsert({ where: { user_id_branch_id: scope }, create: scope, update: {} });
    }
    const rolesChanged = await replaceBranchRoles(client, userId, branchId, roles, assignedBy);
    if (roles.length && rolesChanged) await client.user_sessions.updateMany({
      where: { user_id: userId, revoked_at: null }, data: { revoked_at: new Date() },
    });
    if (!roles.length) await client.user_branches.deleteMany({ where: scope });
    // La sesión vuelve a consultar los permisos en cada solicitud. Limpiar el
    // contexto retirado permite mantener abiertas sesiones de otras sedes.
    if (!roles.length) await client.user_sessions.updateMany({
      where: { user_id: userId, active_branch_id: branchId }, data: { active_branch_id: null },
    });
    return { assigned: roles.length > 0 };
  }, { isolationLevel: "Serializable" });
}

export async function updateUserWithRoles(userId, userData, actorUserId, actor) {
  return retryTransaction(prisma, async (client) => {
    await assertOperationSession(actor, client);
    const allowed = actor ? await authorizedBranchIds(actor, client) : null;
    await lockProfessionalEligibility(client, userId, true);
    const row = await findStaff(client, userId, allowed);
    if (!row) return { reason: "USER_NOT_FOUND", user: null };
    const current = mapUser(row);
    if (userData.renewDedicatedSalesAccount && current.roles.some((role) => role !== ROLES.SALES)) {
      throw new AppError({ code: "POS_ACCOUNT_NOT_DEDICATED", message: "La renovación de POS exige una cuenta dedicada de ventas.", status: 409 });
    }
    const profileChanged = Boolean(userData.passwordHash) || ["email", "firstName", "lastName", "isActive"].some((field) => userData[field] !== current[field]);
    if (profileChanged && allowed && current.branchAssignments.some(({ branchId }) => !allowed.includes(branchId))) throw branchAccessDenied();
    if (userData.branchId) await assertBranchAccess(actor, userData.branchId, client);
    const updatesGlobalRole = userData.changeRoles && !userData.branchId;
    const removesActiveAdmin = current.isActive && current.globalRoles.includes(ROLES.ADMIN)
      && (!userData.isActive || updatesGlobalRole && !userData.roles.includes(ROLES.ADMIN));
    if (removesActiveAdmin && await client.users.count({ where: { is_active: true, [roleRelation]: globalAdmin } }) <= 1) {
      return { reason: "LAST_ACTIVE_ADMIN", user: null };
    }
    if (current.isActive && !userData.isActive && current.roles.includes(ROLES.CLINICAL_PROFESSIONAL)) {
      await assertProfessionalExit(client, userId);
    }
    let rolesChanged = false;
    if (userData.changeRoles && userData.branchId) {
      if (!current.branchAssignments.some(({ branchId }) => branchId === userData.branchId)) {
        if (!userData.renewDedicatedSalesAccount) throw branchAccessDenied();
        await client.user_branches.create({ data: { user_id: userId, branch_id: userData.branchId } });
      }
      rolesChanged = await replaceBranchRoles(client, userId, userData.branchId, userData.roles, actorUserId);
    }
    if (updatesGlobalRole) {
      const shouldBeAdmin = userData.roles.includes(ROLES.ADMIN);
      rolesChanged = shouldBeAdmin !== current.globalRoles.includes(ROLES.ADMIN);
      if (rolesChanged) {
        const admin = await client.roles.findUniqueOrThrow({ where: { code: ROLES.ADMIN }, select: { id: true } });
        const assignment = { user_id: userId, role_id: admin.id };
        if (shouldBeAdmin) await client.user_roles.create({ data: { ...assignment, assigned_by: actorUserId } });
        else await client.user_roles.deleteMany({ where: assignment });
      }
    }
    if (profileChanged) await client.users.update({
      where: { id: userId },
      data: {
        email: userData.email, first_name: userData.firstName, is_active: userData.isActive, last_name: userData.lastName,
        ...(userData.passwordHash && { password_changed_at: new Date(), password_hash: userData.passwordHash }),
      },
    });
    if (rolesChanged || userData.passwordHash || userData.isActive !== current.isActive) {
      await client.user_sessions.updateMany({
        data: { revoked_at: new Date() }, where: { revoked_at: null, user_id: userId },
      });
    }
    return { reason: null, user: mapUser(await findStaff(client, userId, null), allowed) };
  }, { isolationLevel: "Serializable" });
}

export async function createInitialAdmin(userData) {
  return retryTransaction(prisma, async (client) => {
    if (await client.users.count()) return null;
    return insertUserWithRoles(client, userData, null);
  }, { isolationLevel: "Serializable" });
}

export async function findUserForAuthentication(email) {
  const user = await prisma.users.findFirst({ include: includeRoles, where: { email } });
  if (!user) return null;
  return {
    email: user.email, failedLoginAttempts: user.failed_login_attempts,
    firstName: user.first_name, id: user.id, isActive: user.is_active,
    lastName: user.last_name, lockedUntil: user.locked_until,
    passwordHash: user.password_hash, roles: mapUser(user).globalRoles,
  };
}

export async function findUserForPermissionAuthorization(email, permissionCode, branchId) {
  const user = await prisma.users.findFirst({
    where: { email, ...staffPermissionScope(permissionCode, branchId) },
  });
  return user ? {
    email: user.email, firstName: user.first_name, id: user.id,
    isActive: user.is_active, lastName: user.last_name,
    lockedUntil: user.locked_until, passwordHash: user.password_hash,
  } : null;
}

export async function recordFailedLogin(userId, maximumAttempts, lockMinutes) {
  // Ejecutar las operaciones relacionadas en una transacción para evitar estados parciales
  await prisma.$transaction(async (client) => {
    const user = await client.users.findUnique({ where: { id: userId } });
    if (!user) return;
    const now = new Date();
    const attempts = Math.min(
      user.locked_until && user.locked_until <= now ? 1 : user.failed_login_attempts + 1,
      maximumAttempts,
    );
    await client.users.update({
      data: {
        failed_login_attempts: attempts,
        locked_until: attempts >= maximumAttempts
          ? new Date(now.getTime() + lockMinutes * 60_000)
          : null,
      },
      where: { id: userId },
    });
  // Usar aislamiento serializable para reducir conflictos entre operaciones concurrentes
  }, { isolationLevel: "Serializable" });
}
