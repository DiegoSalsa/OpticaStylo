"use client";

import { useEffect, useState } from "react";

import { readResponse } from "@/components/internal/internal-shell";

export default function useResourceSearch(endpoint, search, extraParams = "", enabled = true) {
  const [state, setState] = useState(null);
  const key = JSON.stringify([endpoint, extraParams, search]);

  useEffect(() => {
    if(!enabled)return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const query = new URLSearchParams(extraParams);
      if (!query.has("pageSize")) query.set("pageSize", "12");
      query.set("search", search);
      fetch(`${endpoint}?${query}`, { cache: "no-store", signal: controller.signal })
        .then(readResponse)
        .then((data) => { if (!controller.signal.aborted) setState({ key, error: "", items: data.items, loading: false }); })
        .catch((error) => {
          if (!controller.signal.aborted) {
            setState({ key, error: error.message, items: [], loading: false });
          }
        });
    }, 220);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [endpoint, extraParams, search, enabled, key]);

  return enabled && state?.key === key ? state : { error: "", items: [], loading: Boolean(enabled) };
}
