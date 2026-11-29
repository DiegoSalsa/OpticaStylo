"use client";

import { useEffect, useRef, useState } from "react";

export async function inventoryRequest(url, { body, requestKey, signal } = {}) {
  const response = await fetch(url, {
    method: body ? "POST" : "GET",
    cache: "no-store",
    signal,
    ...(body ? {
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json", ...(requestKey ? { "X-Idempotency-Key": requestKey } : {}) },
    } : {}),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload?.success) {
    const error = new Error(payload?.error?.message ?? "No fue posible confirmar la solicitud de inventario.");
    error.status = response.ok ? 502 : response.status;
    error.code = payload?.error?.code;
    throw error;
  }
  return payload.data;
}

export function useInventoryRead(url, revision) {
  const [result, setResult] = useState(null);
  const key = url ? url + ":" + revision : null;
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    inventoryRequest(url, { signal: controller.signal }).then((data) => {
      if (!controller.signal.aborted) setResult({ key, data });
    }).catch((error) => {
      if (!controller.signal.aborted) setResult({ key, error: error.message });
    });
    return () => controller.abort();
  }, [key, url]);

  const current = key && result?.key === key ? result : null;
  return { data: current?.data, error: current?.error, loading: Boolean(url && !current) };
}

export function useInventorySearch(query, appliedSearch, setFilters) {
  const search = query.trim();
  const searching = search !== (appliedSearch ?? "");
  useEffect(() => {
    if (!searching) return;
    const timeout = setTimeout(() => setFilters({ search }), 325);
    return () => clearTimeout(timeout);
  }, [search, searching, setFilters]);
  return searching;
}

export function useInventoryMutation(onApplied) {
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const keys = useRef(new Map());

  async function mutate(path, body) {
    if (pending.current) return null;
    pending.current = true;
    setBusy(true);
    const identity = path + ":" + JSON.stringify(body);
    if (!keys.current.has(identity)) keys.current.set(identity, crypto.randomUUID());
    try {
      const data = await inventoryRequest(path, { body, requestKey: keys.current.get(identity) });
      const uncertain = data.results?.some((row) => row.code === "RETRY_REQUIRED") ?? false;
      if (!uncertain) keys.current.delete(identity);
      if (!data.results || data.results.some((row) => row.success)) onApplied();
      return { data, uncertain };
    } catch (error) {
      const uncertain = error.status == null || error.status >= 500;
      if (!uncertain) keys.current.delete(identity);
      return { error, uncertain };
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return { busy, mutate };
}
