"use client";

import { useEffect, useRef, useState } from "react";
import { readResponse } from "@/components/internal/internal-shell";
import { QUOTATION_STATES, quotationState } from "@/utils/quotation-data";
import { formatOperationDate } from "./pos-operation-list";
import { lensMountLabel, MONEY_FORMATTER } from "./pos-form-model";

const EMAIL_STATUS = {
  PENDING: "En cola", PROCESSING: "En proceso", SENT: "Aceptado por el proveedor",
  TEST_SENT: "Enviado al buzón de prueba", SIMULATED: "Envío simulado",
  DELIVERED: "Entregado", FAILED: "Error temporal · reintento programado",
  DEAD_LETTER: "Falló · requiere revisión", BOUNCED: "Rebotado",
  COMPLAINED: "Marcado como correo no deseado", SUPPRESSED: "Envío omitido",
};
const SKIP_REASON = {
  QUOTATION_VERSION_CHANGED: "La cotización cambió antes de enviarse.",
  QUOTATION_EXPIRED: "La cotización venció antes de enviarse.",
  QUOTATION_APPROVAL_REQUIRED: "El descuento requiere autorización.",
};
const dateTime = new Intl.DateTimeFormat("es-CL", { dateStyle: "short", timeStyle: "short", timeZone: "America/Santiago" });

