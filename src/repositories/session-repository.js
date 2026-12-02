import { activeMembershipWhere, assignedBranchIds, branchAccessDenied } from "../auth/branch-access.js";
import { hasGlobalBranchAccess, PERMISSIONS } from "../auth/permissions.js";
import { ROLES } from "../auth/roles.js";
import { prisma } from "../db/prisma.js";

export async function findActiveSessionByTokenHash(tokenHash) {
  // Autenticar es una consulta: no reservar conexiones con una transacción
  // interactiva mientras el tablero solicita varias recetas en paralelo.
  const client = prisma;
  const now = new Date();
  const session = await client.user_sessions.findFirst({
    include: {
      users: {
        include: {
          user_roles_user_roles_user_idTousers: {
            include: { roles: { include: { role_permissions: { include: { permissions: true } } } } },
          },
        },
      },
    },
    where: {
      expires_at: { gt: now }, revoked_at: null, token_hash: tokenHash,
      users: { is_active: true, OR: [{ locked_until: null }, { locked_until: { lte: now } }] },
    },
  });
  if (!session) return null;
  // El detalle del pedido dispara varias consultas con la misma sesión.
  // Evitar que todas bloqueen la misma fila solo para registrar actividad.
  const activityThreshold = new Date(now.getTime() - 60_000);
  if (session.last_used_at < activityThreshold) {
    await client.user_sessions.updateMany({
      data: { last_used_at: now }, where: { id: session.id, revoked_at: null, last_used_at: { lt: activityThreshold } },
    });
  }
  const globalRoles = session.users.user_roles_user_roles_user_idTousers
    .map((item) => item.roles).filter((role) => role.code === ROLES.ADMIN);
  const globalPermissions = globalRoles.flatMap((role) => role.role_permissions.map((entry) => entry.permissions.code));
  const global = hasGlobalBranchAccess({ permissions: globalPermissions });
  const memberships = await client.user_branches.findMany({
    where: activeMembershipWhere(session.user_id),
    include: { branch_roles: { include: { roles: { include: { role_permissions: { include: { permissions: true } } } } } } },
  });
  const storedBranch = session.active_branch_id;
  const selected = memberships.find((row) => row.branch_id === storedBranch)
    ?? (!global && memberships.length === 1 ? memberships[0] : null);
  let activeBranchId = selected?.branch_id ?? null;
  if (global && !activeBranchId && storedBranch && await client.branches.findFirst({
    where: { id: storedBranch, is_active: true }, select: { id: true },
  })) activeBranchId = storedBranch;
  const scopedRoles = selected?.branch_roles.map((entry) => entry.roles) ?? [];
  const roles = [...globalRoles, ...scopedRoles].map((role) => role.code);
  const permissions = [...new Set([
    ...globalPermissions,
    ...scopedRoles.flatMap((role) => role.role_permissions.map((entry) => entry.permissions.code))
      .filter((code) => code !== PERMISSIONS.BRANCHES_ACCESS_ALL),
  ])];
  return {
    activeBranchId, email: session.users.email, expiresAt: session.expires_at, permissions, roles,
    sessionBranchId: storedBranch, sessionId: session.id, userId: session.user_id,
  };
}

export async function selectActiveBranch(actor, branchId) {
  return prisma.$transaction(async (client) => {
    if (branchId) {
      const assigned = await assignedBranchIds(actor, client);
      if (assigned && !assigned.includes(branchId)) throw branchAccessDenied();
      if (!await client.branches.findFirst({ where: { id: branchId, is_active: true }, select: { id: true } })) throw branchAccessDenied();
    }
    const result = await client.user_sessions.updateMany({
      where: { id: actor.sessionId, user_id: actor.userId, revoked_at: null, expires_at: { gt: new Date() } },
      data: { active_branch_id: branchId },
    });
    if (!result.count) throw branchAccessDenied();
    return { activeBranchId: branchId };
  }, { isolationLevel: "Serializable" });
}

export async function createSessionForSuccessfulLogin({ expiresAt, ipAddress, tokenHash, userAgent, userId }) {
  // Ejecutar las operaciones relacionadas en una transacción para evitar estados parciales
  return prisma.$transaction(async (client) => {
    await client.users.update({ data: {
      failed_login_attempts: 0, last_login_at: new Date(), locked_until: null,
    }, where: { id: userId } });
    const session = await client.user_sessions.create({ data: {
      created_ip: ipAddress, expires_at: expiresAt, token_hash: tokenHash,
      user_agent: userAgent, user_id: userId,
    } });
    return { expiresAt: session.expires_at, id: session.id };
  });
}

export async function revokeSession(sessionId, userId) {
  const result = await prisma.user_sessions.updateMany({
    data: { revoked_at: new Date() }, where: { id: sessionId, revoked_at: null, user_id: userId },
  });
  if (result.count) return true;
  return (await prisma.user_sessions.count({ where: { id: sessionId, user_id: userId } })) > 0;
}
