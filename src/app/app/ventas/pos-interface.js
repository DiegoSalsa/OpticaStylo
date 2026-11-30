"use client";

import { useState } from "react";
import Link from "next/link";
import CashRegisterPanel from "./cash-register-panel";
import PosCatalogPanel from "./pos-catalog-panel";
import PosTicketPanel from "./pos-ticket-panel";
import PosOperationList from "./pos-operation-list";
import QuotationDetail from "./quotation-detail";
import OrderDetail from "../pedidos/order-detail";

export default function PosInterface({ model }) {
  const { canSell, pending, reset, navigateOperations, showQuotations } = model;
  const [quotation, setQuotation] = useState(null);
  function showQuotation(id, action = null) { setQuotation({ id, action }); }
  return <div className="pos-v3">
    <header className="app-heading pos-heading">
      <div><h1>Ventas y cotizaciones</h1></div>
      <div className="pos-heading-actions">
        <Link className="app-button app-button--soft" href="/app/reportes">Reportes</Link>
        <button className="app-button app-button--primary" disabled={pending} onClick={reset} type="button">Nueva venta</button>
      </div>
    </header>
    <nav className="pos-sections" aria-label="Secciones del punto de venta">
      <button aria-pressed={!showQuotations} type="button" onClick={() => navigateOperations(false)}>Mostrador</button>
      <button aria-pressed={showQuotations === "SALES"} type="button" onClick={() => navigateOperations("SALES")} disabled={!model.canReadSales}>Consultar ventas</button>
      <button aria-pressed={showQuotations === "QUOTATIONS"} type="button" onClick={() => navigateOperations("QUOTATIONS")} disabled={!model.canReadSales}>Cotizaciones</button>
    </nav>
    {!showQuotations && model.lines.length > 0 && <a className="pos-ticket-jump" href="#pos-ticket">Ir al ticket <strong>{model.money.format(model.total)}</strong></a>}
    {!canSell && <p className="inline-error" role="status">Tu cuenta puede consultar operaciones según sus permisos.</p>}
    <div className="pos-context" data-list={Boolean(showQuotations)}>
      <section className="pos-branch"><label className="field">Sucursal de la venta
        <select disabled={pending || Boolean(model.sale && model.sale.status !== "QUOTATION")} value={model.branchId} onChange={(event) => model.changeBranch(event.target.value)}>
          <option value="">Selecciona una sucursal</option>{model.branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
        </select>
      </label></section>
      <div hidden={Boolean(showQuotations)} className="pos-box">
        {(canSell || model.canPay) && <CashRegisterPanel key={model.branchId} branchId={model.branchId} revision={model.stockRevision} onChange={model.setCashRegister} />}
      </div>
    </div>
    {showQuotations && <PosOperationList model={model} onQuotation={showQuotation} />}
    <div hidden={Boolean(showQuotations)}>
      <div className="pos-layout" data-phase={model.sale?.status ?? "DRAFT"}>
        <PosCatalogPanel model={model} />
        <PosTicketPanel model={model} onQuotation={showQuotation} />
      </div>
    </div>
    {quotation && <QuotationDetail key={quotation.id} id={quotation.id} initialAction={quotation.action} canManage={model.canManageQuotation}
      onClose={() => setQuotation(null)} onEdit={model.loadQuotation} onChanged={model.onQuotationChanged} />}
    {model.historySaleId && <OrderDetail key={model.historySaleId} saleId={model.historySaleId} onClose={() => model.setHistorySaleId(null)} />}
  </div>;
}
