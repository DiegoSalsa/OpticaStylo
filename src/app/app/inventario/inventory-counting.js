"use client";

import { useEffect, useRef, useState } from "react";
import ScrollableTable from "@/components/internal/scrollable-table";
import Pagination from "@/components/internal/pagination";
import usePaginatedResource from "@/components/internal/use-paginated-resource";
import { INVENTORY_IMPORT_LIMIT } from "@/utils/inventory-import.js";
import { countQuantity } from "./inventory-movement-model.js";
import { useInventorySearch } from "./inventory-requests.js";
import InventoryBatchReview from "./inventory-batch-review.js";

const initialCount = { entries: {}, reason: "" };
const initialCsv = { csv: "", reason: "" };

function countPreview(entries) {
  const counts = Object.entries(entries).map(([productId, entry]) => ({
    productId, quantity: countQuantity(entry.quantity), expectedVersion: entry.expectedVersion,
  }));
  return counts.length ? { counts } : null;
}

function successfulProducts(previous, results) {
  return [...new Set([...(previous ?? []), ...results.filter((row) => row.success).map((row) => row.productId)])];
}

function CountWorkspace({ draft, patch, busy, branchId, revision, ...reviewProps }) {
  const [search, setSearch] = useState("");
  const [limitError, setLimitError] = useState("");
  const list = usePaginatedResource("/api/inventory", {
    initialFilters: { branchId, status: "TRACKED" }, reloadKey: revision,
  });
  const searching = useInventorySearch(search, list.filters.search, list.setFilters);
  const entries = Object.values(draft.entries);
  const disabled = busy || Boolean(draft.attempt);

  function updateQuantity(product, quantity) {
    const existing = draft.entries[product.id];
    if (quantity !== "" && !existing && entries.length >= INVENTORY_IMPORT_LIMIT) {
      setLimitError("El lote admite hasta 500 productos. Aplique o quite una fila para continuar.");
      return;
    }
    setLimitError("");
    const next = { ...draft.entries };
    if (quantity === "") delete next[product.id];
    else next[product.id] = { name: product.name, sku: product.sku, quantity, expectedVersion: existing ? existing.expectedVersion : product.version };
    patch({ entries: next, preview: null, confirmed: false, error: "" });
  }

  function resolveVersion(row) {
    const error = row.quantity < row.current.reserved ? "La cantidad física es menor que las unidades reservadas." : null;
    const entries = { ...draft.entries, [row.productId]: { ...draft.entries[row.productId], expectedVersion: row.current.version } };
    const rows = draft.preview.rows.map((candidate) => candidate.productId === row.productId
      ? { ...candidate, error, errorCode: error ? "INSUFFICIENT_STOCK" : null } : candidate);
    patch({ entries, preview: { ...draft.preview, rows, inputKey: JSON.stringify(countPreview(entries)) }, confirmed: false });
  }

  function onResults(results, changes) {
    const remaining = { ...draft.entries };
    for (const result of results) if (result.success) delete remaining[result.productId];
    const applied = results.every((row) => row.success) ? [] : successfulProducts(draft.applied, results);
    patch({ ...changes, entries: remaining, applied });
  }

  const totals = entries.length + " de " + INVENTORY_IMPORT_LIMIT + " productos incluidos";
  const previewBody = countPreview(draft.entries);

  return <section className="app-card inventory-panel" aria-label="Conteo físico">
    <h2>Conteo físico</h2>
    <p>Paso 1 · Sucursal: {reviewProps.branchName}</p>
    <h3>Paso 2 · Contar productos</h3>
    <p>Deje vacío lo que no contó. Escriba 0 si verificó que no hay unidades.</p>
    <form className="inventory-history-search" onSubmit={(event) => { event.preventDefault(); list.setFilters({ search: search.trim() }); }}>
      <label className="field"><span>Buscar producto para contar</span>
        <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} maxLength={100} />
      </label>
      <button type="submit" className="app-button">Buscar para contar</button>
    </form>
    <p role="status">{totals}</p>
    {limitError && <p role="alert">{limitError}</p>}
    {!searching && list.status === "ready" && !list.items.length && <p>Sin productos con control físico para esta búsqueda.</p>}
    {!searching && list.items.length > 0 && <div className="inventory-table">
      <ScrollableTable label="Columnas para conteo físico">
        <table aria-label="Productos para conteo físico">
          <thead><tr><th scope="col">Producto</th><th scope="col">Físicas registradas</th><th scope="col">Reservadas</th><th scope="col">Cantidad contada</th><th scope="col">Estado</th></tr></thead>
          <tbody>{list.items.map((product) => {
            const entry = draft.entries[product.id];
            const applied = draft.applied?.includes(product.id);
            const quantity = countQuantity(entry?.quantity ?? "");
            const difference = quantity === null || product.onHand === null ? null : quantity - product.onHand;
            const label = applied ? "Aplicado en este lote" : !entry ? "Pendiente" : quantity === null ? "Cantidad inválida" : difference === null ? "Contado · inicial"
              : difference === 0 ? "Contado · sin diferencia" : "Con diferencia (" + (difference > 0 ? "+" : "") + difference + ")";
            return <tr key={product.id}>
              <th scope="row">{product.name}<small>{product.sku}</small></th>
              <td>{product.onHand ?? "Sin conteo"}</td><td>{product.reserved}</td>
              <td><input aria-label={"Cantidad contada de " + product.sku} type="number" min={0} max={1_000_000} step={1} inputMode="numeric"
                disabled={disabled || applied} value={entry?.quantity ?? ""} onChange={(event) => updateQuantity(product, event.target.value)} /></td>
              <td>{label}</td>
            </tr>;
          })}</tbody>
        </table>
      </ScrollableTable>
    </div>}
    <Pagination {...list} status={searching ? "loading" : list.status} label="productos para conteo" />
    {entries.length > 0 && <details><summary>Ver productos incluidos ({entries.length})</summary>
      <ul>{Object.entries(draft.entries).map(([id, row]) => <li key={id}>
        {row.sku} · {row.name} · {row.quantity}
        <button className="app-button app-button--soft" type="button" disabled={disabled}
          onClick={() => updateQuantity({ id }, "")}>Quitar {row.sku} del conteo</button>
      </li>)}</ul>
    </details>}
    {draft.applied?.length > 0 && <button className="app-button app-button--soft" type="button" disabled={disabled}
      onClick={() => {
        if (entries.length && !window.confirm("¿Iniciar otro conteo y descartar los productos pendientes del lote actual?")) return;
        patch({ ...initialCount, applied: [], preview: null, confirmed: false, error: "", report: null });
      }}>Iniciar otro conteo</button>}
    <InventoryBatchReview {...reviewProps} guided branchId={branchId} draft={draft} patch={patch} busy={busy}
      previewBody={previewBody} onResolve={resolveVersion} onResults={onResults} />
  </section>;
}