export default function QuotationDetail({ id, initialAction, canManage, onClose, onEdit, onChanged }) {
  const dialog = useRef(null);
  const busy = useRef(false);
  const [sale, setSale] = useState(null);
  const [mail, setMail] = useState(null);
  const [mailError, setMailError] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);
  const [action, setAction] = useState(initialAction);
  const [revision, setRevision] = useState(0);
  const endpoint = `/api/sales/${id}`;
  const emailEndpoint = `${endpoint}/quotation/email`;
  const pdf = `${endpoint}/quotation/pdf`;

  useEffect(() => { dialog.current.showModal(); }, []);
  useEffect(() => {
    const controller = new AbortController();
    const options = { cache: "no-store", signal: controller.signal };
    fetch(endpoint, options).then(readResponse).then((value) => {
      if (!controller.signal.aborted) setSale(value);
    }).catch((failure) => { if (!controller.signal.aborted) setError(failure.message); });
    fetch(emailEndpoint, options).then(readResponse).then((value) => {
      if (!controller.signal.aborted) { setMail(value); setMailError(""); }
    }).catch((failure) => { if (!controller.signal.aborted) setMailError(failure.message); });
    return () => controller.abort();
  }, [endpoint, emailEndpoint, revision]);

  const state = sale && quotationState(sale);
  const canEdit = canManage && ["current", "approval"].includes(state);
  const canSend = canManage && state === "current";
  const canCancel = canManage && state && state !== "cancelled";

  async function submit(event, operation) {
    event.preventDefault();
    if (busy.current) return;
    const values = new FormData(event.currentTarget);
    const sending = operation === "email";
    const body = sending ? { email: values.get("email"), version: sale.updatedAt }
      : { cancellationReason: values.get("reason"), status: "CANCELLED" };
    busy.current = true;
    setPending(true);
    setError("");
    setNotice("");
    try {
      const result = await readResponse(await fetch(sending ? emailEndpoint : `${endpoint}/status`, {
        body: JSON.stringify(body), headers: { "Content-Type": "application/json" }, method: sending ? "POST" : "PATCH",
      }));
      if (sending) {
        setMail((current) => ({ ...current, history: [result, ...current.history.filter((row) => row.id !== result.id)].slice(0, 10) }));
        setNotice(`${result.recipientEmail} · ${EMAIL_STATUS[result.status] ?? result.status}.`);
      } else {
        setSale(result);
        onChanged(result);
        setNotice("Cotización cancelada.");
      }
      setAction(null);
    } catch (failure) {
      setError(failure.message);
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  return <dialog className="pos-quote-dialog" ref={dialog} aria-labelledby="pos-quote-heading" onClose={onClose}
    onCancel={(event) => { if (pending) event.preventDefault(); }}>
    <header>
      <div><h2 id="pos-quote-heading">{sale ? `Cotización N.º ${sale.saleNumber}` : "Cotización"}</h2>
        {state && <span className="pos-state" data-state={state}>{QUOTATION_STATES[state]}</span>}
      </div>
      <button className="app-button app-button--soft" type="button" disabled={pending} onClick={() => dialog.current.close()}>Cerrar</button>
    </header>
    {error && <p className="inline-error" role="alert">{error}</p>}
    {notice && <p className="inline-success" role="status">{notice}</p>}
    {!sale ? (error ? <button className="app-button" type="button" onClick={() => { setError(""); setRevision((value) => value + 1); }}>Reintentar</button>
      : <p role="status">Cargando cotización…</p>) : !state ? <p>Esta operación ya no es una cotización.</p> : <>
      <dl className="pos-quote-meta">
        <div><dt>Cliente</dt><dd>{[sale.customer?.firstNames, sale.customer?.lastNames].filter(Boolean).join(" ") || "Sin cliente registrado"}</dd></div>
        <div><dt>Sucursal</dt><dd>{sale.branch?.name ?? "Sin sucursal registrada"}</dd></div>
        <div><dt>Fecha de emisión</dt><dd>{formatOperationDate(sale.createdAt)}</dd></div>
        <div><dt>Vigencia</dt><dd>{formatOperationDate(sale.quotationValidUntil)}</dd></div>
      </dl>
      {sale.cancellationReason && <p>Motivo de cancelación · {sale.cancellationReason}</p>}
      <div className="pos-quote-actions">
        <a className="app-button app-button--soft" href={pdf} target="_blank" rel="noreferrer">Imprimir</a>
        <a className="app-button app-button--soft" href={`${pdf}?download=1`}>Descargar PDF</a>
        {canSend && <button className="app-button app-button--soft" type="button" disabled={pending} onClick={() => setAction("email")}>Enviar por correo</button>}
        {canEdit && <button className="app-button app-button--primary" type="button" disabled={pending} onClick={async () => {
          setError("");
          setPending(true);
          const opened = await onEdit(id);
          if (opened) dialog.current?.close();
          else {
            if (opened === false) setError("No se pudo abrir el ticket para edición. Intenta de nuevo.");
            setPending(false);
          }
        }}>{state === "current" ? "Editar o convertir en venta" : "Editar cotización"}</button>}
        {canCancel && <button className="text-button" type="button" disabled={pending} onClick={() => setAction("cancel")}>Cancelar cotización</button>}
      </div>
      {action === "email" && canSend && <form className="pos-quote-form" onSubmit={(event) => submit(event, "email")}>
        <h3>Enviar cotización N.º {sale.saleNumber}</h3>
        {mailError && <p className="inline-error" role="alert">{mailError}</p>}
        {mail ? <p>{mail.available ? "Se encolará un correo con el PDF adjunto." : "El envío está deshabilitado. Puedes descargar el PDF."}</p>
          : !mailError && <p role="status">Consultando disponibilidad de correo…</p>}
        <label className="field">Correo del destinatario<input autoComplete="email" defaultValue={sale.customer?.email ?? ""} name="email" type="email" required maxLength={254} /></label>
        <div className="pos-quote-actions"><button className="app-button app-button--primary" disabled={pending || !mail?.available}>{pending ? "Encolando…" : "Confirmar envío"}</button>
          <button className="text-button" type="button" disabled={pending} onClick={() => setAction(null)}>Volver al detalle</button></div>
      </form>}
      {action === "cancel" && canCancel && <form className="pos-quote-form" onSubmit={(event) => submit(event, "cancel")}>
        <h3>Cancelar cotización N.º {sale.saleNumber}</h3>
        <label className="field">Motivo de cancelación<textarea name="reason" required maxLength={500} /></label>
        <div className="pos-quote-actions"><button className="app-button app-button--primary" disabled={pending}>{pending ? "Cancelando…" : "Confirmar cancelación"}</button>
          <button className="text-button" type="button" disabled={pending} onClick={() => setAction(null)}>Volver al detalle</button></div>
      </form>}
      <section aria-labelledby="pos-quote-items"><h3 id="pos-quote-items">Detalle comercial</h3>
        <ul className="pos-quote-lines">{[...sale.items, ...sale.opticalAdditions].map((item) => <li key={item.id}>
          <div><strong>{item.name}</strong><small>{[item.sku && `SKU ${item.sku}`, item.description,
            lensMountLabel(item, sale.items.map((line) => ({ ...line, id: line.productId })))].filter(Boolean).join(" · ")}</small></div>
          <span>{item.quantity} × {MONEY_FORMATTER.format(item.unitPriceCents)}</span><b>{MONEY_FORMATTER.format(item.lineTotalCents)}</b>
        </li>)}</ul>
        <dl className="ticket-totals">
          <div><dt>Subtotal</dt><dd>{MONEY_FORMATTER.format(sale.subtotalCents)}</dd></div>
          {sale.shippingFeeCents > 0 && <div><dt>Despacho</dt><dd>{MONEY_FORMATTER.format(sale.shippingFeeCents)}</dd></div>}
          {sale.discount && <div><dt>{sale.discount.authorizedBy ? "Descuento autorizado" : "Descuento pendiente de autorización"}</dt><dd>− {MONEY_FORMATTER.format(sale.discount.amountCents)}</dd></div>}
          <div><dt>Total cotizado</dt><dd>{MONEY_FORMATTER.format(sale.totalCents)}</dd></div>
        </dl>
      </section>
      {mail?.history.length > 0 && <section aria-labelledby="pos-quote-mail-history">
        <div className="pos-quote-actions"><h3 id="pos-quote-mail-history">Historial de envíos</h3><button className="text-button" type="button" onClick={() => setRevision((value) => value + 1)}>Actualizar</button></div>
        <ul className="pos-quote-lines">{mail.history.map((entry) => <li key={entry.id}>
          <div><strong>{entry.recipientEmail}</strong><small>Solicitado {dateTime.format(new Date(entry.createdAt))}{entry.sentAt && ` · Enviado ${dateTime.format(new Date(entry.sentAt))}`}</small>
            <small>{entry.version !== sale.updatedAt && "Versión anterior. "}{entry.lastError ?? SKIP_REASON[entry.skipReason]}</small></div>
          <span>{EMAIL_STATUS[entry.status] ?? entry.status}</span>
        </li>)}</ul>
      </section>}
    </>}
  </dialog>;
}
