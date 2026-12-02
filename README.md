# Óptica Stylo

Plataforma web full-stack para centralizar los procesos comerciales, clínicos y de comercio electrónico de una óptica. Reúne la atención de pacientes, la operación interna, el punto de venta y la tienda pública en una sola aplicación.

## Alcance funcional

- Tienda pública con catálogo de productos, carrito invitado o autenticado, pedidos y retiro en tienda.
- Reserva pública de horas y gestión interna de agenda profesional.
- Administración de pacientes, clientes, usuarios y profesionales.
- Ficha clínica, atenciones, recetas ópticas y conservación del historial.
- Punto de venta con cotizaciones, descuentos autorizados, abonos y comprobantes.
- Catálogo administrativo de productos e imágenes en Cloudinary; la disponibilidad publicada es referencial.
- Pago mediante Mercado Pago y conciliación segura por webhook.
- Lectura asistida de recetas externas con revisión humana obligatoria.
- Probador virtual 3D con seguimiento facial y alternativa mediante fotografía.

## Tecnologías y herramientas utilizadas

| Área | Tecnología o herramienta | Uso en el proyecto |
| --- | --- | --- |
| Aplicación web | Next.js 16 con App Router | Páginas, interfaces internas, renderizado y API HTTP |
| Lenguaje y ejecución | JavaScript con módulos ES y Node.js | Lógica del cliente, servidor y scripts operativos |
| Interfaz | React, CSS Modules y Motion | Componentes, estilos y transiciones de la experiencia de usuario |
| Base de datos | PostgreSQL y Prisma ORM 6.19 | Persistencia tipada de usuarios, pacientes, agenda, ventas y catálogo |
| Fechas | `date-fns` y `date-fns-tz` | Manejo de agenda y zona horaria `America/Santiago` |
| Recursos multimedia | Cloudinary | Almacenamiento de imágenes públicas y recetas privadas |
| Pagos | Mercado Pago | Checkout, webhooks y conciliación de pagos |
| Inteligencia artificial | API de OpenAI | Lectura asistida de recetas; el resultado siempre requiere revisión humana |
| Correo | Resend y Svix | Envío transaccional y verificación de webhooks |
| Experiencia 3D | Three.js, React Three Fiber, Drei y MediaPipe | Visualización de marcos y seguimiento facial |
| Calidad | ESLint y el módulo de pruebas de Node.js | Análisis estático y pruebas automatizadas |
| Infraestructura | GitHub Actions, Vercel, Neon, PM2 y Nginx | Integración, compilación y despliegues independientes |
| Control de versiones | Git y GitHub | Historial, ramas y automatización del repositorio |

Las integraciones externas se habilitan mediante variables de entorno. El proyecto puede ejecutarse localmente con sus funciones básicas sin activar pagos, correo ni lectura automática de recetas.

## Requisitos

- Node.js 20.9.0 o posterior.
- npm 11.6.2 o una versión compatible.
- Una instancia de PostgreSQL accesible desde el equipo.
- Un navegador moderno con soporte para cámara y WebGL si se utilizará el probador virtual.
- Credenciales de los proveedores externos únicamente para las integraciones que se deseen habilitar.

## Configuración local

1. Instalar las dependencias respetando las versiones de `package-lock.json`:

   ```bash
   npm ci
   ```

   `postinstall` genera Prisma Client automáticamente.

2. Copiar `.env.example` como `.env.local` y completar los valores locales.

3. Iniciar el servidor de desarrollo:

   ```bash
   npm run dev
   ```

4. Verificar PostgreSQL y aplicar las migraciones pendientes:

   ```bash
   npm run db:check
   npm run db:migrate
   ```

## Comandos disponibles

| Comando | Descripción |
| --- | --- |
| `npm run dev` | Inicia el servidor de desarrollo |
| `npm run build` | Genera la compilación optimizada de producción |
| `npm run start` | Inicia una compilación de producción |
| `npm run lint` | Comprueba la calidad estática del código |
| `npm test` | Ejecuta los 16 casos de defensa |
| `npm run test:watch` | Repite las pruebas unitarias durante el desarrollo |
| `npm run db:check` | Comprueba la conexión con PostgreSQL |
| `npm run prisma:generate` | Genera Prisma Client |
| `npm run prisma:validate` | Valida `prisma/schema.prisma` |
| `npm run db:migrate` | Ejecuta `prisma migrate deploy` sin interacción |
| `npm run db:migrate:status` | Muestra el estado de Prisma Migrate |
| `npm run db:baseline` | Registra el baseline solo en una base histórica completa |
| `npm run users:bootstrap-admin` | Crea interactivamente el primer administrador |
| `npm run users:create-sales` | Crea o renueva la cuenta limitada utilizada por el POS |
| `npm run payments:preflight` | Valida la configuración de Mercado Pago antes de habilitar pagos |
| `npm run emails:dispatch` | Procesa manualmente un lote de correos transaccionales pendientes |
| `npm run frames:import-3d` | Analiza e importa un modelo de marco 3D |
| `npm run frames:publish-3d` | Publica un modelo 3D previamente validado |

