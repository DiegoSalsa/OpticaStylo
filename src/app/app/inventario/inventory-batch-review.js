"use client";

import { useEffect, useRef, useState } from "react";
import ScrollableTable from "@/components/internal/scrollable-table";
import { inventoryRequest } from "./inventory-requests.js";

function reviewLabel(row) {
  if (row.errorCode === "INSUFFICIENT_STOCK") return "Incompatible con reservas";
  if (row.errorCode === "STOCK_VERSION_CHANGED") return "Conflicto de versión";
  if (row.error) return "Error";
  if (row.current.onHand === null) return "Conteo inicial";
  const difference = row.quantity - row.current.onHand;
  if (!difference) return "Sin diferencia";
  return difference > 0 ? "Ajuste positivo (+" + difference + ")" : "Ajuste negativo (" + difference + ")";
}

export default function InventoryBatchReview({ guided, branchId, branchName, draft, patch, busy, mutate, previewBody, onResults, onResolve }) {
  const [reading, setReading] = useState(false);
  const request = useRef(null);
  const inputKey = JSON.stringify(previewBody);
  const preview = draft.preview?.inputKey === inputKey ? draft.preview : null;
  const attempt = draft.attempt;
  const report = draft.report;
  const invalid = preview?.rows.some((row) => row.error);
  const heading = useRef(null);

  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => { if (preview) heading.current?.focus(); }, [preview]);

  async function loadPreview() {
    if (request.current || !previewBody) return;
    const controller = new AbortController();
    request.current = controller;
    setReading(true);
    patch({ preview: null, confirmed: false, error: "" });
    try {
      const result = await inventoryRequest("/api/inventory/import", {
        body: { branchId, ...previewBody }, signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      const rows = guided ? result.rows : result.rows.filter((row) => !draft.applied?.includes(row.productId));
      patch({ preview: { ...result, rows, inputKey } });
    } catch (error) {
      if (!controller.signal.aborted) patch({ error: error.message });
    } finally {
      if (!controller.signal.aborted) setReading(false);
      request.current = null;
    }
  }

  async function apply() {
    if (busy || reading || (!attempt && (!draft.confirmed || !draft.reason?.trim() || !preview?.rows.length || invalid))) return;
    const body = attempt ?? {
      action: "APPLY", branchId, rows: preview.rows.map(({ productId, quantity, current }) => ({
        productId, quantity, current: { version: current.version },
      })),
      reason: draft.reason.trim(), confirm: true,
    };
    const response = await mutate("/api/inventory/import", body);
    if (!response) return;
    if (response.error) {
      patch({ attempt: response.uncertain ? body : null, confirmed: false,
        error: response.error.message + (response.uncertain ? " Reintente la misma carga para verificar qué filas se aplicaron." : "") });
      return;
    }
    const rowNames = new Map(preview.rows.map((row) => [row.productId, row.sku + " · " + row.name]));
    const outcome = {
      completed: response.data.completed,
      uncertain: response.uncertain,
      rows: response.data.results.map((row) => ({ ...row, label: rowNames.get(row.productId) })),
    };
    if (response.uncertain) {
      patch({ attempt: body, error: "", report: outcome });
    } else {
      onResults(response.data.results, {
        attempt: null, preview: null, confirmed: false, error: "", report: outcome,
      });
    }
  }

  return <>
    <button className="app-button" disabled={busy || reading || Boolean(attempt) || !previewBody} type="button" onClick={loadPreview}>
      {guided ? "Revisar diferencias" : "Previsualizar inventario"}
    </button>
    {reading && <p role="status">Preparando la revisión…</p>}
    {draft.error && <p role="alert" className="inline-error">{draft.error}</p>}
    {preview && <section aria-label={guided ? "Revisión del conteo" : "Revisión de la carga"}>
      <h3 ref={heading} tabIndex={-1}>{guided ? "Paso 3 · Revisar diferencias" : "Revisar la carga"}</h3>
      <p>{branchName} · {preview.rows.length} productos para revisar</p>
      {preview.rows.length ? <ScrollableTable label="Columnas de revisión del inventario">
        <table aria-label={guided ? "Diferencias del conteo físico" : "Diferencias de la carga"}>
          <thead><tr><th scope="col">Producto</th><th scope="col">Físicas registradas</th><th scope="col">Reservadas</th><th scope="col">Cantidad contada</th><th scope="col">Resultado de revisión</th></tr></thead>
          <tbody>{preview.rows.map((row) => <tr key={row.row}>
            <th scope="row">{row.sku || "Sin SKU"}{row.name && <small> · {row.name}</small>}</th>
            <td>{row.current.onHand ?? "Sin conteo"}</td>
            <td>{row.current.reserved}</td>
            <td>{row.quantity ?? "Inválida"}</td>
            <td>{reviewLabel(row)}
              {row.error && <p>{row.error}</p>}
              {guided && row.errorCode === "STOCK_VERSION_CHANGED" && <button className="app-button app-button--soft"
                disabled={busy || Boolean(attempt)} type="button" onClick={() => onResolve(row)}>
                Conservar cantidad contada de {row.sku} con saldo revisado
              </button>}
            </td>
          </tr>)}</tbody>
        </table>
      </ScrollableTable> : <p>Todos los productos de esta carga ya se procesaron.</p>}
      {invalid && <p role="alert">Corrija las filas con errores antes de aplicar el lote.</p>}
      <h3>{guided ? "Paso 4 · Aplicar conteo" : "Aplicar carga revisada"}</h3>
      <label className="field"><span>{guided ? "Motivo general del conteo" : "Origen del conteo / motivo de conciliación"}</span>
        <input maxLength={500} disabled={busy || Boolean(attempt)} value={draft.reason ?? ""}
          onChange={(event) => patch({ reason: event.target.value })} />
      </label>
      <label><input type="checkbox" disabled={busy || Boolean(attempt) || Boolean(invalid) || !preview.rows.length}
        checked={Boolean(draft.confirmed)} onChange={(event) => patch({ confirmed: event.target.checked })} />
        He revisado las coincidencias y confirmo registrar estas cantidades físicas.
      </label>
      <button className="app-button app-button--primary" type="button" onClick={apply}
        disabled={busy || reading || (!attempt && (!draft.confirmed || Boolean(invalid) || !draft.reason?.trim() || !preview.rows.length))}>
        {attempt ? "Reintentar el mismo lote" : guided ? "Aplicar conteo físico" : "Confirmar carga de inventario"}
      </button>
    </section>}
    {report && <section aria-label={guided ? "Resultado del conteo" : "Resultado de la carga"}>
      <h3>Resultado del lote</h3>
      <p className={report.completed ? "inline-success" : "inline-error"} role={report.completed ? "status" : "alert"}>
        {report.completed ? "Lote aplicado." : report.uncertain ? "Hay resultados pendientes de confirmar. Reintente el mismo lote." :
          "Lote parcial. Corrija las filas pendientes y vuelva a revisar antes de aplicar."}
        {" "}{report.rows.filter((row) => row.success).length} actualizados de {report.rows.length}.
      </p>
      <ul>{report.rows.map((row) => <li key={row.productId}>{row.label} · {row.success ? "Actualizado" : row.error}</li>)}</ul>
    </section>}
  </>;
}
