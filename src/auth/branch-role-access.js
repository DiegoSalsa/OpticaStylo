import { ROLES } from "./roles.js";

export const BRANCH_ROLES = Object.freeze([ROLES.BRANCH_ADMIN, ROLES.CLINICAL_PROFESSIONAL, ROLES.SALES]);
export const USER_ROLES_RELATION = "user_roles_user_roles_user_idTousers";
export const clinicalRole = { branch_roles: { some: { role_code: ROLES.CLINICAL_PROFESSIONAL } } };

const grants = (permission) => ({ role_permissions: { some: { permissions: { code: permission } } } });

export function staffPermissionScope(permission, branchId) {
  const global = { [USER_ROLES_RELATION]: { some: { roles: { code: ROLES.ADMIN, ...grants(permission) } } } };
  if (!branchId) return global;
  return { OR: [global, { user_branches: { some: {
    branch_id: branchId, branches: { is_active: true },
    branch_roles: { some: { roles: grants(permission) } },
  } } }] };
}