`users:create-sales` utiliza `POS_SALES_EMAIL` y `POS_SALES_PASSWORD`. Define `POS_SALES_BRANCH_ID` con el UUID de la sucursal si hay más de una activa. Si no se proporciona una contraseña, genera una aleatoria fuerte y la muestra una sola vez.

## Arquitectura

El proyecto utiliza un monolito modular: frontend y backend comparten la aplicación Next.js, pero la lógica se mantiene separada por responsabilidades.

```mermaid
flowchart LR
    UI[Interfaz y páginas] --> API[Route Handlers]
    API --> S[Servicios de negocio]
    S --> R[Repositorios]
    R --> P[Prisma ORM]
    P --> DB[(PostgreSQL)]
    S --> I[Integraciones externas]
```

- Las páginas y componentes se encargan de la interacción con el usuario.
- Los Route Handlers autentican, validan y traducen las solicitudes HTTP.
- Los servicios implementan las reglas y coordinan los casos de uso.
- Los repositorios concentran toda la persistencia mediante Prisma; Route Handlers y servicios no importan Prisma.
- Las integraciones aíslan a Cloudinary, Mercado Pago, OpenAI y Resend del dominio.

## Estrategia de control de versiones

El repositorio utiliza una estrategia cercana a Trunk-Based Development. `main` es la rama estable e integrable; cada cambio se desarrolla en una rama corta creada desde `main`, se valida localmente y luego se integra directamente en `main` mediante merge y push, conservando un historial claro. Una vez integrada y confirmada la estabilidad, la rama temporal se elimina para evitar referencias obsoletas.

`testgeneral` se reserva para casos excepcionales, como migraciones o pruebas de infraestructura que necesitan una rama de integración temporal. No representa una línea de desarrollo permanente ni reemplaza a `main`.

## Estructura principal

```text
.github/workflows/  Despliegue automatizado del entorno académico
config/             Plantillas de configuración y calibración 3D
deploy/             Configuración de PM2 y del proxy Nginx
public/             Recursos de marca, productos y modelo 3D
prisma/             Schema, baseline y migraciones Prisma
scripts/            Usuarios, despliegue, Prisma y publicación 3D
src/
├── app/api/       Route Handlers y contratos HTTP
├── app/           Interfaces públicas e internas
├── auth/          Autenticación, sesiones y autorización
├── components/    Componentes reutilizables del frontend
├── config/        Lectura y validación de variables de entorno
├── constants/     Constantes compartidas
├── db/            Instancia centralizada de Prisma Client
├── integrations/  Adaptadores de servicios externos
├── repositories/  Persistencia exclusiva mediante Prisma ORM
├── services/      Reglas y coordinación de negocio
├── utils/         Utilidades comunes
└── validations/   Validación de entradas
tests/              Pruebas unitarias, de integración y de extremo a extremo
```

La arquitectura de persistencia es `Route Handler → Service → Repository → Prisma ORM → PostgreSQL`. No se admite SQL raw ni acceso directo con `pg`.

## Roles y separación de datos

- `ADMIN`: administración global, usuarios, catálogo, reportes y agendas.
- `SALES`: clientes, POS, pagos, pedidos y lectura comercial de recetas emitidas.
- `CLINICAL_PROFESSIONAL`: agenda propia, pacientes asignados, atenciones y recetas clínicas.

Paciente y cliente se modelan como conceptos distintos. El linkeo cuenta-paciente exige un OTP de seis dígitos, con expiración, intentos limitados, HMAC, rate limiting y protección contra IDOR. La cuenta solo puede consultar la proyección clínica limitada de su propia relación validada.

## Migraciones

Las migraciones se almacenan exclusivamente en `prisma/migrations`. El baseline `20260908000000_baseline` consolida las 32 migraciones históricas y permite instalar las 49 tablas en una base vacía. Las bases existentes se validan y se marcan con `npm run db:baseline` una sola vez, sin resetear ni destruir datos.

Para crear un cambio futuro durante desarrollo:

```bash
npx prisma migrate dev --name descripcion_del_cambio
npm run prisma:generate
```

En CI de calidad y en builds de Vercel no se ejecutan migraciones. La aplicación de cambios en producción o en el servidor universitario se realiza de forma explícita y controlada mediante `npm run db:migrate` (`prisma migrate deploy`). Consulta la estrategia completa en [`docs/prisma-migration.md`](docs/prisma-migration.md).

Después de aplicar las migraciones en una base nueva, ejecutar una sola vez:

```bash
npm run users:bootstrap-admin
```

El comando solicita la contraseña sin mostrarla ni recibirla mediante argumentos del shell.

Para preparar una credencial limitada al punto de venta después de crear el
administrador:

```bash
npm run users:create-sales
```

