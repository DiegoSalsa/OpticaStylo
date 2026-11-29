"use client";

import Link from "next/link";

import Icon from "@/components/ui/icon";
import Pagination from "@/components/internal/pagination";
import "@/components/internal/resource-directory.css";
import CashRegisterPanel from "./cash-register-panel";
import PosCatalogPanel from "./pos-catalog-panel";
import PosTicketPanel from "./pos-ticket-panel";
import OrderDetail from "../pedidos/order-detail";
import { operationLabel, quotationExpired } from "./pos-form-model";

export default function PosInterface({ model }) {
  const {
    canSell,
    loadQuotation,
    loadQuotations,
    money,
    pending,
    quotationList,
    quotationQuery,
    setQuotationQuery,
    reset,
    setCashRegister,
    setShowQuotations,
    showQuotations,
  } = model;

  function showSales() {
    setShowQuotations("SALES");
    setQuotationQuery("");
    quotationList.setFilters({});
  }

  return (
    <>
      <header className="app-heading">
        <div>
          <p className="eyebrow">Mostrador</p>
          <h1>Ventas y cotizaciones</h1>
        </div>
        <div className="pos-heading-actions">
          <button className="app-button app-button--soft" type="button" onClick={showSales}>Consultar ventas</button>
          {model.hasPausedTicket && <button className="app-button app-button--soft" disabled={pending} type="button" onClick={model.resumeTicket}>Recuperar ticket pausado</button>}
          {!model.sale && model.lines.length > 0 && <button className="app-button app-button--soft" disabled={pending} type="button" onClick={model.pauseTicket}>Pausar ticket</button>}
          <Link className="app-button app-button--soft" href="/app/reportes">
            <Icon name="chart" size={16} /> Reportes
          </Link>
          <button
            className="app-button app-button--soft"
            disabled={pending}
            onClick={loadQuotations}
            type="button"
          >
            <Icon name="file" size={16} /> Cotizaciones
          </button>
          <button
            className="app-button app-button--primary"
            disabled={pending}
            onClick={reset}
            type="button"
          >
            <Icon name="plus" size={16} /> Nueva venta
          </button>
        </div>
      </header>
      {!canSell && (
        <p className="inline-error">
          Tu cuenta no tiene permiso para registrar ventas.
        </p>
      )}
      {showQuotations && (
        <section className="app-card quotation-panel">
          <div className="quotation-heading">
            <div>
              <p className="eyebrow">Seguimiento comercial</p>
              <h2>{showQuotations === "SALES" ? "Ventas de la sucursal" : "Cotizaciones"}</h2>
            </div>
            <button
              className="text-button"
              onClick={() => setShowQuotations(false)}
              type="button"
            >
              Cerrar
            </button>
          </div>
          <form className="directory-search" onSubmit={(event) => { event.preventDefault(); quotationList.setFilters({ ...quotationList.filters, search: quotationQuery.trim() }); }}>
            <input aria-label={showQuotations === "SALES" ? "Buscar ventas" : "Buscar cotizaciones"} maxLength={100} placeholder="N.º de venta o cliente" value={quotationQuery} onChange={(event) => setQuotationQuery(event.target.value)} />
            {showQuotations === "SALES" && <label className="field"><span>Estado de cobro</span>
              <select value={quotationList.filters.paymentState ?? ""} onChange={(event) => quotationList.setFilters({ search: quotationQuery.trim(), ...(event.target.value && { paymentState: event.target.value }) })}>
                <option value="">Todas las ventas</option><option value="unpaid">Pendientes de cobro</option><option value="partial">Parcialmente pagadas</option><option value="paid">Pagadas</option>
              </select>
            </label>}
            <button className="app-button" type="submit">Buscar</button>
          </form>
          {quotationList.status === "loading" ? (
            <p className="quotation-empty">Cargando operaciones…</p>
          ) : quotationList.status === "error" ? <p className="inline-error" role="alert">{quotationList.error}</p> : quotationList.items.length ? (
            <div className="quotation-list">
              {quotationList.items.map((quotation) => (
                <article key={quotation.id}>
                  <div>
                    <strong>{quotation.status === "QUOTATION" ? "Cotización" : "Venta"} N.º {quotation.saleNumber} · {operationLabel(quotation)}</strong>
                    <small>
                      {quotation.customer
                        ? `${quotation.customer.firstNames} ${quotation.customer.lastNames}`
                        : "Sin cliente registrado"}
                      {quotation.status === "PENDING" ? ` · Saldo ${money.format(quotation.balanceCents)}` : ""}
                      {quotation.quotationValidUntil
                        ? ` · válida hasta ${new Date(quotation.quotationValidUntil).toLocaleDateString("es-CL")}`
                        : ""}
                    </small>
                  </div>
                  <b>{money.format(quotation.totalCents)}</b>
                  <button className="text-button" type="button" onClick={()=>model.setHistorySaleId(quotation.id)}>Ver detalle de venta</button>
                  {(quotation.status === "PENDING" || (quotation.status === "QUOTATION" && !quotationExpired(quotation))) &&
                  <button
                    className="app-button app-button--primary"
                    disabled={pending}
                    onClick={() => loadQuotation(quotation.id)}
                    type="button"
                  >
                    {quotation.status === "QUOTATION" ? "Cargar para vender" : "Continuar cobro"}
                  </button>}
                </article>
              ))}
            </div>
          ) : (
            <p className="quotation-empty">No hay operaciones que coincidan.</p>
          )}
          <Pagination {...quotationList} label={showQuotations === "SALES" ? "ventas" : "cotizaciones"} />
        </section>
      )}
      <section className="app-card pos-branch"><label className="field"><span>Sucursal de la venta</span><select disabled={pending || Boolean(model.sale && model.sale.status !== "QUOTATION")} value={model.branchId} onChange={(event)=>model.changeBranch(event.target.value)}><option value="">Selecciona una sucursal</option>{model.branches.map((branch)=><option key={branch.id} value={branch.id}>{branch.name}</option>)}</select></label></section>
      {(canSell || model.canPay) && <CashRegisterPanel key={model.branchId} branchId={model.branchId} revision={model.stockRevision} onChange={setCashRegister} />}
      <div className="pos-layout">
        <PosCatalogPanel model={model} />
        <PosTicketPanel model={model} />
      </div>
      {model.historySaleId&&<OrderDetail key={model.historySaleId} saleId={model.historySaleId} onClose={()=>model.setHistorySaleId(null)}/>}
    </>
  );
}
