"use client";

import { useEffect, useRef } from "react";
import usePaginatedResource from "@/components/internal/use-paginated-resource";
import { movementNames, projectMovement } from "./inventory-movement-model.js";

export function StockQuantities({ stock }) {
  return <dl>
    <div><dt>Físicas</dt><dd>{stock.onHand ?? "Sin conteo"}</dd></div>
    <div><dt>Reservadas</dt><dd>{stock.reserved}</dd></div>
    <div><dt>Disponibles</dt><dd>{stock.available ?? "Sin conteo"}</dd></div>
  </dl>;
}

function MovementPreview({ stock, kind, projection }) {
  if (!projection) return null;
  if (!projection.valid) {
    return <p role="alert">{projection.onHand < stock.reserved
      ? "La cantidad resultante afectaría existencias reservadas o dejaría el stock físico en negativo."
      : "La cantidad resultante supera el límite de existencias."}</p>;
  }
  return <div aria-label="Resultado del movimiento">
    <p>{movementNames[kind]} · {projection.quantity} unidades</p>
    <dl>
      <div><dt>Físicas resultantes</dt><dd>{projection.onHand}</dd></div>
      <div><dt>Reservadas resultantes</dt><dd>{stock.reserved}</dd></div>
      <div><dt>Disponibles resultantes</dt><dd>{projection.available}</dd></div>
    </dl>
  </div>;
}

export default function InventoryMovement({ branchId, branchName, product, draft, update, close, canWrite, busy, mutate, revision, openHistory }) {
  const list = usePaginatedResource("/api/inventory", {
    initialFilters: { branchId, productId: product.id }, reloadKey: revision,
  });
  const selected = list.items[0];
  const stock = selected?.mode === "TRACKED" ? selected : null;
  const heading = useRef(null);
  const attempt = draft.attempt;
  const kinds = stock?.version == null ? ["COUNT"] : ["ENTRY", "EXIT", "ADJUST"];
  const kind = kinds.includes(draft.kind) ? draft.kind : kinds[0];
  const projection = stock && projectMovement(stock, kind, draft.quantity ?? "");
  const reviewChanged = attempt && !attempt.uncertain && (!stock || attempt.body.expectedVersion !== stock.version);

  useEffect(() => { heading.current?.focus(); }, []);

  async function confirm() {
    const response = await mutate("/api/inventory", attempt.body);
    if (!response) return;
    if (response.error) {
      update({ attempt: response.uncertain ? { ...attempt, uncertain: true } : null, error: response.error.message });
      if (!response.uncertain) list.reload();
      return;
    }
    update({ quantity: "", reason: "", attempt: null, error: "", notice: "Movimiento registrado y auditado." });
  }

  return <section aria-labelledby="inventory-movement-title" className="app-card inventory-panel">
    <h2 id="inventory-movement-title" ref={heading} tabIndex={-1}>Gestionar: {product.name}</h2>
    <p>{product.sku} · {branchName}</p>
    <button className="app-button app-button--soft" onClick={close} type="button">Cerrar gestión</button>
    {list.status === "loading" && <p role="status">Consultando existencias del producto…</p>}
    {list.status === "error" && <p role="alert">{list.error} <button onClick={list.reload} type="button">Reintentar consulta</button></p>}
    {list.status === "ready" && !selected && <p>El producto ya no se encuentra en el catálogo.</p>}
    {selected?.mode === "ON_DEMAND" && <p>Bajo pedido · este producto se trabaja sin existencias físicas.</p>}
    {selected?.mode === "UNCONFIGURED" && <p>Configure el control físico de este producto en el catálogo antes de registrar movimientos.</p>}
    {stock && <><h3>Existencias actuales</h3><StockQuantities stock={stock} /></>}
    {draft.notice && <p className="inline-success" role="status">{draft.notice}</p>}
    {draft.error && <p className="inline-error" role="alert">{draft.error}</p>}
    {stock && canWrite && <form className="management-fields" onSubmit={(event) => {
      event.preventDefault();
      if (!projection?.valid || !draft.reason?.trim() || busy || attempt) return;
      update({ attempt: { body: { branchId, productId: product.id, kind, quantity: projection.quantity,
        reason: draft.reason.trim(), expectedVersion: stock.version } }, notice: "", error: "" });
    }}>
      <label className="field"><span>Operación</span><select disabled={busy || Boolean(attempt)} value={kind}
        onChange={(event) => update({ kind: event.target.value, quantity: "", notice: "", error: "" })}>
        {kinds.map((value) => <option key={value} value={value}>{movementNames[value]}</option>)}
      </select></label>
      <label className="field"><span>{kind === "COUNT" || kind === "ADJUST" ? "Cantidad física resultante" : "Cantidad del movimiento"}</span>
        <input disabled={busy || Boolean(attempt)} value={draft.quantity ?? ""} inputMode="numeric" max={1_000_000}
          min={kind === "COUNT" || kind === "ADJUST" ? 0 : 1} step={1} type="number" required
          onChange={(event) => update({ quantity: event.target.value, notice: "", error: "" })} />
      </label>
      <label className="field field-wide"><span>Motivo u origen</span><input disabled={busy || Boolean(attempt)} maxLength={500}
        onChange={(event) => update({ reason: event.target.value, notice: "", error: "" })} required value={draft.reason ?? ""} /></label>
      <MovementPreview stock={stock} kind={kind} projection={projection} />
      {!attempt && <button className="app-button" disabled={busy || !projection?.valid || !draft.reason?.trim()} type="submit">Revisar movimiento</button>}
    </form>}
    {canWrite && attempt && <section aria-label="Confirmación del movimiento">
      <h3>{attempt.uncertain ? "Confirmación pendiente" : "Confirmar movimiento"}</h3>
      <p>{movementNames[attempt.body.kind]} de {attempt.body.quantity} unidades · {attempt.body.reason}</p>
      {reviewChanged && <p role="alert">Las existencias cambiaron o se están consultando. Vuelva a revisar los saldos antes de confirmar.</p>}
      <button className="app-button app-button--primary" disabled={busy || Boolean(reviewChanged)}
        onClick={confirm} type="button">{attempt.uncertain ? "Reintentar movimiento" : "Confirmar movimiento"}</button>
      {!attempt.uncertain && <button className="app-button app-button--soft" disabled={busy}
        onClick={() => update({ attempt: null })} type="button">Volver a editar movimiento</button>}
    </section>}
    <button className="app-button app-button--soft" onClick={() => openHistory(product)} type="button">Ver historial de {product.sku}</button>
  </section>;
}