El comando asigna exclusivamente el rol `SALES`, reactiva la cuenta si ya
existía y revoca sus sesiones anteriores al renovar la contraseña.

## Comprobación inicial de la API

```text
Método: GET
URL: http://localhost:3000/api/health
Headers: no requiere
Body: no requiere
Respuesta esperada: 200 OK con success=true y status="ok"
```

## Calidad y seguridad

Antes de integrar cambios a `main` se deben ejecutar:

```bash
npm run lint
npm test
npm run build
npm audit --omit=dev
```

El workflow `.github/workflows/quality.yml` ejecuta `npm ci`, generación y validación de Prisma, lint, pruebas y build en los pushes a `main` y a las ramas de desarrollo configuradas. El trabajo sigue Trunk-Based Development: los cambios se validan localmente antes del merge directo a `main` y su publicación.

El proyecto incluye controles de acceso por permisos, sesiones revocables, cookies `HttpOnly`, limitación de solicitudes, idempotencia, validación de archivos, verificación de webhooks y Prisma Migrate. Los secretos nunca deben versionarse; `.env.example` y `config/universidad.env.example` contienen únicamente nombres y valores de referencia. `CUSTOMER_PATIENT_OTP_SECRET` debe ser independiente de `CRON_SECRET` y tener al menos 32 caracteres.

Los 16 casos de la revisión de Taller/Docker se organizan en `tests/unit`, `tests/integration` y `tests/e2e`.

## Despliegues

- Producción continúa desplegándose en Vercel y utilizando la base configurada en Neon.
- El entorno académico puede desplegarse en un servidor universitario mediante un runner propio, PM2 y Nginx. Sus archivos operativos se encuentran en `deploy/`; Nginx reemplaza `X-Forwarded-For` y el backend confía en ese único proxy declarado.
- Las variables privadas se conservan fuera del repositorio y cada entorno utiliza su propia base de datos.
- Vercel valida el schema, genera Prisma Client durante la instalación y compila Next.js. Una build de Preview o Production no aplica DDL; las migraciones se ejecutan como paso operativo explícito.
- El workflow `.github/workflows/despliegueuniversidad.yml` valida `main` y `testgeneral` mediante el runner propio. El script comprueba Prisma, lint, la suite de tests, base, build, migraciones, PM2 y `/api/health`; si el health check falla restaura la versión anterior.
- Los correos transaccionales permanecen deshabilitados hasta disponer de proveedor, remitente y dominio verificados; no se utiliza programación cron.

## Alcance actual y límites

- La tienda online ofrece únicamente retiro en tienda. No se crean nuevas ventas con `DELIVERY`; los registros históricos con ese método se conservan y se pueden leer.
- El catálogo de productos y sus precios forman parte del alcance. La disponibilidad que se muestra es referencial y no representa inventario real.
- Inventario real, integración con un proveedor externo, existencias y reglas de despacho quedan fuera del alcance actual.
- Los precios definitivos de cristales, adicionales y sucursales de retiro requieren validación comercial antes de una publicación final.

## Defensa académica

Con Docker local iniciado, instala las dependencias con `npm ci` y Chromium con `npx playwright install chromium`. `npm test` y `npm run test:evaluation` ejecutan 6 pruebas unitarias, 6 de integración HTTP y 4 E2E. Integración y E2E inician su propio PostgreSQL temporal y un servidor local.

Para probar autorización multisucursal y migraciones, ejecuta `npm run test:authorization` con los binarios de PostgreSQL en `PATH` o con `AUTH_TEST_POSTGRES_BIN` apuntando a su directorio. La prueba inicia su propio PostgreSQL en loopback, prueba una instalación nueva y una actualización, e inicia el servidor con datos sintéticos. Requiere el mismo Chromium de la suite de evaluación.

Ejecuta un grupo con `npm run test:evaluation:unit`, `npm run test:evaluation:integration` o `npm run test:evaluation:e2e`. Añade el identificador tras `--` para ejecutar un caso, por ejemplo `npm run test:evaluation:e2e -- E2E-03`. `npm run test:unit` ejecuta solo las unitarias. `npm run test:evaluation:ui` abre los cuatro escenarios E2E en Playwright UI.

Para levantar la demostración local con datos ficticios en PowerShell, espera que ambos servicios estén saludables en `docker compose ps` antes de consultar el endpoint.

```powershell
docker compose up --build -d
docker compose ps
Invoke-RestMethod http://localhost:3000/api/health
```

El instalador para un servidor Linux conserva su flujo de tres comandos. [Despliegue Docker para Taller](docs/despliegue-docker-taller.md)

## Licencia

El código fuente de este proyecto se distribuye bajo la [licencia MIT](LICENSE), Copyright (c) 2026 DiegoSalsa.

La licencia del código no concede derechos sobre nombres comerciales, logotipos, fotografías, modelos 3D ni otros recursos de terceros incluidos únicamente con fines demostrativos. Esos recursos pertenecen a sus respectivos titulares.
