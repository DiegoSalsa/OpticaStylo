"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";

import { hasGlobalBranchAccess } from "@/auth/permissions";
import BrandLogo from "@/components/brand/brand-logo";
import Icon from "@/components/ui/icon";

const NAVIGATION = [
  { href: "/app", icon: "home", label: "Dashboard", permissions: [] },
  { href: "/app/agenda", icon: "calendar", label: "Agenda", permissions: ["schedules.read"] },
  { href: "/app/ficha-clinica", icon: "file", label: "Gestión clínica", compactLabel: "Ficha clínica", permissions: ["medical_records.read_assigned"] },
  { href: "/app/pacientes", icon: "users", label: "Pacientes", permissions: ["patients.read_basic"] },
  { href: "/app/ventas", icon: "receipt", label: "Ventas y cotizaciones", compactLabel: "Ventas", permissions: ["sales.read"] },
  { href: "/app/pedidos", icon: "package", label: "Gestión de pedidos", compactLabel: "Pedidos", permissions: ["sales.read"] },
  { href: "/app/clientes", icon: "account", label: "Clientes", permissions: ["customers.read"] },
  { href: "/app/productos", icon: "eye", label: "Catálogo de productos", compactLabel: "Productos", permissions: ["products.read"] },
  { href: "/app/inventario", icon: "package", label: "Inventario por sucursal", compactLabel: "Inventario", permissions: ["inventory.read"] },
  { href: "/app/usuarios", icon: "users", label: "Gestión de usuarios", compactLabel: "Usuarios", permissions: ["users.read"] },
  { href: "/app/reportes", icon: "chart", label: "Reportes y analítica", compactLabel: "Reportes", permissions: ["sales.reports_read"] },
];

const ActorContext = createContext(null);

async function readResponse(response) {
  const body = response.status === 204 ? null : await response.json().catch(() => null);
  if (!response.ok) throw new Error(body?.error?.message ?? "No fue posible completar la solicitud.");
  return body?.data;
}

