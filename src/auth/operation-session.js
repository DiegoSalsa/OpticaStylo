import { AppError } from "../utils/app-error.js";

// Ordered with role changes (user, then session). A queued operation must
// either finish before a change or see the current session and stop.
export async function assertOperationSession(actor, client) {
  if (!actor?.sessionId) return;

  const [user] = await client.$queryRaw`
    SELECT id FROM users WHERE id=${actor.userId}::uuid AND is_active
      AND (locked_until IS NULL OR locked_until <= clock_timestamp()) FOR SHARE`;
  const [session] = await client.$queryRaw`
    SELECT active_branch_id FROM user_sessions WHERE id=${actor.sessionId}::uuid
      AND user_id=${actor.userId}::uuid AND revoked_at IS NULL
      AND expires_at > clock_timestamp() FOR SHARE`;
  if (!user || !session) {
    throw new AppError({ code: "AUTHENTICATION_REQUIRED", message: "Su sesión cambió o venció. Inicie sesión nuevamente.", status: 401 });
  }
  if (session.active_branch_id !== actor.sessionBranchId) {
    throw new AppError({ code: "ACTIVE_BRANCH_CHANGED", message: "La sucursal activa cambió. Revise la operación antes de continuar.", status: 409 });
  }
}
