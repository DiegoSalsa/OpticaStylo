-- Conciliar el permiso comercial declarado para ADMIN.
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r CROSS JOIN permissions p
WHERE r.code = 'ADMIN' AND p.code = 'prescriptions.read_for_sale'
ON CONFLICT DO NOTHING;
