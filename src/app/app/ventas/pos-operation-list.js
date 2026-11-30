"use client";

import Pagination from "@/components/internal/pagination";
import { QUOTATION_STATES, quotationState } from "@/utils/quotation-data";
import { operationLabel } from "./pos-form-model";

const date = new Intl.DateTimeFormat("es-CL", { dateStyle: "medium", timeZone: "America/Santiago" });
export const formatOperationDate = (value) => value ? date.format(new Date(value)) : "Sin fecha";

export default function PosOperationList({ model, onQuotation }) {
  const { error, loadQuotation, money, pending, quotationList, quotationQuery, setQuotationQuery, showQuotations } = model;
  const quotes = showQuotations === "QUOTATIONS";
  const stateFilter = quotes ? "quotationState" : "paymentState";
  const label = quotes ? "cotizaciones" : "ventas";
  const selectedState = quotationList.filters[stateFilter] ?? "";

  function filter(value) {
    quotationList.replaceFilters({ search: quotationQuery.trim(), ...(value && { [stateFilter]: value }) });
  }

  return <section className="app-card quotation-panel" aria-labelledby="pos-operations-heading" aria-busy={pending || quotationList.status === "loading"}>
    <header className="quotation-heading"><h2 id="pos-operations-heading">{quotes ? "Cotizaciones" : "Ventas de la sucursal"}</h2></header>
    <form className="pos-operation-filters" onSubmit={(event) => { event.preventDefault(); filter(selectedState); }}>
      <label className="field">{quotes ? "Buscar cotizaciones" : "Buscar ventas"}
        <input maxLength={100} placeholder="Número o nombre del cliente" value={quotationQuery} onChange={(event) => setQuotationQuery(event.target.value)} />
      </label>
      <label className="field">{quotes ? "Estado de cotización" : "Estado de cobro"}
        <select value={selectedState} onChange={(event) => filter(event.target.value)}>
          <option value="">{quotes ? "Todas las cotizaciones" : "Todas las ventas"}</option>
          {quotes ? Object.entries(QUOTATION_STATES).map(([value, name]) => <option value={value} key={value}>{name}</option>) : <>
            <option value="unpaid">Pendientes de cobro</option><option value="partial">Parcialmente pagadas</option><option value="paid">Pagadas</option>
          </>}
        </select>
      </label>
      <button className="app-button app-button--primary" type="submit">Buscar</button>
    </form>
    {error && <p className="inline-error" role="alert">{error}</p>}
    {pending && <p role="status">Abriendo operación…</p>}
    {quotationList.status === "loading" ? <p className="quotation-empty" role="status">Cargando {label}…</p>
      : quotationList.status === "error" ? <p className="inline-error" role="alert">{quotationList.error} <button className="text-button" type="button" onClick={quotationList.reload}>Reintentar</button></p>
        : !quotationList.items.length ? <p className="quotation-empty">No hay {label} que coincidan con la búsqueda.</p>
          : <div className="quotation-list">
            {quotationList.items.map((sale) => {
              const state = quotes ? quotationState(sale) : null;
              const customer = [sale.customer?.firstNames, sale.customer?.lastNames].filter(Boolean).join(" ");
              const title = `${quotes ? "Cotización" : "Venta"} N.º ${sale.saleNumber}`;
              const pdf = `/api/sales/${sale.id}/quotation/pdf`;
              const editable = ["current", "approval"].includes(state) && model.canManageQuotation;
              return <article className="pos-operation" key={sale.id} aria-label={title}>
                <div className="pos-operation-name">
                  <strong>{title}</strong>
                  <span>{customer || "Sin cliente registrado"}</span>
                  <small>{sale.branch?.name ?? "Sin sucursal registrada"}</small>
                </div>
                <dl className="pos-operation-dates">
                  <div><dt>Emisión</dt><dd>{formatOperationDate(sale.createdAt)}</dd></div>
                  {quotes && <div><dt>Vigencia</dt><dd>{formatOperationDate(sale.quotationValidUntil)}</dd></div>}
                </dl>
                <div className="pos-operation-value">
                  <b>{money.format(sale.totalCents)}</b>
                  <span className="pos-state" data-state={state ?? (sale.balanceCents === 0 ? "current" : "approval")}>{quotes ? QUOTATION_STATES[state] : operationLabel(sale)}</span>
                  {!quotes && sale.status === "PENDING" && <small>Saldo {money.format(sale.balanceCents)}</small>}
                </div>
                <div className="pos-operation-actions">
                  {quotes ? <>
                    <button className="app-button app-button--soft" type="button" onClick={() => onQuotation(sale.id)}>Ver cotización</button>
                    {editable && <button className="app-button app-button--primary" type="button" disabled={pending} onClick={() => loadQuotation(sale.id)}>{state === "current" ? "Cargar para vender" : "Editar cotización"}</button>}
                    <details>
                      <summary>Más acciones</summary>
                      <div className="pos-operation-menu">
                        <a href={pdf} target="_blank" rel="noreferrer">Imprimir</a>
                        <a href={`${pdf}?download=1`}>Descargar PDF</a>
                        {editable && state === "current" && <button className="text-button" type="button" onClick={() => loadQuotation(sale.id)}>Editar</button>}
                        {state === "current" && model.canManageQuotation && <button className="text-button" type="button" onClick={() => onQuotation(sale.id, "email")}>Enviar por correo</button>}
                        {state !== "cancelled" && model.canManageQuotation && <button className="text-button" type="button" onClick={() => onQuotation(sale.id, "cancel")}>Cancelar cotización</button>}
                      </div>
                    </details>
                  </> : <>
                    <button className="app-button app-button--soft" type="button" onClick={() => model.setHistorySaleId(sale.id)}>Ver detalle de venta</button>
                    {sale.status === "PENDING" && <button className="app-button app-button--primary" type="button" disabled={pending} onClick={() => loadQuotation(sale.id)}>Continuar cobro</button>}
                  </>}
                </div>
              </article>;
            })}
          </div>}
    <Pagination {...quotationList} label={label} />
  </section>;
}
