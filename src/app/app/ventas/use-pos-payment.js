"use client";

import { useRef, useState } from "react";
import { readResponse } from "@/components/internal/internal-shell";

export default function usePosPayment({ actor, sale, setSale, customer, cashRegister, busyRef, setPending, setError, setNotice, setReceipt, refreshStock, createRequestKey, money }) {
  const [attempt, setAttempt] = useState(null);
  const attemptRef = useRef(null);

  function remember(value, saleId) {
    const key = `stylo.pos.payment:${actor.userId}:${saleId}`;
    try {
      if (value) sessionStorage.setItem(key, value.key);
      else sessionStorage.removeItem(key);
    } catch {
      // The current tab can still retry with the key held in memory.
    }
    attemptRef.current = value;
    setAttempt(value);
  }

  function restore(saleId) {
    let key;
    try {
      key = sessionStorage.getItem(`stylo.pos.payment:${actor.userId}:${saleId}`);
    } catch {}
    const value = key ? { key, saleId, verifyFirst: true } : null;
    attemptRef.current = value;
    setAttempt(value);
    return value;
  }

  async function issueReceipt(saleId, paymentId, email) {
    const receipt = await readResponse(await fetch(`/api/sales/${saleId}/receipt`, {
      body: JSON.stringify({ email, paymentId }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
      signal: AbortSignal.timeout(20_000),
    }));
    setReceipt(receipt);
    setSale((current) => current?.id === saleId ? {
      ...current,
      receipt,
      payments: current.payments.map((payment) => payment.id === paymentId ? { ...payment, receipt } : payment),
    } : current);
    return receipt;
  }

  async function acceptPayment(updated, ids, email) {
    setSale(updated);
    remember(null, updated.id);
    refreshStock();
    const amount = updated.payments.filter((payment) => ids.includes(payment.id)).reduce((sum, payment) => sum + payment.amountCents, 0);
    setNotice(updated.balanceCents === 0
      ? `Cobro confirmado por ${money.format(amount)}. Venta pagada.`
      : `Abono confirmado por ${money.format(amount)}. Pagado acumulado: ${money.format(updated.paidCents)}. Saldo: ${money.format(updated.balanceCents)}.`);

    const missing = updated.payments.filter((payment) => ids.includes(payment.id) && !payment.receipt);
    let receiptFailed = false;
    for (const payment of missing) {
      try {
        await issueReceipt(updated.id, payment.id, email);
      } catch {
        receiptFailed = true;
      }
    }
    if (receiptFailed) {
      setError("El cobro quedó registrado. Reintenta únicamente la emisión de los comprobantes pendientes.");
    }
  }

  async function verify(value) {
    const result = await readResponse(await fetch(`/api/sales/${value.saleId}/payments`, {
      cache: "no-store",
      headers: { "X-Idempotency-Key": value.key },
      signal: AbortSignal.timeout(20_000),
    }));
    setSale(result.sale);
    if (result.paymentIds.length) {
      await acceptPayment(result.sale, result.paymentIds, value.email ?? null);
      return "confirmed";
    }
    if (result.sale.status !== "PENDING") {
      remember(null, value.saleId);
      return "closed";
    }
    return "absent";
  }

  async function recoverPaymentSale(saleId) {
    const value = restore(saleId);
    if (!value) return;
    try {
      if (await verify(value) === "absent") {
        remember({ ...value, verifyFirst: false }, value.saleId);
        setNotice("El servidor aún no confirma ese cobro. Si corresponde, reingresa sus datos para intentar la misma operación.");
      }
    } catch {
      setError("No se pudo verificar el cobro anterior. Verifica su estado antes de continuar.");
    }
  }

  async function send(value) {
    let status = 0;
    let message;
    try {
      const response = await fetch(`/api/sales/${value.saleId}/payments`, {
        body: JSON.stringify(value.body),
        headers: { "Content-Type": "application/json", "X-Idempotency-Key": value.key },
        method: "POST",
        signal: AbortSignal.timeout(20_000),
      });
      status = response.status;
      const updated = await readResponse(response);
      if (updated.registeredPaymentIds?.length) {
        await acceptPayment(updated, updated.registeredPaymentIds, value.email);
        return;
      }
    } catch (failure) {
      message = failure.message;
    }

    try {
      const outcome = await verify(value);
      if (outcome === "confirmed") return;
      if (outcome === "closed" || (status >= 400 && status < 500 && status !== 408 && status !== 429)) {
        remember(null, value.saleId);
        setError(message || "La venta cambió. Revisa su estado actualizado.");
        return;
      }
    } catch {}
    remember({ ...value, verifyFirst: true }, value.saleId);
    setError("No se pudo confirmar el cobro. Verifica su estado antes de repetir la operación.");
  }

  async function registerPayment(payments, email) {
    if (busyRef.current || sale?.status !== "PENDING" || cashRegister?.status !== "OPEN" || cashRegister.branchId !== sale.branchId) return;
    if (attemptRef.current?.verifyFirst) return;
    const value = {
      saleId: sale.id,
      key: attemptRef.current?.saleId === sale.id ? attemptRef.current.key : createRequestKey(),
      body: { payments, cashSessionId: cashRegister.id },
      email,
    };
    busyRef.current = true;
    setPending(true);
    setError("");
    setNotice("");
    remember(value, sale.id);
    try {
      await send(value);
    } finally {
      busyRef.current = false;
      setPending(false);
    }
  }

  async function verifyPayment() {
    const value = attemptRef.current;
    if (!value || busyRef.current) return;
    busyRef.current = true;
    setPending(true);
    setError("");
    try {
      const outcome = await verify(value);
      if (outcome === "absent") {
        remember({ ...value, verifyFirst: false }, value.saleId);
        setNotice(value.body
          ? "El servidor aún no confirma el cobro. Puedes reintentar la misma operación."
          : "El servidor aún no confirma el cobro. Reingresa los datos para intentar la misma operación.");
      } else if (outcome === "closed") {
        setNotice("Se recuperó el estado actualizado de la venta.");
      }
    } catch {
      setError("No se pudo verificar el cobro anterior. Vuelve a consultar su estado.");
    } finally {
      busyRef.current = false;
      setPending(false);
    }
  }

  async function retryPayment() {
    const value = attemptRef.current;
    if (!value?.body || value.verifyFirst || busyRef.current || sale?.status !== "PENDING") return;
    busyRef.current = true;
    setPending(true);
    setError("");
    setNotice("");
    try {
      if (await verify(value) === "absent") await send(value);
    } catch {
      remember({ ...value, verifyFirst: true }, value.saleId);
      setError("No se pudo verificar el cobro anterior.");
    } finally {
      busyRef.current = false;
      setPending(false);
    }
  }

  async function issueCurrentReceipt(paymentId = null) {
    if (!sale || busyRef.current) return;
    busyRef.current = true;
    setPending(true);
    setError("");
    try {
      await issueReceipt(sale.id, paymentId, customer?.email ?? null);
      setNotice("Comprobante emitido.");
    } catch (failure) {
      setError(`El pago sigue registrado. No se pudo emitir el comprobante: ${failure.message}`);
    } finally {
      busyRef.current = false;
      setPending(false);
    }
  }

  return { attempt, registerPayment, recoverPaymentSale, retryPayment, verifyPayment, issueCurrentReceipt };
}
