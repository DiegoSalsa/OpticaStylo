-- Alcance explícito de los roles no globales. Se conserva user_roles para
-- mantener el historial de asignaciones y el rol global ADMIN.
CREATE TABLE user_branch_roles (
    user_id UUID NOT NULL,
    branch_id UUID NOT NULL,
    role_code VARCHAR(50) NOT NULL,
    assigned_by UUID,
    assigned_at TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    CONSTRAINT user_branch_roles_pkey PRIMARY KEY (user_id, branch_id, role_code),
    CONSTRAINT user_branch_roles_local_role CHECK (role_code IN ('BRANCH_ADMIN', 'CLINICAL_PROFESSIONAL', 'SALES')),
    CONSTRAINT user_branch_roles_membership_fkey FOREIGN KEY (user_id, branch_id)
        REFERENCES user_branches(user_id, branch_id) ON DELETE CASCADE ON UPDATE NO ACTION,
    CONSTRAINT user_branch_roles_role_fkey FOREIGN KEY (role_code)
        REFERENCES roles(code) ON DELETE RESTRICT ON UPDATE NO ACTION,
    CONSTRAINT user_branch_roles_assigner_fkey FOREIGN KEY (assigned_by)
        REFERENCES users(id) ON DELETE NO ACTION ON UPDATE NO ACTION
);
CREATE INDEX user_branch_roles_branch_code_idx ON user_branch_roles(branch_id, role_code);

INSERT INTO user_branch_roles (user_id, branch_id, role_code, assigned_by, assigned_at)
SELECT membership.user_id, membership.branch_id, r.code, legacy.assigned_by, legacy.assigned_at
FROM user_branches membership
JOIN user_roles legacy ON legacy.user_id = membership.user_id
JOIN roles r ON r.id = legacy.role_id
WHERE r.code IN ('BRANCH_ADMIN', 'CLINICAL_PROFESSIONAL', 'SALES');

-- Un permiso de descuento nuevo pertenece a una única sede. Se conserva el
-- historial con sede nula. Los permisos antiguos no consumidos expiran.
ALTER TABLE discount_authorization_grants
ADD COLUMN branch_id UUID REFERENCES branches(id) ON DELETE RESTRICT ON UPDATE NO ACTION;
