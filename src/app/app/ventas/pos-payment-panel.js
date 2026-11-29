"use client";

import { useState } from "react";
import { PAYMENT_METHODS } from "./pos-form-model";

const newPart = (method) => ({ method, amount: "", received: "", reference: "" });
const methodLabel = (method) => PAYMENT_METHODS.find(([id]) => id === method)?.[1] ?? method;

export default function PosPaymentPanel({ model }) {
  const { sale, money, pending, cashRegister, registerPayment, receipt, reset, customer,
    issueCurrentReceipt, paymentAttempt, verifyPayment, retryPayment, canPay, canReadSales } = model;
  const [parts, setParts] = useState(() => [newPart("CASH")]);
  const [partial, setPartial] = useState(false);
  const [partialAmount, setPartialAmount] = useState("");
  const [review, setReview] = useState(null);

  if (!sale || !["PENDING", "PAID", "IN_PREPARATION", "READY", "DELIVERED"].includes(sale.status)) return null;

  const balance = sale.balanceCents;
  const target = partial ? Number(partialAmount) : balance;
  const fixed = parts.slice(0, -1).reduce((sum, part) => sum + Number(part.amount), 0);
  const amounts = parts.map((part, index) => index === parts.length - 1 ? target - fixed : Number(part.amount));
  const validSession = cashRegister?.status === "OPEN" && cashRegister.branchId === sale.branchId;
  const valid = Number.isSafeInteger(target) && target > 0 && target <= balance && (!partial || target < balance)
    && amounts.every((amount) => Number.isSafeInteger(amount) && amount > 0)
    && parts.every((part, index) => part.method === "CASH"
      ? Number.isSafeInteger(Number(part.received)) && Number(part.received) >= amounts[index] && Number(part.received) <= 1_000_000_000
      : part.reference.trim().length > 0);
  const patch = (index, field, value) => setParts((rows) => rows.map((row, position) => position === index ? { ...row, [field]: value } : row));

  function addMethod() {
    const next = PAYMENT_METHODS.find(([method]) => !parts.some((part) => part.method === method));
    if (!next || target - fixed < 2) return;
    setParts([...parts.slice(0, -1), { ...parts.at(-1), amount: String(Math.ceil((target - fixed) / 2)) }, newPart(next[0])]);
  }

  function reviewPayment(event) {
    event.preventDefault();
    if (!valid || !validSession || pending) return;
    const email = new FormData(event.currentTarget).get("email")?.trim() || null;
    setReview({ email, sessionId: cashRegister.id, payments: parts.map((part, index) => ({
      paymentMethod: part.method,
      amountCents: amounts[index],
      cashReceivedCents: part.method === "CASH" ? Number(part.received) : null,
      reference: part.method === "CASH" ? null : part.reference.trim(),
    })) });
  }

  return <>
    {sale.payments.length > 0 && (
      <section className="payment-history" aria-labelledby="payment-history-title">
        <h3 id="payment-history-title">Pagos recibidos</h3>
        <p>Pagado acumulado <strong>{money.format(sale.paidCents)}</strong> · Saldo pendiente {money.format(balance)}</p>
        <ul>{sale.payments.map((payment) => (
          <li key={payment.id}>
            <span>
              <strong>{methodLabel(payment.paymentMethod)}</strong>
              <small>{money.format(payment.amountCents)}{payment.reference && ` · ${payment.reference}`}</small>
              {payment.cashReceivedCents !== null && <small>Recibido {money.format(payment.cashReceivedCents)} · Vuelto {money.format(payment.changeCents)}</small>}
            </span>
            {payment.receipt ? <a href={`/api/sales/${sale.id}/receipt/print?receiptId=${payment.receipt.id}`} rel="noreferrer" target="_blank">Comprobante N.º {payment.receipt.receiptNumber}</a>
              : canReadSales && <button className="text-button" disabled={pending} type="button" onClick={() => issueCurrentReceipt(payment.id)}>Emitir comprobante del pago</button>}
          </li>
        ))}</ul>
      </section>
    )}
    {paymentAttempt?.verifyFirst && <button className="app-button app-button--primary" type="button" disabled={pending} onClick={verifyPayment}>Verificar cobro</button>}
    {paymentAttempt?.body && !paymentAttempt.verifyFirst && !pending && <button className="app-button app-button--primary" type="button" onClick={retryPayment}>Reintentar el mismo cobro</button>}
    {sale.status === "PENDING" && canPay && !paymentAttempt?.verifyFirst && !paymentAttempt?.body && (
      <form className="payment-form" onSubmit={reviewPayment}>
        <h3>Cobrar venta · Saldo {money.format(balance)}</h3>
        <p>{validSession ? `${cashRegister.terminal.name} · ${cashRegister.openedBy.name}` : "Abre o selecciona una caja de la sucursal antes de cobrar."}</p>
        <div hidden={Boolean(review)}>
          <fieldset disabled={pending}>
            <legend>Tipo de cobro</legend>
            <label><input type="radio" name="payment-mode" checked={!partial} onChange={() => setPartial(false)} /> Cobro completo</label>
            <label><input type="radio" name="payment-mode" checked={partial} onChange={() => setPartial(true)} disabled={balance < 2} /> Abono parcial</label>
            {partial && <label className="field">Importe del abono <input type="number" min={1} max={balance - 1} required value={partialAmount} onChange={(event) => setPartialAmount(event.target.value)} /></label>}
          </fieldset>
          {parts.map((part, index) => {
            const last = index === parts.length - 1;
            const amount = amounts[index];
            const maximum = Math.max(1, target - fixed + amount - 1);
            return <fieldset className="payment-part" key={index} disabled={pending}>
              <legend>Pago {index + 1}</legend>
              <label className="field"><span>Medio de pago {index + 1}</span><select value={part.method} onChange={(event) => patch(index, "method", event.target.value)}>
                {PAYMENT_METHODS.map(([method, label]) => <option key={method} value={method} disabled={parts.some((row, position) => position !== index && row.method === method)}>{label}</option>)}
              </select></label>
              <label className="field"><span>Importe del pago {index + 1}</span>
                <input aria-label={`Importe del pago ${index + 1}`} type="number" min={1} max={last ? Math.max(1, target) : maximum}
                  required={!last} readOnly={last} value={last ? Math.max(0, amount) : part.amount} onChange={(event) => patch(index, "amount", event.target.value)} />
                {last && parts.length > 1 && <small>Saldo distribuido automáticamente.</small>}
              </label>
              {part.method === "CASH" ? <label className="field">
                <span>Efectivo recibido {index + 1}</span><input aria-label={`Efectivo recibido ${index + 1}`} type="number" min={Math.max(1, amount)} max={1000000000} required value={part.received} onChange={(event) => patch(index, "received", event.target.value)} />
                <small>Vuelto {money.format(Math.max(0, Number(part.received) - Math.max(0, amount)))}</small>
              </label> : <label className="field">
                <span>Referencia o folio {index + 1}</span><input aria-label={`Referencia o folio ${index + 1}`} maxLength={200} required value={part.reference} onChange={(event) => patch(index, "reference", event.target.value)} />
                <small>Verifica el pago en el terminal o banco antes de registrarlo.</small>
              </label>}
              {parts.length > 1 && <button className="text-button" type="button" onClick={() => setParts(parts.filter((_, position) => position !== index))}>Quitar medio {index + 1}</button>}
            </fieldset>;
          })}
          {parts.length < PAYMENT_METHODS.length && <button className="app-button app-button--soft" disabled={pending || target - fixed < 2} type="button" onClick={addMethod}>Dividir pago / agregar medio</button>}
          <p>Total a registrar <strong>{money.format(Math.max(0, target))}</strong> · Saldo posterior {money.format(Math.max(0, balance - target))}</p>
          <label className="field"><span>Correo del comprobante (opcional)</span><input type="email" name="email" defaultValue={customer?.email ?? ""} /></label>
          <button className="app-button app-button--primary" disabled={pending || !validSession || !valid}>Revisar cobro</button>
          <small>Mercado Pago presencial requiere configurar la cuenta y el punto de cobro.</small>
        </div>
        {review && <section aria-label="Revisión del cobro">
          <h4>{partial ? "Confirmar abono" : "Confirmar cobro completo"}</h4>
          <ul>{review.payments.map((payment) => <li key={payment.paymentMethod}>
            {methodLabel(payment.paymentMethod)} · {money.format(payment.amountCents)}
            {payment.paymentMethod === "CASH" ? ` · Recibido ${money.format(payment.cashReceivedCents)} · Vuelto ${money.format(payment.cashReceivedCents - payment.amountCents)}` : ` · Folio ${payment.reference}`}
          </li>)}</ul>
          <p>Se registrarán {money.format(target)}. Saldo posterior {money.format(balance - target)}.</p>
          <button className="text-button" type="button" onClick={() => setReview(null)}>Editar cobro</button>
          <button className="app-button app-button--primary" type="button" disabled={pending || !validSession || review.sessionId !== cashRegister?.id} onClick={() => registerPayment(review.payments, review.email)}>Confirmar cobro</button>
        </section>}
      </form>
    )}
    {receipt && <div className="receipt-result">
      <span className="status-chip">Comprobante N.º {receipt.receiptNumber}</span>
      <small>Comprobante comercial interno · {receipt.emailStatus === "SENT" ? `Enviado a ${receipt.emailedTo}` : receipt.emailStatus === "DISABLED" ? "Correo deshabilitado" : "Consulta el estado del correo"}.</small>
      <a className="app-button app-button--soft" href={`/api/sales/${sale.id}/receipt/print?receiptId=${receipt.id}`} target="_blank" rel="noreferrer">Abrir comprobante</a>
    </div>}
    {sale.status === "PAID" && <div className="completed-actions">
      <p className="inline-success">Venta pagada. Existencias descontadas de {sale.branch?.name}.</p>
      {canReadSales && <button className="app-button app-button--soft" disabled={pending} type="button" onClick={() => issueCurrentReceipt()}>Emitir comprobante final</button>}
      <button className="app-button app-button--primary" disabled={pending} type="button" onClick={reset}>Finalizar y crear otra venta</button>
    </div>}
  </>;
}
