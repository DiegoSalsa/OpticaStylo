\set ON_ERROR_STOP on
\pset pager off
-- Diagnóstico de solo lectura para 2b81302 y 49d4f17. Solo agregados.
-- Usar psql -X con una conexión de lectura y el esquema de la aplicación
-- primero en search_path. En producción conservar la salida en un lugar privado.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '2min';
SET LOCAL lock_timeout = '3s';

SELECT current_schema() AS esquema,
       current_setting('transaction_read_only') AS solo_lectura,
       current_setting('server_version_num') AS version_servidor;

SELECT finished_at IS NOT NULL AND rolled_back_at IS NULL AS aplicada,
       rolled_back_at IS NOT NULL AS marcada_rollback,
       count(*) AS cantidad
FROM _prisma_migrations
GROUP BY 1, 2 ORDER BY 1, 2;
SELECT migration_name, finished_at IS NOT NULL AND rolled_back_at IS NULL AS aplicada
FROM _prisma_migrations
WHERE migration_name IN ('20261202000000_admin_commercial_prescriptions', '20261202001000_branch_roles')
   OR (finished_at IS NULL AND rolled_back_at IS NULL)
ORDER BY started_at;

SELECT EXISTS (
  SELECT 1 FROM role_permissions rp JOIN roles r ON r.id=rp.role_id
  JOIN permissions p ON p.id=rp.permission_id
  WHERE r.code='ADMIN' AND p.code='prescriptions.read_for_sale'
) AS admin_tiene_permiso_optico_comercial;
SELECT count(*) FILTER (WHERE is_active) AS sucursales_activas,
       count(*) FILTER (WHERE NOT is_active) AS sucursales_inactivas
FROM branches;

WITH members AS (
  SELECT ub.user_id, count(*) AS total,
         count(*) FILTER (WHERE b.is_active) AS active
  FROM user_branches ub JOIN branches b ON b.id=ub.branch_id GROUP BY ub.user_id
), legacy AS (
  SELECT ur.user_id, bool_or(r.code='ADMIN') AS global_admin,
         count(*) FILTER (WHERE r.code IN ('BRANCH_ADMIN','CLINICAL_PROFESSIONAL','SALES')) AS local
  FROM user_roles ur JOIN roles r ON r.id=ur.role_id GROUP BY ur.user_id
)
SELECT count(*) AS usuarios,
       count(*) FILTER (WHERE u.is_active) AS usuarios_activos,
       count(*) FILTER (WHERE u.is_active AND l.global_admin) AS admin_global_activos,
       count(*) FILTER (WHERE u.is_active AND l.local > 0 AND m.total IS NULL AND NOT l.global_admin)
         AS usuarios_activos_con_rol_local_legacy_sin_sede,
       count(*) FILTER (WHERE u.is_active AND l.local > 0 AND m.active=0 AND NOT l.global_admin)
         AS usuarios_activos_con_rol_local_legacy_solo_sedes_inactivas,
       count(*) FILTER (WHERE u.is_active AND m.active>1 AND l.local>0)
         AS usuarios_multisede_con_roles_legacy_para_revisar,
       coalesce(sum(coalesce(m.total,0)*l.local),0) AS asignaciones_totales_proyectadas,
       coalesce(sum(coalesce(m.active,0)*l.local) FILTER (WHERE u.is_active),0) AS asignaciones_utilizables_proyectadas
FROM users u LEFT JOIN members m ON m.user_id=u.id LEFT JOIN legacy l ON l.user_id=u.id;

SELECT b.code AS sede, b.is_active AS activa, r.code AS rol, count(*) AS asignaciones_proyectadas
FROM user_branches ub JOIN branches b ON b.id=ub.branch_id
JOIN user_roles ur ON ur.user_id=ub.user_id JOIN roles r ON r.id=ur.role_id
WHERE r.code IN ('BRANCH_ADMIN','CLINICAL_PROFESSIONAL','SALES')
GROUP BY 1,2,3 ORDER BY 1,3;

SELECT count(*) AS sesiones_vigentes_con_sede_inactiva,
       count(*) FILTER (WHERE EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id=ur.role_id
                                   WHERE ur.user_id=s.user_id AND r.code='ADMIN')) AS de_administracion_global
FROM user_sessions s JOIN branches b ON b.id=s.active_branch_id
WHERE NOT b.is_active AND s.revoked_at IS NULL AND s.expires_at>now();

