import { assertOperationSession } from "../auth/operation-session.js";
import { staffPermissionScope } from "../auth/branch-role-access.js";
import { PERMISSIONS } from "../auth/permissions.js";
import { prisma } from "../db/prisma.js";

function mapGrant(row) {
  if (!row) return null;
  return {
    amountCents: Number(row.amount_cents), authorizedBy: row.authorized_by,
    createdAt: row.created_at, expiresAt: row.expires_at, id: row.id, reason: row.reason,
  };
}

export async function createDiscountAuthorizationGrant(grant, actor) {
  return prisma.$transaction(async (client) => {
    await assertOperationSession(actor, client);
    return mapGrant(await client.discount_authorization_grants.create({ data: {
      amount_cents: grant.amountCents, authorized_by: grant.authorizedBy, branch_id: grant.branchId,
      expires_at: grant.expiresAt, reason: grant.reason, requested_by: grant.requestedBy,
    } }));
  });
}

export async function lockDiscountAuthorizationWithClient(client, { amountCents, authorizationId, reason, requestedBy, branchId }) {
  const row = await client.discount_authorization_grants.findFirst({
    select: { authorized_by: true },
    where: {
      amount_cents: amountCents, branch_id: branchId, consumed_at: null, expires_at: { gt: new Date() },
      id: authorizationId, reason, requested_by: requestedBy,
    },
  });
  if (!row || !branchId) return null;
  await client.$queryRaw`SELECT id FROM users WHERE id=${row.authorized_by}::uuid FOR SHARE`;
  const authorizer = await client.users.findFirst({
    where: { id: row.authorized_by, is_active: true, ...staffPermissionScope(PERMISSIONS.SALES_DISCOUNTS_AUTHORIZE, branchId) },
    select: { id: true },
  });
  return authorizer?.id ?? null;
}

export async function consumeDiscountAuthorizationWithClient(client, authorizationId, saleId) {
  await client.discount_authorization_grants.update({
    data: { consumed_at: new Date(), sale_id: saleId }, where: { id: authorizationId },
  });
}
