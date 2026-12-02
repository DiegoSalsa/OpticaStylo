"use client";

import DiscountAuthorizationPanel from "./discount-authorization-panel";
import { lensMountLabel, operationLabel, quotationExpired } from "./pos-form-model";
import PosPaymentPanel from "./pos-payment-panel";
import PosPrescriptionPanel from "./pos-prescription-panel";

export default function PosTicketPanel({ model, onQuotation }) {
  const {
    canEdit,
    canSell,
    checkoutBlockedReason,
    discountAuthorization,
    discountCents,
    discountReason,
    draftIncomplete,
    error,
    lines,
    money,
    notice,
    opticalAdditions,
    pending,
    quantity,
    sale,
    saveOperation,
    setDiscountAuthorization,
    setDiscountCents,
    setDiscountReason,
    subtotal,
    total,
  } = model;
  const quote = sale?.isQuotation || sale?.status === "QUOTATION";
  const draft = !sale || (sale.status === "QUOTATION" && !quotationExpired(sale));

  return (
    <aside className="app-card pos-ticket" id="pos-ticket" tabIndex={-1}>
      <div className="ticket-head">
        <div>
          <p className="eyebrow">{sale?.status === "PENDING" ? "Cobro" : sale?.status === "PAID" ? "Operación finalizada" : "Ticket"}</p>
          <h2>{sale ? `${quote ? "Cotización" : "Venta"} N.º ${sale.saleNumber}` : "Nueva venta"}</h2>
        </div>
        {sale && <span className="status-chip">{operationLabel(sale)}</span>}
      </div>
      {quote && <button className="text-button pos-open-quote" type="button" disabled={pending} onClick={() => onQuotation(sale.id)}>Ver cotización guardada</button>}
      {!sale && (model.hasPausedTicket || (lines.length > 0)) && <div className="pos-ticket-links">
        {lines.length > 0 && <button className="text-button" disabled={pending} type="button" onClick={model.pauseTicket}>Pausar ticket</button>}
        {model.hasPausedTicket && <button className="text-button" disabled={pending} type="button" onClick={model.resumeTicket}>Recuperar ticket pausado</button>}
      </div>}
      <div className="ticket-lines">
        {lines.length === 0 ? (
          <div className="ticket-empty">
            <p>Agrega productos para comenzar.</p>
          </div>
        ) : (
          lines.map((line) => (
            <div className="ticket-line" key={line.id}>
              <div>
                <strong>{line.name}</strong>
                <small>{money.format(line.unitPriceCents)} c/u</small>
                {canEdit && <button className="text-button" aria-label={`Quitar ${line.name}`} onClick={() => quantity(line.id, 0)} type="button">Quitar</button>}
                {lensMountLabel(line, lines) && (
                  <small className="ticket-line-mount">
                    {lensMountLabel(line, lines)}
                  </small>
                )}
              </div>
              <div className="quantity">
                <button
                  aria-label={`Restar una unidad de ${line.name}`}
                  disabled={!canEdit}
                  onClick={() => quantity(line.id, line.quantity - 1)}
                  type="button"
                >
                  −
                </button>
                <span>{line.quantity}</span>
                <button
                  aria-label={`Agregar ${line.name}`}
                  disabled={!canEdit}
                  onClick={() => quantity(line.id, line.quantity + 1)}
                  type="button"
                >
                  +
                </button>
              </div>
              <b>{money.format(line.unitPriceCents * line.quantity)}</b>
            </div>
          ))
        )}
        {opticalAdditions.map((addition, index) => (
          <div
            className="ticket-line ticket-line--addition"
            key={`${addition.name}-${index}`}
          >
            <div>
              <strong>{addition.name}</strong>
              <small>Adicional óptico histórico</small>
            </div>
            <span className="addition-quantity">{addition.quantity}</span>
            <b>{money.format(addition.unitPriceCents * addition.quantity)}</b>
          </div>
        ))}
      </div>
      {draft ? <PosPrescriptionPanel model={model} />
        : sale.prescription ? <p>Receta interna vinculada · Versión {sale.prescription.version}</p>
          : sale.externalPrescription && <p>Receta externa vinculada.</p>}
      {draft && lines.length > 0 && <details className="pos-discount" open={Number(discountCents) > 0 || undefined}>
        <summary>Descuento</summary>
        <div className="discount-box">
        <label className="field">
          <span>Descuento manual (CLP)</span>
          <input
            disabled={!canEdit}
            min="0"
            onChange={(event) => {
              setDiscountCents(event.target.value);
              setDiscountAuthorization(null);
            }}
            type="number"
            value={discountCents}
          />
        </label>
        {Number(discountCents) > 0 && canEdit && (
          <>
            <label className="field">
              <span>Motivo obligatorio</span>
              <input
                maxLength="300"
                onChange={(event) => {
                  setDiscountReason(event.target.value);
                  setDiscountAuthorization(null);
                }}
                placeholder="Ej.: convenio autorizado"
                value={discountReason}
              />
            </label>
            {model.quotationUnchanged ? <p className="inline-success">Descuento autorizado de esta cotización. Si editas el ticket se solicitará una nueva aprobación.</p> : discountAuthorization ? (
              <p className="inline-success" role="status">
                Descuento autorizado temporalmente hasta{" "}
                {new Date(discountAuthorization.expiresAt).toLocaleTimeString(
                  "es-CL",
                  { hour: "2-digit", minute: "2-digit" },
                )}
                .
              </p>
            ) : discountReason.trim() ? (
              <>
                <p>Pendiente de aprobación comercial.</p>
                <DiscountAuthorizationPanel
                  amountCents={Number(discountCents)}
                  branchId={model.branchId}
                  onAuthorized={setDiscountAuthorization}
                  reason={discountReason}
                />
              </>
            ) : (
              <small>
                Indica el motivo antes de solicitar la autorización puntual.
              </small>
            )}
          </>
        )}
        </div>
      </details>}
      <dl className="ticket-totals">
        <div>
          <dt>Subtotal</dt>
          <dd>{money.format(subtotal)}</dd>
        </div>
        {Number(discountCents) > 0 && (
          <div className="discount-row">
            <dt>Descuento</dt>
            <dd>− {money.format(Number(discountCents))}</dd>
          </div>
        )}
        <div>
          <dt>Total</dt>
          <dd>{money.format(total)}</dd>
        </div>
      </dl>
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="inline-success" role="status">
          {notice}
        </p>
      )}
      {pending && <p className="pos-progress" role="status">Procesando operación…</p>}
      {draft && (
        <div className="ticket-operation-actions">
          <button
            className="app-button app-button--primary ticket-action"
            disabled={pending || !canSell || draftIncomplete || Boolean(checkoutBlockedReason)}
            onClick={() => saveOperation("SALE")}
            type="button"
          >
            {sale ? "Confirmar y cobrar" : "Continuar al cobro"}
          </button>
          <button
            className="app-button app-button--soft ticket-action"
            disabled={pending || !canSell || !model.branchId || draftIncomplete}
            onClick={() => saveOperation("QUOTATION")}
            type="button"
          >
            {sale ? "Guardar cotización" : "Crear cotización"}
          </button>
        </div>
      )}
      {draft && lines.length > 0 && checkoutBlockedReason && (
        <p className="prescription-hint">{checkoutBlockedReason}</p>
      )}
      <PosPaymentPanel key={`${sale?.id}:${sale?.paidCents}`} model={model} />
    </aside>
  );
}