WITH references_by_branch AS (
  SELECT 'appointments' AS table_name,branch_id FROM appointments UNION ALL
  SELECT 'clinical_encounters',branch_id FROM clinical_encounters UNION ALL
  SELECT 'clinical_care_assignments',branch_id FROM clinical_care_assignments UNION ALL
  SELECT 'medical_records',branch_id FROM medical_records UNION ALL
  SELECT 'professional_weekly_schedules',branch_id FROM professional_weekly_schedules UNION ALL
  SELECT 'professional_schedule_overrides',branch_id FROM professional_schedule_overrides UNION ALL
  SELECT 'professional_schedule_blocks',branch_id FROM professional_schedule_blocks UNION ALL
  SELECT 'sales',branch_id FROM sales UNION ALL
  SELECT 'external_prescriptions',branch_id FROM external_prescriptions UNION ALL
  SELECT 'customer_commercial_notes',branch_id FROM customer_commercial_notes UNION ALL
  SELECT 'cash_register_sessions',branch_id FROM cash_register_sessions UNION ALL
  SELECT 'inventory_reservations',branch_id FROM inventory_reservations
)
SELECT table_name AS tabla, count(*) AS total,
       count(*) FILTER (WHERE x.branch_id IS NULL) AS sin_sede,
       count(*) FILTER (WHERE b.is_active=false) AS sede_inactiva
FROM references_by_branch x LEFT JOIN branches b ON b.id=x.branch_id
GROUP BY table_name ORDER BY table_name;

SELECT count(*) AS asignaciones_clinicas_propia_firma_vigentes
FROM clinical_care_assignments
WHERE assigned_by=professional_id AND revoked_at IS NULL;

SELECT count(*) AS citas_vigentes,
       count(*) FILTER (WHERE a.branch_id IS NULL) AS sin_sede,
       count(*) FILTER (WHERE b.is_active=false) AS sede_inactiva,
       count(*) FILTER (WHERE NOT u.is_active) AS profesional_inactivo,
       count(*) FILTER (WHERE a.branch_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM user_branches ub WHERE ub.user_id=a.professional_id AND ub.branch_id=a.branch_id
       )) AS profesional_sin_asignacion_en_sede
FROM appointments a JOIN users u ON u.id=a.professional_id LEFT JOIN branches b ON b.id=a.branch_id
WHERE a.status='CHECKED_IN' OR (a.status='CONFIRMED' AND a.end_at>now());

SELECT to_regclass('user_branch_roles') IS NOT NULL AS tiene_roles_locales,
       EXISTS (
         SELECT 1 FROM pg_attribute
         WHERE attrelid=to_regclass('discount_authorization_grants')
           AND attname='branch_id' AND attnum>0 AND NOT attisdropped
       ) AS descuento_con_columna_sede
\gset

\if :tiene_roles_locales
SELECT b.code AS sede, b.is_active AS activa, x.role_code AS rol,
       count(*) AS asignaciones_actuales, count(*) FILTER (WHERE u.is_active AND b.is_active) AS utilizables
FROM user_branch_roles x JOIN branches b ON b.id=x.branch_id JOIN users u ON u.id=x.user_id
GROUP BY 1,2,3 ORDER BY 1,3;
SELECT count(*) AS citas_vigentes_sin_rol_clinico_en_sede
FROM appointments a
WHERE (a.status='CHECKED_IN' OR (a.status='CONFIRMED' AND a.end_at>now()))
  AND a.branch_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM user_branch_roles x WHERE x.user_id=a.professional_id
    AND x.branch_id=a.branch_id AND x.role_code='CLINICAL_PROFESSIONAL'
);
SELECT count(*) AS cuentas_activas_sin_rol_operativo
FROM users u WHERE u.is_active AND NOT EXISTS (
  SELECT 1 FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=u.id AND r.code='ADMIN'
) AND NOT EXISTS (
  SELECT 1 FROM user_branch_roles x JOIN branches b ON b.id=x.branch_id WHERE x.user_id=u.id AND b.is_active
);
\endif

\if :descuento_con_columna_sede
SELECT count(*) FILTER (WHERE consumed_at IS NOT NULL) AS descuentos_consumidos,
       count(*) FILTER (WHERE consumed_at IS NULL AND expires_at>now()) AS descuentos_vigentes_sin_consumir,
       count(*) FILTER (WHERE consumed_at IS NULL AND expires_at>now() AND branch_id IS NULL)
         AS descuentos_vigentes_sin_sede_requieren_reemision
FROM discount_authorization_grants;
\else
SELECT count(*) FILTER (WHERE consumed_at IS NOT NULL) AS descuentos_consumidos,
       count(*) FILTER (WHERE consumed_at IS NULL AND expires_at>now())
         AS descuentos_vigentes_sin_sede_requieren_reemision
FROM discount_authorization_grants;
\endif

ROLLBACK;
