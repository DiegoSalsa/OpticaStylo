"use client";

import { useState } from "react";
import Pagination from "@/components/internal/pagination";
import usePaginatedResource from "@/components/internal/use-paginated-resource";
import { useInternalActor } from "@/components/internal/internal-shell";
import InventoryStockTable from "./inventory-stock-table";
import InventoryMovement from "./inventory-movement";
import InventoryTransferForm from "./inventory-transfer-form";
import InventoryCounting from "./inventory-counting";
import { InventoryHistory, InventoryTransfers } from "./inventory-lists";
import { useInventoryMutation, useInventoryRead, useInventorySearch } from "./inventory-requests";
import { countQuantity, movementNames } from "./inventory-movement-model";
import "../management.css";
import "./inventory.css";

const stockStatuses = [
  ["", "Todos los estados"], ["UNCOUNTED", "Sin conteo"], ["OUT_OF_STOCK", "Agotados"],
  ["IN_STOCK", "Con stock disponible"], ["LOW_STOCK", "Stock bajo"],
];
const noDraft = {};

function StockBrowser({ branchId, branches, revision, hidden, onManage }) {
  const [query, setQuery] = useState("");
  const [thresholdInput, setThresholdInput] = useState("5");
  const consolidated = branchId === "ALL";
  const list = usePaginatedResource("/api/inventory", {
    enabled: Boolean(branchId && !hidden), reloadKey: revision,
    initialFilters: consolidated ? { consolidated: true } : { branchId },
  });
  const thresholdValue = countQuantity(thresholdInput);
  const threshold = thresholdValue || 5;
  const searching = useInventorySearch(query, list.filters.search, list.setFilters);

  return <div hidden={hidden}>
    <section aria-label="Filtros de existencias" className="app-card inventory-toolbar">
      <form onSubmit={(event) => { event.preventDefault(); list.setFilters({ search: query.trim() }); }}>
        <label className="field"><span>Buscar producto</span>
          <input type="search" value={query} maxLength={100} onChange={(event) => setQuery(event.target.value)} />
        </label>
        <button className="app-button" type="submit">Buscar</button>
      </form>
      {!consolidated && <><label className="field"><span>Estado de existencias</span>
        <select value={list.filters.status ?? ""} onChange={(event) => list.setFilters({ status: event.target.value })}>
          {stockStatuses.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <label className="field"><span>Umbral de stock bajo</span>
        <input type="number" inputMode="numeric" min={1} max={1_000_000} step={1} value={thresholdInput}
          onChange={(event) => {
            const value = event.target.value;
            setThresholdInput(value);
            const quantity = countQuantity(value);
            if (quantity) list.setFilters({ lowStockThreshold: quantity });
          }}
          onBlur={() => { if (!thresholdValue) setThresholdInput(String(list.filters.lowStockThreshold ?? 5)); }} />
      </label></>}
    </section>
    <section className="app-card inventory-table inventory-stock" aria-label="Existencias">
      {!searching && list.status === "ready" && <InventoryStockTable branches={branches} consolidated={consolidated}
        items={list.items} lowStockThreshold={list.filters.lowStockThreshold ?? threshold} onManage={onManage} />}
      <Pagination {...list} status={searching ? "loading" : list.status} label="existencias" />
    </section>
  </div>;
}

const staffRoles = [
  ["BRANCH_ADMIN", "Administración de sucursal"], ["CLINICAL_PROFESSIONAL", "Profesional clínico"], ["SALES", "Ventas"],
];

function StaffBranchForm({ branches, busy, onSave, users }) {
  const [userId, setUserId] = useState("");
  const [branchId, setBranchId] = useState("");
  const [remove, setRemove] = useState(false);
  const assigned = users.find(({ id }) => id === userId)?.branchAssignments
    .find((entry) => entry.branchId === branchId)?.roles ?? [];
  return (
    <form className="management-fields" onSubmit={async (event) => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      await onSave({ action: "ASSIGN", userId, branchId, remove, roles: form.getAll("roles") }, "Asignación actualizada.");
    }}>
      <label className="field"><span>Empleado</span>
        <select required value={userId} onChange={(event) => setUserId(event.target.value)}>
          <option value="">Selecciona un empleado</option>
          {users.map((user) => <option key={user.id} value={user.id}>{user.email}</option>)}
        </select>
      </label>
      <label className="field"><span>Sucursal del empleado</span>
        <select required value={branchId} onChange={(event) => setBranchId(event.target.value)}>
          <option value="">Selecciona una sucursal</option>
          {branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
        </select>
      </label>
      <fieldset key={userId + ":" + branchId + ":" + assigned.join("|")} disabled={remove || busy}>
        <legend>Roles en esta sucursal</legend>
        {staffRoles.map(([code, label]) => (
          <label key={code}><input defaultChecked={assigned.includes(code)} name="roles" type="checkbox" value={code} /> {label}</label>
        ))}
      </fieldset>
      <label><input checked={remove} onChange={(event) => setRemove(event.target.checked)} type="checkbox" /> Retirar esta asignación</label>
      <button className="app-button" disabled={busy} type="submit">Guardar asignación</button>
    </form>
  );
}

function BranchAdministration({ branches, busy, mutate, onSaved }) {
  const [feedback, setFeedback] = useState(null);
  const [staffRevision, setStaffRevision] = useState(0);
  const { data, error } = useInventoryRead("/api/users?pageSize=100", staffRevision);
  const users = data?.items ?? [];
  async function save(body, message) {
    const result = await mutate("/api/inventory/branches", body);
    if (!result) return;
    setFeedback(result.error ? { error: result.error.message } : { notice: message });
    if (!result.error) {
      setStaffRevision((current) => current + 1);
      onSaved();
    }
  }
  return <section className="app-card inventory-panel"><details><summary>Configurar sucursales y permisos</summary>{error && <p role="alert">{error}</p>}{feedback?.error && <p role="alert">{feedback.error}</p>}{feedback?.notice && <p role="status">{feedback.notice}</p>}<h2>Datos de la sucursal</h2><form className="management-fields" onSubmit={async (event) => { event.preventDefault(); const values = Object.fromEntries(new FormData(event.currentTarget)); await save({ ...values, pickupEnabled: values.pickupEnabled === "on" }, "Sucursal guardada."); }}><label className="field"><span>Sucursal a configurar</span><select name="id" defaultValue=""><option value="">Crear otra sucursal confirmada</option>{branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}</select></label>{[["code","Código (para nuevas sucursales)"],["name","Nombre confirmado"],["address","Dirección"],["informationSource","Fuente de confirmación"]].map(([name,label]) => <label className="field" key={name}><span>{label}</span><input name={name} required={["name","informationSource"].includes(name)} maxLength={name === "code" ? 80 : name === "name" ? 200 : 500} /></label>)}<label><input type="checkbox" name="pickupEnabled" />Habilitada para retiro de pedidos</label><button className="app-button" disabled={busy} type="submit">Guardar sucursal</button></form><h2>Asignar empleado a una sucursal</h2><StaffBranchForm branches={branches} busy={busy} onSave={save} users={users} /></details></section>;
}

export default function InventoryPage() {
  const actor = useInternalActor();
  const canRead = Boolean(actor?.permissions.includes("inventory.read"));
  const canWrite = Boolean(actor?.permissions.includes("inventory.write"));
  const canManage = Boolean(actor?.permissions.includes("branches.access_all") && actor.permissions.includes("inventory.manage_all"));
  const [branchChoice, setBranchChoice] = useState("");
  const [mode, setMode] = useState("stock");
  const [revision, setRevision] = useState(0);
  const [branchRevision, setBranchRevision] = useState(0);
  const [managed, setManaged] = useState(null);
  const [movementDrafts, setMovementDrafts] = useState({});
  const [history, setHistory] = useState(null);

  const branchRead = useInventoryRead(canRead ? "/api/inventory/branches" : null, branchRevision);
  const destinations = useInventoryRead(canRead && canWrite ? "/api/inventory/branches?destinations=true" : null, branchRevision);
  const branches = branchRead.data ?? [];
  const branch = branches.find((item) => item.id === branchChoice)
    ?? branches.find((item) => item.id === actor?.activeBranchId) ?? branches[0];
  const branchId = branchChoice === "ALL" && canManage ? "ALL" : branch?.id ?? "";
  const showCount = mode === "count" && canWrite && branchId !== "ALL" && Boolean(branchId);
  const selected = managed?.branchId === branchId ? managed.product : null;
  const movementKey = selected ? branchId + ":" + selected.id : null;
  const selectedHistory = history?.branchId === branchId ? history : null;
  const { busy, mutate } = useInventoryMutation(() => setRevision((value) => value + 1));

  function updateMovement(changes) {
    setMovementDrafts((previous) => ({
      ...previous, [movementKey]: { ...previous[movementKey], ...changes },
    }));
  }

  if (actor && !canRead) return <section className="app-card"><h1>Inventario</h1><p>No tiene permiso para consultar inventario.</p></section>;
  return <>
    <header className="app-heading"><div><p className="eyebrow">Operación</p><h1>Inventario por sucursal</h1><p>Existencias físicas, reservas y movimientos.</p></div></header>
    <section aria-label="Sucursal del inventario" className="app-card inventory-toolbar">
      <label className="field"><span>Sucursal</span>
        <select disabled={busy || branchRead.loading} value={branchId} onChange={(event) => setBranchChoice(event.target.value)}>
          <option value="" disabled>Selecciona una sucursal</option>
          {branches.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          {canManage && <option value="ALL">Consolidado de sucursales</option>}
        </select>
      </label>
      <div role="group" aria-label="Modo de inventario">
        <button className="app-button" type="button" disabled={busy} aria-pressed={!showCount} onClick={() => setMode("stock")}>Existencias</button>
        {canWrite && branchId && branchId !== "ALL" && <button className="app-button app-button--soft" type="button" disabled={busy}
          aria-pressed={showCount} onClick={() => setMode("count")}>Conteo físico</button>}
      </div>
      <button className="app-button app-button--soft inventory-refresh" disabled={!branchId || busy} type="button"
        onClick={() => setRevision((value) => value + 1)}>Actualizar existencias</button>
    </section>
    {branchRead.error && <p role="alert">{branchRead.error} <button type="button" onClick={() => setBranchRevision((value) => value + 1)}>Reintentar sucursales</button></p>}
    {branchRead.data && branches.length === 0 && <p>No hay sucursales asignadas a este usuario.</p>}
    {selected && !showCount && <InventoryMovement key={movementKey} branchId={branchId} branchName={branch?.name}
      product={selected} draft={movementDrafts[movementKey] ?? noDraft} update={updateMovement}
      close={() => setManaged(null)} openHistory={(product) => setHistory({ branchId, product, key: (history?.key ?? 0) + 1 })}
      canWrite={canWrite} busy={busy} mutate={mutate} revision={revision} />}
    {branchId && <StockBrowser key={branchId} branchId={branchId} branches={branches} revision={revision}
      hidden={showCount} onManage={(product) => setManaged({ branchId, product })} />}
    {canWrite && <>
      <div hidden={showCount}>
        {destinations.error && <p role="alert">{destinations.error} <button type="button" onClick={() => setBranchRevision((value) => value + 1)}>Reintentar destinos</button></p>}
        <InventoryTransferForm branchId={branch?.id ?? ""} branches={branches} destinations={destinations.data ?? []}
          busy={busy} mutate={mutate} revision={revision} />
      </div>
      <InventoryCounting showCount={showCount} branch={branchId !== "ALL" ? branch : null} busy={busy} mutate={mutate} revision={revision} />
    </>}
    {!showCount && branchId && branchId !== "ALL" && <>
      <InventoryTransfers key={"transfers:" + branchId} branchId={branchId} busy={busy} canWrite={canWrite} revision={revision} mutate={mutate} />
      <InventoryHistory key={branchId + ":" + (selectedHistory?.key ?? 0)} branchId={branchId} kinds={movementNames}
        revision={revision} initialProduct={selectedHistory?.product} />
    </>}
    {canManage && !showCount && <BranchAdministration branches={branches} busy={busy} mutate={mutate}
      onSaved={() => setBranchRevision((value) => value + 1)} />}
  </>;
}
