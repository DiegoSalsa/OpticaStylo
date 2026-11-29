"use client";

import { pageNumbers, visibleRange } from "../../utils/pagination.js";
import "./pagination.css";

export default function Pagination({ above = false, disabled = false, label = "registros", items, page, pageSize, total, totalPages, status, error, setPage, reload }) {
  const { first, last } = visibleRange({ items, page, pageSize, total });
  const pages = pageNumbers(page, totalPages);
  const busy = disabled || status !== "ready";
  return <div className={above ? "pagination pagination--above" : "pagination"} aria-busy={status === "loading"}>
    <div className="pagination-summary">
      <p role="status">{status === "loading" ? `Cargando ${label}…` : status === "error" ? "Listado no disponible" : `Mostrando ${first}–${last} de ${total}`}</p>
      {status === "ready" && <small>Página {totalPages ? page : 0} de {totalPages}</small>}
    </div>
    {status === "error" && <div className="inline-error" role="alert">{error} <button className="app-button" onClick={reload} type="button">Reintentar</button></div>}
    <nav aria-label={`Paginación de ${label}`}>
      <button disabled={busy || page <= 1} onClick={() => setPage(page - 1)} type="button">Anterior</button>
      {pages[0] > 1 && <><button disabled={busy} onClick={() => setPage(1)} type="button" aria-label="Página 1">1</button>{pages[0] > 2 && <span aria-hidden="true">…</span>}</>}
      {pages.map((number) => <button aria-current={number === page ? "page" : undefined} aria-label={`Página ${number}`} disabled={busy} key={number} onClick={() => setPage(number)} type="button">{number}</button>)}
      {pages.at(-1) < totalPages && <>{pages.at(-1) < totalPages - 1 && <span aria-hidden="true">…</span>}<button disabled={busy} onClick={() => setPage(totalPages)} type="button" aria-label={`Página ${totalPages}`}>{totalPages}</button></>}
      <button disabled={busy || page >= totalPages} onClick={() => setPage(page + 1)} type="button">Siguiente</button>
    </nav>
  </div>;
}
