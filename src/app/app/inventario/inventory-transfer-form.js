"use client";

import { useState } from "react";
import Pagination from "@/components/internal/pagination";
import usePaginatedResource from "@/components/internal/use-paginated-resource";
import { countQuantity } from "./inventory-movement-model.js";
import { useInventoryRead, useInventorySearch } from "./inventory-requests.js";

function TransferProductPicker({ branchId, product, disabled, onChange }) {
  const [query, setQuery] = useState("");
  const list = usePaginatedResource("/api/inventory", { initialFilters: { branchId, status: "TRACKED" } });
  const searching = useInventorySearch(query, list.filters.search, list.setFilters);
  const items = searching ? [] : list.items;
  const outside = product && !items.some((item) => item.id === product.id);
  return <>
    <label className="field"><span>Buscar producto para transferir</span>
      <input disabled={disabled} value={query} maxLength={100} type="search" onChange={(event) => setQuery(event.target.value)} />
    </label>
    <label className="field"><span>Producto a transferir</span>
      <select disabled={disabled || searching || list.status !== "ready"} value={product?.id ?? ""}
        onChange={(event) => onChange(items.find((item) => item.id === event.target.value) ?? null)}>
        <option value="">Selecciona un producto</option>
        {outside && <option value={product.id}>{product.sku} · {product.name}</option>}
        {items.map((item) => <option key={item.id} value={item.id}>{item.sku} · {item.name}</option>)}
      </select>
    </label>
    <Pagination {...list} status={searching ? "loading" : list.status} label="productos para transferir" disabled={disabled} />
  </>;
}

export default function InventoryTransferForm({ branchId, branches, destinations, busy, mutate, revision }) {
  const [chosenOrigin, setChosenOrigin] = useState("");
  const [drafts, setDrafts] = useState({});
  const [requestRevision, setRequestRevision] = useState(0);
  const originId = chosenOrigin || branchId;
  const origin = branches.find((branch) => branch.id === originId);
  const draft = drafts[originId] ?? {};
  const product = draft.product;
  const destination = destinations.find((branch) => branch.id === draft.destinationId && branch.id !== originId);
  const attempt = draft.attempt;
  const quantity = countQuantity(draft.quantity ?? "");
  const endpoint = origin && destination && product
    ? "/api/inventory/transfers?" + new URLSearchParams({ branchId: originId, destinationId: destination.id, productId: product.id })
    : null;
  const read = useInventoryRead(endpoint, revision + ":" + requestRevision);
  const source = read.data?.source;
  const canDispatch = Boolean(source && source.version !== null && read.data.destinationCounted
    && quantity && quantity <= source.available && draft.reason?.trim());
  const reviewChanged = attempt && !attempt.uncertain
    && (!canDispatch || attempt.body.expectedVersion !== source.version);

  function update(changes) {
    setDrafts((previous) => ({ ...previous, [originId]: { ...previous[originId], ...changes } }));
  }

  async function confirm() {
    const response = await mutate("/api/inventory/transfers", attempt.body);
    if (!response) return;
    if (response.error) {
      update({ attempt: response.uncertain ? { ...attempt, uncertain: true } : null, error: response.error.message });
      if (!response.uncertain) setRequestRevision((value) => value + 1);
      return;
    }
    const status = response.data.status;
    const notice = status === "DISPATCHED" ? "Transferencia despachada. Está pendiente de recepción física en el destino."
      : status === "RECEIVED" ? "La transferencia ya fue recibida en el destino."
      : "La transferencia fue cancelada y devuelta al origen.";
    update({ quantity: "", reason: "", attempt: null, error: "", notice });
  }

  const fieldDisabled = busy || Boolean(attempt);
  return <section className="app-card inventory-panel">
    <details>
      <summary>Despachar transferencia</summary>
      <h2>Nueva transferencia</h2>
      <label className="field"><span>Sucursal de origen</span>
        <select disabled={busy} value={origin?.id ?? ""} onChange={(event) => setChosenOrigin(event.target.value)}>
          <option value="">Selecciona el origen</option>
          {branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
        </select>
      </label>
      {origin && <>
        <TransferProductPicker key={originId} branchId={originId} product={product} disabled={fieldDisabled}
          onChange={(value) => update({ product: value, error: "", notice: "" })} />
        <form className="management-fields" onSubmit={(event) => {
          event.preventDefault();
          if (!canDispatch || busy || attempt) return;
          update({ attempt: { body: { branchId: originId, destinationId: destination.id, productId: product.id,
            expectedVersion: source.version, quantity, reason: draft.reason.trim() } }, error: "", notice: "" });
        }}>
          <label className="field"><span>Sucursal de destino</span>
            <select required disabled={fieldDisabled} value={destination?.id ?? ""}
              onChange={(event) => update({ destinationId: event.target.value, error: "", notice: "" })}>
              <option value="">Selecciona destino</option>
              {destinations.filter((branch) => branch.id !== originId).map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
            </select>
          </label>
          <label className="field"><span>Cantidad a transferir</span>
            <input required type="number" inputMode="numeric" min={1} max={1_000_000} step={1}
              disabled={fieldDisabled} value={draft.quantity ?? ""} onChange={(event) => update({ quantity: event.target.value, error: "", notice: "" })} />
          </label>
          <label className="field field-wide"><span>Motivo de la transferencia</span>
            <input required maxLength={500} disabled={fieldDisabled} value={draft.reason ?? ""}
              onChange={(event) => update({ reason: event.target.value, error: "", notice: "" })} />
          </label>
          {read.loading && <p role="status">Comprobando disponibilidad para transferir…</p>}
          {read.error && <p role="alert">{read.error} <button type="button" onClick={() => setRequestRevision((value) => value + 1)}>Reintentar disponibilidad</button></p>}
          {source && <div>
            <p>Disponibles en origen: {source.available ?? "Sin conteo inicial"}.</p>
            {!read.data.destinationCounted && <p>El destino todavía no tiene conteo inicial para este producto.</p>}
            {quantity > source.available && source.version !== null && <p role="alert">La cantidad supera las unidades disponibles del origen.</p>}
          </div>}
          {!attempt && <button className="app-button" disabled={busy || !canDispatch} type="submit">Revisar transferencia</button>}
        </form>
        {attempt && <section aria-label="Confirmación de la transferencia">
          <h3>{attempt.uncertain ? "Confirmación pendiente" : "Confirmar despacho"}</h3>
          <p>{attempt.body.quantity} unidades de {product.name} · {origin.name} → {destination?.name ?? "Sucursal de destino"}</p>
          <p>Motivo: {attempt.body.reason}</p>
          {reviewChanged && <p role="alert">La disponibilidad cambió. Revise el origen y destino antes de confirmar.</p>}
          <button className="app-button app-button--primary" disabled={busy || Boolean(reviewChanged)} onClick={confirm} type="button">
            {attempt.uncertain ? "Reintentar despacho" : "Confirmar despacho"}
          </button>
          {!attempt.uncertain && <button className="app-button app-button--soft" disabled={busy} onClick={() => update({ attempt: null })} type="button">Volver a editar transferencia</button>}
        </section>}
        {draft.error && <p role="alert" className="inline-error">{draft.error}</p>}
        {draft.notice && <p role="status" className="inline-success">{draft.notice}</p>}
      </>}
    </details>
  </section>;
}