export default function InternalShell({ children }) {
  const pathname = usePathname();
  const router = useRouter();
  const [actor, setActor] = useState(null);
  const [status, setStatus] = useState("loading");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [branchSaving, setBranchSaving] = useState(false);
  const [branchError, setBranchError] = useState("");
  const navigationRef = useRef(null);

  useEffect(() => {
    let active = true;
    fetch("/api/auth/me", { cache: "no-store" })
      .then((response) => {
        if (!active) return;
        if (response.status === 401) {
          router.replace(`/ingresar?next=${encodeURIComponent(pathname)}`);
          return;
        }
        return readResponse(response);
      })
      .then((data) => { if (active && data) { setActor(data); setStatus("ready"); } })
      .catch(() => { if (active) setStatus("error"); });
    return () => { active = false; };
  }, [pathname, router]);

  const navigation = useMemo(() => NAVIGATION.filter((item) =>
    item.permissions.every((permission) => actor?.permissions.includes(permission))), [actor]);

  async function changeBranch(event) {
    const branchId = event.target.value || null;
    setBranchSaving(true);
    setBranchError("");
    try {
      await readResponse(await fetch("/api/auth/me", {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ branchId }),
      }));
      window.location.reload();
    } catch (error) {
      setBranchError(error.message);
      setBranchSaving(false);
    }
  }
  useEffect(() => {
    const nav = navigationRef.current;
    const current = nav?.querySelector('[aria-current="page"]');
    if (!current) return;
    const bounds = nav.getBoundingClientRect();
    const link = current.getBoundingClientRect();
    if (link.right > bounds.right) nav.scrollLeft += link.right - bounds.right;
    else if (link.left < bounds.left) nav.scrollLeft += link.left - bounds.left;
    if (link.bottom > bounds.bottom) nav.scrollTop += link.bottom - bounds.bottom;
    else if (link.top < bounds.top) nav.scrollTop += link.top - bounds.top;
  }, [navigation, pathname]);

  async function logout() {
    try {
      await readResponse(await fetch("/api/auth/logout", { method: "POST" }));
    } catch {
      // La cookie solo se invalida cuando el servidor confirma el cierre.
    }
    router.replace("/ingresar");
    router.refresh();
  }

  if (status === "loading") {
    return <main className="internal-loading"><span className="spinner" /> Verificando sesión segura…</main>;
  }

  if (status === "error") {
    return <main className="internal-loading"><div>
      <p role="alert">No pudimos verificar tu sesión.</p>
      <button className="button button--primary" onClick={() => window.location.reload()} type="button">Reintentar</button>
    </div></main>;
  }

  return (
    <div className={sidebarCollapsed ? "internal-shell internal-shell--collapsed" : "internal-shell"}>
      <aside className="internal-sidebar">
        <div className="internal-sidebar__header">
          <Link className="internal-brand" href="/app"><BrandLogo compact={sidebarCollapsed} /></Link>
          <button aria-controls="navegacion-interna" aria-expanded={!sidebarCollapsed} aria-label={sidebarCollapsed ? "Expandir barra lateral" : "Contraer barra lateral"} className="internal-sidebar-toggle" onClick={() => setSidebarCollapsed((collapsed) => !collapsed)} type="button">
            <Icon className={sidebarCollapsed ? "" : "internal-sidebar-toggle__icon--collapse"} name="chevron" size={16} />
            <span className="internal-sidebar-toggle__text">{sidebarCollapsed ? "Expandir" : "Contraer"}</span>
          </button>
        </div>
        {actor?.permissions.includes("sales.create") && <Link aria-label="Nueva venta" className="internal-quick-sale" href="/app/ventas"><Icon name="plus" size={17} /> <span>Nueva venta</span></Link>}
        <p className="internal-nav-label">Operación</p>
        <p className="internal-nav-hint" id="internal-nav-hint">Módulos · desliza para ver más</p>
        <nav aria-describedby="internal-nav-hint" aria-label="Navegación interna" id="navegacion-interna" ref={navigationRef}>
          {navigation.map((item) => {
            const active = item.href === "/app" ? pathname === item.href : pathname.startsWith(item.href);
            return <Link aria-current={active ? "page" : undefined} aria-label={item.label} className={active ? "active" : ""} href={item.href} key={item.href} title={item.label}>
              <Icon name={item.icon} size={19} />
              <span className="internal-nav-link__label">{item.label}</span>
              <span className="internal-nav-link__compact-label">{item.compactLabel ?? item.label}</span>
            </Link>;
          })}
        </nav>
        <div className="internal-user">
          <span>{actor?.email?.slice(0, 1).toUpperCase()}</span>
          <div><strong>{actor?.email}</strong><small>{actor?.roles.join(" · ")}</small></div>
          <button aria-label="Cerrar sesión" onClick={logout} type="button"><Icon name="logout" size={18} /></button>
        </div>
      </aside>
      <div className="internal-content"><header className="internal-topbar"><Link aria-label="Ir al dashboard" className="internal-topbar__brand" href="/app"><BrandLogo compact /></Link><nav aria-label="Accesos rápidos"><Link href="/" target="_blank">Ver tienda</Link><span>{new Intl.DateTimeFormat("es-CL", { dateStyle: "medium", timeZone: "America/Santiago" }).format(new Date())}</span><button className="internal-topbar__logout" onClick={logout} type="button">Cerrar sesión</button></nav></header><main className="internal-main"><ActorContext.Provider value={actor}>
        {actor?.branches?.length > 0 && <label className="field"><span>Sucursal activa</span>
          <select value={actor.activeBranchId ?? ""} onChange={changeBranch} disabled={branchSaving}>
            <option value="">{hasGlobalBranchAccess(actor) ? "Vista general" : "Selecciona una sucursal"}</option>
            {actor.branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
          </select>
        </label>}
        {branchError && <p className="inline-error" role="alert">{branchError}</p>}
        {children}
      </ActorContext.Provider></main></div>
    </div>
  );
}

export { readResponse };
export function useInternalActor() { return useContext(ActorContext); }