function CsvWorkspace({ draft, patch, busy, ...reviewProps }) {
  const fileSequence = useRef(0);
  const [readingFile, setReadingFile] = useState(false);
  useEffect(() => () => { fileSequence.current += 1; }, []);

  function updateCsv(csv) {
    patch({ csv, preview: null, confirmed: false, error: "" });
  }

  async function readFile(event) {
    const file = event.target.files?.[0];
    const read = ++fileSequence.current;
    if (!file) return;
    if (file.size > 200_000) {
      patch({ error: "El archivo supera 200.000 bytes." });
      return;
    }
    setReadingFile(true);
    patch({ preview: null, confirmed: false });
    try {
      const csv = await file.text();
      if (read === fileSequence.current) updateCsv(csv);
    } catch {
      if (read === fileSequence.current) patch({ error: "No se pudo leer el archivo." });
    } finally {
      if (read === fileSequence.current) setReadingFile(false);
    }
  }

  function onResults(results, changes) {
    const completed = results.every((row) => row.success);
    const applied = successfulProducts(draft.applied, results);
    patch({ ...changes, ...(completed ? { csv: "", applied: [], reason: "" } : { applied }) });
  }

  const disabled = busy || Boolean(draft.attempt);
  return <section className="app-card inventory-panel inventory-import" aria-label="Importación CSV">
    <details>
      <summary>Cargar o reconciliar un inventario desde CSV</summary>
      <p>CSV o TSV con columnas <code>sku,cantidad</code>.</p>
      <label className="field"><span>Archivo CSV de inventario</span>
        <input type="file" accept=".csv,.tsv,text/csv,text/tab-separated-values" disabled={disabled} onChange={readFile} />
      </label>
      <label className="field"><span>Contenido del inventario</span>
        <textarea rows={5} maxLength={200_000} disabled={disabled} value={draft.csv} onChange={(event) => {
          ++fileSequence.current;
          setReadingFile(false);
          updateCsv(event.target.value);
        }} />
      </label>
      {draft.applied?.length > 0 && <button className="app-button app-button--soft" type="button" disabled={disabled || readingFile}
        onClick={() => {
          if (!window.confirm("¿Iniciar otra carga y descartar las filas pendientes de la carga actual?")) return;
          patch({ ...initialCsv, applied: [], preview: null, confirmed: false, error: "", report: null });
        }}>Iniciar otra carga</button>}
      {readingFile && <p role="status">Leyendo archivo…</p>}
      <InventoryBatchReview {...reviewProps} draft={draft} patch={patch} busy={busy}
        previewBody={draft.csv && !readingFile ? { csv: draft.csv } : null} onResults={onResults} />
    </details>
  </section>;
}

export default function InventoryCounting({ showCount, branch, busy, mutate, revision }) {
  const [drafts, setDrafts] = useState({});
  if (!branch) return null;
  const current = drafts[branch.id] ?? {};
  const mode = showCount ? "count" : "csv";
  const initial = showCount ? initialCount : initialCsv;
  const draft = current[mode] ?? initial;
  function patch(changes) {
    setDrafts((previous) => ({ ...previous, [branch.id]: {
      ...previous[branch.id], [mode]: { ...initial, ...previous[branch.id]?.[mode], ...changes },
    } }));
  }
  const props = { branchId: branch.id, branchName: branch.name, draft, patch, busy, mutate };
  return showCount ? <CountWorkspace key={branch.id} {...props} revision={revision} /> : <CsvWorkspace key={branch.id} {...props} />;
}
