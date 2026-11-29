"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import {
  readResponse,
  useInternalActor,
} from "@/components/internal/internal-shell";
import PosInterface from "./pos-interface";
import {
  ADULT_BIRTH_DATE_CUTOFF,
  EMPTY_EXTERNAL_PRESCRIPTION,
  externalPrescriptionData,
  externalPrescriptionDraft,
  MONEY_FORMATTER,
  PRESCRIPTION_READER_IMAGE_TYPES,
  quotationExpired,
} from "./pos-form-model";
import useResourceSearch from "./use-resource-search";
import usePaginatedResource from "@/components/internal/use-paginated-resource";
import usePosPayment from "./use-pos-payment";
import { readLocalBranch, readLocalTicket, writeLocalBranch, writeLocalTicket } from "./pos-local-ticket";

const money = MONEY_FORMATTER;

function currentOperationId() {
  const params = new URLSearchParams(window.location.search);
  return params.get("saleId") ?? params.get("quotationId");
}

function rememberOperation(id) {
  const url = new URL(window.location.href);
  url.searchParams.delete("quotationId");
  if (id) url.searchParams.set("saleId", id);
  else url.searchParams.delete("saleId");
  window.history.replaceState(window.history.state, "", url);
}

async function readOperation(response) {
  if (response.status !== 409) return readResponse(response);
  const body = await response.json();
  const error = new Error(body.error?.message ?? "La operación cambió. Revisa el ticket.");
  error.code = body.error?.code;
  throw error;
}

export default function PosExperience() {
  const actor = useInternalActor();
  const [branches, setBranches] = useState([]);
  const [branchId, setBranchId] = useState("");
  const [stockRevision,setStockRevision]=useState(0);
  useEffect(() => {
    if (!actor?.permissions.includes("inventory.read")) return;
    const controller = new AbortController();
    fetch("/api/inventory/branches", { cache: "no-store", signal: controller.signal }).then(readResponse).then((rows) => { if (!controller.signal.aborted) {
      setBranches(rows);
      const localBranch = readLocalBranch(actor.userId);
      setBranchId((selected) => selected || rows.find((row) => row.id === localBranch)?.id || rows.find((row) => row.id === actor.activeBranchId)?.id || (rows.length === 1 ? rows[0].id : ""));
    } }).catch((error) => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [actor]);
  const [customerSearch, setCustomerSearch] = useState("");
  const [patientSearch, setPatientSearch] = useState("");
  const [productSearch, setProductSearch] = useState("");
  const [activeCategory, setActiveCategory] = useState("ALL");
  const [attachPrescription, setAttachPrescription] = useState(false);
  const [sale, setSale] = useState(null);
  const [scannedLens, setScannedLens] = useState(null);
  const branchParams = branchId ? new URLSearchParams({ branchId }).toString() : "";
  const editableSale = !sale || (sale.status === "QUOTATION" && !quotationExpired(sale));
  const customers = useResourceSearch("/api/customers", customerSearch, branchParams, Boolean(branchId && editableSale));
  const patients = useResourceSearch("/api/patients", patientSearch, branchParams, Boolean(branchId && attachPrescription && editableSale));
  const products = useResourceSearch(
    "/api/products",
    productSearch.trim(),
    `${branchParams}&isActive=true&stockRevision=${stockRevision}&${activeCategory === "ALL" ? "excludeCategory=PRESCRIPTION_LENS" : `category=${activeCategory}`}`,
    Boolean(branchId && editableSale),
  );
  const lensSearch = useResourceSearch(
    "/api/products",
    activeCategory === "PRESCRIPTION_LENS" ? productSearch.trim() : "",
    `${branchParams}&isActive=true&category=PRESCRIPTION_LENS&stockRevision=${stockRevision}`,
    Boolean(branchId && editableSale),
  );
  const lensOptions = scannedLens && !lensSearch.items.some((item) => item.id === scannedLens.id)
    ? { ...lensSearch, loading: false, items: [scannedLens, ...lensSearch.items] } : lensSearch;
  const [customer, setCustomer] = useState(null);
  const [patient, setPatient] = useState(null);
  const [lines, setLines] = useState([]);
  const ticketLines = useRef([]);
  function updateLines(value) {
    ticketLines.current = value;
    setLines(value);
  }
  const [selectedLensId, setSelectedLensId] = useState("");
  const [selectedLensMountId, setSelectedLensMountId] = useState("");
  const [opticalAdditions, setOpticalAdditions] = useState([]);
  const [discountCents, setDiscountCents] = useState(0);
  const [discountReason, setDiscountReason] = useState("");
  const [discountAuthorization, setDiscountAuthorization] = useState(null);
  const [prescriptionId, setPrescriptionId] = useState("");
  const [internalPrescriptions, setInternalPrescriptions] = useState([]);
  const [prescriptionLookup, setPrescriptionLookup] = useState({
    error: "",
    loading: false,
  });
  const [prescriptionMode, setPrescriptionMode] = useState("internal");
  const [externalPrescription, setExternalPrescription] = useState(
    EMPTY_EXTERNAL_PRESCRIPTION,
  );
  const [prescriptionFile, setPrescriptionFile] = useState(null);
  const [prescriptionReader, setPrescriptionReader] = useState({
    file: null,
    loading: false,
    result: null,
  });
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);
  const [newCustomer, setNewCustomer] = useState(false);
  const [newPatient, setNewPatient] = useState(false);
  const [patientBirthDate, setPatientBirthDate] = useState("");
  const [quotationQuery, setQuotationQuery] = useState("");
  const [showQuotations, setShowQuotations] = useState(false);
  const listParams = new URLSearchParams({ ...(branchId && { branchId }), ...(showQuotations === "SALES" ? { origin: "IN_STORE", view: "history" } : { status: "QUOTATION" }) });
  const quotationList = usePaginatedResource(`/api/sales?${listParams}`, {
    enabled: showQuotations && Boolean(actor?.permissions.includes("sales.read")),
    reloadKey: stockRevision,
  });
  const [receipt, setReceipt] = useState(null);
  const [historySaleId,setHistorySaleId]=useState(null);
  const [cashRegister, setCashRegister] = useState(null);
  const [cancelReason, setCancelReason] = useState("");
  const [externalPrescriptionId, setExternalPrescriptionId] = useState(null);
  const scannerRef = useRef(null);
  const scannerRequest = useRef(null);
  const busy = useRef(false);
  const requestKeys = useRef({ sale: null });
  const [readyScope, setReadyScope] = useState("");
  const [hasPausedTicket, setHasPausedTicket] = useState(false);
  const draftScope = actor?.userId && branchId ? `stylo.pos.ticket:${actor.userId}:${branchId}` : "";
  const refreshStock = () => setStockRevision((value) => value + 1);
  const payment = usePosPayment({ actor, sale, setSale, customer, cashRegister, busyRef: busy, setPending, setError,
    setNotice, setReceipt, refreshStock, createRequestKey, money });

  const draftSubtotal = useMemo(
    () =>
      [...lines, ...opticalAdditions].reduce(
        (sum, line) => sum + line.unitPriceCents * line.quantity,
        0,
      ),
    [lines, opticalAdditions],
  );
  const subtotal = editableSale ? draftSubtotal : sale.subtotalCents;
  const total = editableSale ? Math.max(0, subtotal - Number(discountCents || 0)) : sale.totalCents;
  const offersPrescriptionAttachment = lines.some(
    (line) => line.requiresPrescription,
  );
  const soldFrames = lines.filter((line) => line.category === "FRAME");
  const selectedLens = lensOptions.items.find(
    (item) => item.id === selectedLensId,
  );
  const canSell = actor?.permissions.includes("sales.create");
  const canPay = Boolean(actor?.permissions.includes("sales.payments_register"));
  const canEdit = editableSale && !pending;
  const sameTicket = sale?.status === "QUOTATION" && sale.branchId === branchId
    && (sale.customer?.id??null) === (customer?.id??null) && (sale.patient?.id??null) === (patient?.id??null)
    && (sale.discount?.amountCents??0) === Number(discountCents||0) && (sale.discount?.reason??"") === discountReason
    && (sale.prescription?.id??null) === (attachPrescription&&prescriptionMode==="internal"?prescriptionId||null:null)
    && (sale.externalPrescription?.id??null) === (attachPrescription&&prescriptionMode==="external"?externalPrescriptionId:null)
    && sale.items.length === lines.length && sale.items.every((item)=>lines.some((line)=>line.id===item.productId&&line.quantity===item.quantity&&line.unitPriceCents===item.unitPriceCents&&(line.mount?.source??null)===(item.mount?.source??null)&&(line.mount?.frameProductId??null)===(item.mount?.frameProductId??null)));
  const quotationUnchanged = sameTicket && (!sale.discount || Boolean(sale.discount.authorizedBy))
    && (!sale.cashSessionId || sale.cashSessionId === cashRegister?.id);
  const checkoutBlockedReason = !canSell
    ? "Tu cuenta no tiene permiso para registrar ventas."
    : !branchId
      ? "Selecciona la sucursal de la venta."
    : lines.some((line)=>line.isActive === false || !productStock(line).available || (productStock(line).quantity!==null && line.quantity>productStock(line).quantity))
      ? "Revisa las cantidades: faltan existencias disponibles en esta sucursal."
    : !lines.length
      ? "Agrega al menos un producto para continuar al cobro."
      : total <= 0
        ? "El total debe ser mayor que cero para continuar al cobro."
        : attachPrescription && !patient
          ? "Selecciona un paciente solo porque decidiste adjuntar una receta."
          : attachPrescription && prescriptionMode === "external" && !customer
            ? "Para adjuntar una receta externa, selecciona o registra un cliente."
            : attachPrescription &&
                prescriptionMode === "internal" &&
                !prescriptionId
              ? "Selecciona la receta interna que decidiste adjuntar."
              : Number(discountCents) > 0 &&
                  (!discountReason.trim() || (!discountAuthorization && !quotationUnchanged))
                ? "Indica el motivo y la autorización temporal para aplicar el descuento."
                : "";
  const draftIncomplete =
    !lines.length ||
    total <= 0 ||
    (attachPrescription && !patient) ||
    (attachPrescription && prescriptionMode === "external" && !customer) ||
    (attachPrescription &&
      prescriptionMode === "internal" &&
      !prescriptionId) ||
    (Number(discountCents) > 0 &&
      (!discountReason.trim() || (!discountAuthorization && !quotationUnchanged)));
  const dirty = !sale
    ? Boolean(lines.length || customer || patient || attachPrescription || Number(discountCents) || discountReason || newCustomer || newPatient)
    : editableSale && (!sameTicket || prescriptionFile);

  useEffect(() => {
    if (!sale || sale.status === "QUOTATION") scannerRef.current?.focus();
  }, [sale]);

  useEffect(() => {
    if (
      !offersPrescriptionAttachment ||
      !attachPrescription ||
      prescriptionMode !== "internal" ||
      !patient?.id
    ) {
      return;
    }
    const controller = new AbortController();
    const filters = new URLSearchParams({ patientId: patient.id, ...(branchId && { branchId }) });
    fetch(`/api/prescriptions?${filters}`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(readResponse)
      .then((items) => {
        if(controller.signal.aborted)return;
        setInternalPrescriptions(items);
        setPrescriptionLookup({ error: "", loading: false });
      })
      .catch((requestError) => {
        if (requestError.name !== "AbortError")
          setPrescriptionLookup({
            error: requestError.message,
            loading: false,
          });
      });
    return () => controller.abort();
  }, [
    attachPrescription,
    branchId,
    offersPrescriptionAttachment,
    patient,
    prescriptionMode,
  ]);

  function chooseCustomer(value) {
    setCustomer(value);
    choosePatient(null);
    setExternalPrescription(EMPTY_EXTERNAL_PRESCRIPTION);
    setPrescriptionFile(null);
    setPrescriptionReader({ file: null, loading: false, result: null });
  }

  function choosePatient(value) {
    setPatient(value);
    setPrescriptionId("");
    setInternalPrescriptions([]);
    setPrescriptionLookup({ error: "", loading: false });
    setExternalPrescriptionId(null);
  }

  function addLine(product, mount = null) {
    if (!canEdit || busy.current) return false;
    const current = ticketLines.current;
    const existing = current.find((line) => line.id === product.id);
    const stock=productStock(product), next=(existing?.quantity??0)+1;
    if(!branchId || !stock.available || (stock.quantity!==null&&next>stock.quantity) || next>1000){setError("Selecciona una sucursal con existencias suficientes para este producto.");return false;}
    if (
      existing &&
      mount &&
      (existing.mount?.source !== mount.source ||
        existing.mount?.frameProductId !== mount.frameProductId)
    ) {
      setError(
        "Este tipo de cristal ya está configurado con otra montura en el ticket.",
      );
      return false;
    }
    setNotice("");
    setError("");
    updateLines(existing
        ? current.map((line) =>
            line.id === product.id
              ? { ...line, ...product, mount: line.mount, quantity: next }
              : line,
          )
        : [...current, { ...product, mount, quantity: 1 }]);
    return true;
  }

  function addProduct(product) {
    if (product.category === "PRESCRIPTION_LENS") {
      const stock = productStock(product);
      if (!stock.available) {
        setError("Estos cristales no están disponibles en la sucursal.");
        return false;
      }
      setScannedLens(product);
      setSelectedLensId(product.id);
      setNotice(
        "Selecciona la montura antes de agregar los cristales al ticket.",
      );
      return false;
    }
    const added = addLine(product);
    if (added && product.category === "FRAME")
      setSelectedLensMountId(product.id);
    return added;
  }

  function addConfiguredLens() {
    if (!selectedLens) {
      setError("Selecciona una opción de cristales antes de agregarla.");
      return;
    }
    const mount = selectedLensMountId
      ? { frameProductId: selectedLensMountId, source: "SOLD_FRAME" }
      : { frameProductId: null, source: "CUSTOMER_FRAME" };
    if (!addLine(selectedLens, mount)) return;
    setSelectedLensId("");
    const mountNotice =
      mount.source === "SOLD_FRAME"
        ? "Cristales vinculados a la montura vendida."
        : "Cristales vinculados a la montura del cliente.";
    setNotice(`${mountNotice} Puedes adjuntar una receta si corresponde.`);
  }

  function quantity(productId, next) {
    if (!canEdit || busy.current) return;
    const current = ticketLines.current;
    const product = current.find((line) => line.id === productId);
    const stock=productStock(product);
    if(next>product?.quantity&&(!Number.isSafeInteger(next)||next>1000||!stock.available||(stock.quantity!==null&&next>stock.quantity))){setError("La cantidad supera las existencias disponibles en esta sucursal.");return;}
    setError("");
    const attachedLenses =
      next < 1 && product?.category === "FRAME"
        ? current.filter(
            (line) =>
              line.mount?.source === "SOLD_FRAME" &&
              line.mount.frameProductId === productId,
          )
        : [];
    if (attachedLenses.length) {
      setNotice(
        "También se quitaron los cristales configurados para esa montura.",
      );
    }
    if (next < 1 && selectedLensMountId === productId) {
      setSelectedLensMountId("");
    }
    const updated = next < 1
        ? current.filter(
            (line) =>
              line.id !== productId && line.mount?.frameProductId !== productId,
          )
        : current.map((line) =>
            line.id === productId ? { ...line, quantity: next } : line,
          );
    updateLines(updated);
    if (!updated.some((line) => line.requiresPrescription)) {
      setAttachPrescription(false);
      choosePatient(null);
      setPrescriptionFile(null);
      setPrescriptionReader({ file: null, loading: false, result: null });
      setExternalPrescription(EMPTY_EXTERNAL_PRESCRIPTION);
    }
  }

  function setExternalEye(side, field, value) {
    setExternalPrescriptionId(null);
    setExternalPrescription((current) => ({
      ...current,
      [side]: { ...current[side], [field]: value },
    }));
  }

  async function createCustomer(event) {
    event.preventDefault();
    if (!canEdit || busy.current) return;
    busy.current = true;
    setPending(true);
    setError("");
    const form = Object.fromEntries(new FormData(event.currentTarget));
    try {
      const created = await readResponse(
        await fetch("/api/customers", {
          body: JSON.stringify({ ...form, ...(branchId && { branchId }) }),
          headers: { "Content-Type": "application/json" },
          method: "POST",
        }),
      );
      chooseCustomer(created);
      setNewCustomer(false);
      setNotice("Cliente creado y seleccionado.");
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  async function createPatient(event) {
    event.preventDefault();
    if (!canEdit || busy.current) return;
    busy.current = true;
    setPending(true);
    setError("");
    const values = Object.fromEntries(new FormData(event.currentTarget));
    const minor = values.birthDate > ADULT_BIRTH_DATE_CUTOFF;
    const input = {
      address: values.address,
      birthDate: values.birthDate,
      email: values.email,
      firstNames: values.firstNames,
      guardian: minor
        ? {
            email: values.guardianEmail,
            firstNames: values.guardianFirstNames,
            lastNames: values.guardianLastNames,
            phone: values.guardianPhone,
            relationship: values.guardianRelationship,
            rut: values.guardianRut,
          }
        : null,
      lastNames: values.lastNames,
      phone: values.phone,
      rut: values.rut,
    };
    try {
      const created = await readResponse(
        await fetch("/api/patients", {
          body: JSON.stringify({ ...input, ...(branchId && { branchId }) }),
          headers: { "Content-Type": "application/json" },
          method: "POST",
        }),
      );
      choosePatient(created);
      setNewPatient(false);
      setNotice("Paciente registrado y seleccionado sin crear acceso clínico.");
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  const restore = useRef(null);
  useEffect(() => {
    restore.current = { loadQuotation, restoreTicket };
  });
  useEffect(() => {
    if (!actor?.permissions.includes("sales.read")) return;
    const id = currentOperationId();
    if (id) void restore.current?.loadQuotation(id, true);
  }, [actor]);
  useEffect(() => {
    if (!draftScope) return;
    const timer = setTimeout(() => {
      setHasPausedTicket(readLocalTicket(`${draftScope}:paused`).length > 0);
      if (currentOperationId()) setReadyScope(draftScope);
      else void restore.current?.restoreTicket(draftScope);
    }, 0);
    return () => clearTimeout(timer);
  }, [draftScope]);
  useEffect(() => {
    if (!sale && draftScope && draftScope === readyScope) writeLocalTicket(draftScope, lines);
  }, [sale, draftScope, readyScope, lines]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  useEffect(() => () => scannerRequest.current?.abort(), []);

  function canLeaveTicket() {
    if (busy.current || pending) return false;
    return !dirty || window.confirm("Hay cambios sin guardar en este ticket. ¿Quieres descartarlos y continuar?");
  }

  async function restoreTicket(scope, paused = false) {
    const key = paused ? `${scope}:paused` : scope;
    const saved = readLocalTicket(key);
    if (!saved.length) {
      setReadyScope(scope);
      if (paused) setHasPausedTicket(false);
      return;
    }
    scannerRequest.current?.abort();
    busy.current = true;
    setPending(true);
    try {
      const resolved = await Promise.all(saved.map(async (item) => {
        const response = await fetch(`/api/products/${item.productId}`, { cache: "no-store" });
        if (response.status === 404) return null;
        const product = await readResponse(response);
        return product.isActive ? { ...product, mount: item.mount ?? null, quantity: item.quantity } : null;
      }));
      const restored = resolved.filter((line) => line && (line.mount?.source !== "SOLD_FRAME"
        || resolved.some((frame) => frame?.id === line.mount.frameProductId && frame.category === "FRAME")));
      if (paused) {
        clearTicket();
        writeLocalTicket(scope, restored);
        writeLocalTicket(key, []);
        setHasPausedTicket(false);
      }
      updateLines(restored);
      setReadyScope(scope);
      setNotice(restored.length < saved.length
        ? "Se recuperó el borrador. Se quitaron productos inactivos o sin montura. Revisa existencias y precios actuales."
        : "Borrador recuperado con precios y existencias actuales. Vuelve a asociar el cliente, descuentos o receta si corresponde.");
    } catch (failure) {
      setError(`No se pudo recuperar el borrador: ${failure.message}`);
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  function pauseTicket() {
    if (!draftScope || sale || !lines.length || busy.current || pending) return;
    if (hasPausedTicket && !window.confirm("Ya hay un ticket pausado en esta sucursal. ¿Quieres reemplazarlo?")) return;
    if ((customer || attachPrescription || Number(discountCents)) && !window.confirm("Se conservarán productos, cantidades y montura. Tendrás que volver a seleccionar el cliente, el descuento o la receta. ¿Pausar ticket?")) return;
    if (!writeLocalTicket(`${draftScope}:paused`, lines)) {
      setError("No se pudo guardar el borrador en esta pestaña.");
      return;
    }
    clearTicket();
    setHasPausedTicket(true);
    setNotice("Ticket pausado en esta sucursal.");
  }

  function changeBranch(nextBranch) {
    if (nextBranch === branchId || (sale && sale.status !== "QUOTATION") || !canLeaveTicket()) return;
    clearTicket();
    setCashRegister(null);
    setBranchId(nextBranch);
    writeLocalBranch(actor.userId, nextBranch);
    quotationList.setFilters({});
    setQuotationQuery("");
  }

  function loadQuotations() {
    setShowQuotations("QUOTATIONS");
    setQuotationQuery("");
    quotationList.setFilters({});
    quotationList.reload();
  }

  async function loadQuotation(id, initial = false) {
    if (busy.current || (!initial && !canLeaveTicket())) return;
    busy.current = true;
    scannerRequest.current?.abort();
    setPending(true);
    setError("");
    try {
      const quote = await readResponse(
        await fetch(`/api/sales/${id}`, { cache: "no-store" }),
      );
      const editable = quote.status === "QUOTATION" && !quotationExpired(quote);
      const [loadedLines, savedPrescription] = await Promise.all([
        Promise.all(quote.items.map(async (item) => {
          const historical = { ...item, id: item.productId };
          if (!editable) return historical;
          const response = await fetch(`/api/products/${item.productId}`, { cache: "no-store" });
          if (response.status === 404) return { ...historical, isActive: false };
          const latest = await readResponse(response);
          return { ...latest, mount: item.mount, quantity: item.quantity };
        })),
        editable && quote.externalPrescription
          ? fetch(`/api/external-prescriptions/${quote.externalPrescription.id}?${new URLSearchParams(quote.branchId ? { branchId: quote.branchId } : {})}`, { cache: "no-store" }).then(readResponse)
          : null,
      ]);
      if (!initial) clearTicket();
      setCustomer(quote.customer);
      choosePatient(quote.patient);
      updateLines(loadedLines);
      setSelectedLensId("");
      setSelectedLensMountId(
        quote.items.find((item) => item.category === "FRAME")?.productId ?? "",
      );
      setOpticalAdditions(quote.opticalAdditions ?? []);
      setDiscountCents(quote.discount?.amountCents ?? 0);
      setDiscountReason(quote.discount?.reason ?? "");
      setDiscountAuthorization(null);
      setPrescriptionId(quote.prescription?.id ?? "");
      setAttachPrescription(Boolean(quote.prescription || quote.externalPrescription));
      setBranchId(quote.branchId ?? "");
      if (quote.branchId !== branchId) setCashRegister(null);
      if (quote.branchId) writeLocalBranch(actor.userId, quote.branchId);
      setPrescriptionMode(quote.externalPrescription ? "external" : "internal");
      setExternalPrescriptionId(quote.externalPrescription?.id ?? null);
      if (savedPrescription) setExternalPrescription(externalPrescriptionDraft(savedPrescription.confirmedData));
      setSale(quote);
      rememberOperation(quote.id);
      setReceipt(quote.receipt ?? null);
      refreshStock();
      setShowQuotations(false);
      setNotice(editable
        ? `Cotización N.º ${quote.saleNumber} recuperada. Revisa los precios y las existencias actuales antes de confirmar.`
        : `Operación N.º ${quote.saleNumber} recuperada con sus importes y pagos registrados.`);
      if (canPay) await payment.recoverPaymentSale(quote.id);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  function createRequestKey() {
    return (
      globalThis.crypto?.randomUUID?.() ??
      `pos-${Date.now()}-${Math.random().toString(36).slice(2)}`
    );
  }

  async function readExternalPrescriptionImage() {
    if (!canEdit || busy.current) return;
    if (
      !prescriptionFile ||
      !PRESCRIPTION_READER_IMAGE_TYPES.has(prescriptionFile.type)
    ) {
      setError("La lectura automática admite imágenes JPEG, PNG o WEBP.");
      return;
    }
    busy.current = true;
    setPending(true);
    setError("");
    setPrescriptionReader({
      file: prescriptionFile,
      loading: true,
      result: null,
    });
    try {
      const form = new FormData();
      form.set("image", prescriptionFile);
      const extraction = await readResponse(
        await fetch("/api/external-prescriptions/extract", {
          body: form,
          method: "POST",
        }),
      );
      setExternalPrescription(externalPrescriptionDraft(extraction.data));
      setExternalPrescriptionId(null);
      setPrescriptionReader({
        file: prescriptionFile,
        loading: false,
        result: extraction.data,
      });
      setNotice(
        "Revisa y corrige cada valor sugerido antes de guardar la receta externa.",
      );
    } catch (requestError) {
      setPrescriptionReader({ file: null, loading: false, result: null });
      setError(requestError.message);
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  async function ensureExternalPrescription() {
    if (externalPrescriptionId) return externalPrescriptionId;
    const confirmedData = externalPrescriptionData(externalPrescription);
    let response;
    if (prescriptionFile) {
      const body = new FormData();
      body.set("confirmedData", JSON.stringify(confirmedData));
      body.set("customerId", customer.id);
      if (branchId) body.set("branchId", branchId);
      body.set("image", prescriptionFile);
      body.set("patientId", patient.id);
      response = await fetch("/api/external-prescriptions", {
        body,
        method: "POST",
      });
    } else {
      response = await fetch("/api/external-prescriptions", {
        body: JSON.stringify({
          confirmedData,
          customerId: customer.id,
          ...(branchId && { branchId }),
          patientId: patient.id,
        }),
        headers: { "Content-Type": "application/json" },
        method: "POST",
      });
    }
    const created = await readResponse(response);
    setExternalPrescriptionId(created.id);
    return created.id;
  }

  async function buildDraft(operation) {
    const selectedExternalPrescriptionId =
      attachPrescription && prescriptionMode === "external"
        ? await ensureExternalPrescription()
        : null;
    return {
      customerId: customer?.id ?? null,
      branchId: branchId || null,
      cashSessionId: operation === "SALE" && cashRegister?.status === "OPEN" && cashRegister.branchId === branchId ? cashRegister.id : null,
      expectedTotalCents: total,
      discount:
        Number(discountCents || 0) > 0
          ? {
              amountCents: Number(discountCents),
              authorizationId: discountAuthorization?.id,
              reason: discountReason,
            }
          : null,
      externalPrescriptionId: selectedExternalPrescriptionId,
      items: lines.map((line) => ({
        mount: line.mount,
        productId: line.id,
        quantity: line.quantity,
      })),
      patientId: attachPrescription ? patient?.id ?? null : null,
      prescriptionId:
        attachPrescription && prescriptionMode === "internal"
          ? prescriptionId || null
          : null,
    };
  }

  async function saveOperation(operation) {
    if (pending || busy.current || !editableSale || draftIncomplete || !branchId || (operation === "SALE" && checkoutBlockedReason)) return;
    busy.current = true;
    scannerRequest.current?.abort();
    setPending(true);
    setError("");
    setNotice("");
    try {
      if(quotationUnchanged){
        if(operation==="SALE"){setSale(await readOperation(await fetch(`/api/sales/${sale.id}/confirm`,{method:"POST"})));refreshStock();setNotice("Cotización confirmada conservando sus condiciones autorizadas.");}
        else setNotice(`Cotización N.º ${sale.saleNumber} sin cambios.`);
        return;
      }
      const draft = await buildDraft(operation);
      if (sale?.status === "QUOTATION") {
        const updated = await readOperation(
          await fetch(`/api/sales/${sale.id}`, {
            body: JSON.stringify(draft),
            headers: { "Content-Type": "application/json" },
            method: "PATCH",
          }),
        );
        setSale(updated);
        setDiscountAuthorization(null);
        if (operation === "SALE") {
          const confirmed = await readOperation(
            await fetch(`/api/sales/${updated.id}/confirm`, {
              method: "POST",
            }),
          );
          setSale(confirmed);
          setNotice("Cotización actualizada y confirmada para cobro.");
        } else {
          setNotice(`Cotización N.º ${updated.saleNumber} actualizada.`);
        }
      } else {
        requestKeys.current.sale ??= createRequestKey();
        const created = await readOperation(
          await fetch("/api/sales", {
            body: JSON.stringify({ ...draft, operation }),
            headers: {
              "Content-Type": "application/json",
              "X-Idempotency-Key": requestKeys.current.sale,
            },
            method: "POST",
          }),
        );
        setSale(created);
        rememberOperation(created.id);
        if (draftScope) writeLocalTicket(draftScope, []);
        if(created.status==="QUOTATION")setDiscountAuthorization(null);
        requestKeys.current.sale = null;
        setNotice(
          operation === "SALE"
            ? `Venta N.º ${created.saleNumber} lista para cobrar.`
            : `Cotización N.º ${created.saleNumber} creada con trazabilidad.`,
        );
      }
      refreshStock();
    } catch (requestError) {
      setError(requestError.message);
      if (["SALE_PRICE_CHANGED", "QUOTATION_PRICE_CHANGED"].includes(requestError.code)) {
        requestKeys.current.sale = null;
        const latest = await Promise.allSettled(ticketLines.current.map(async (line) => {
          const product = await readResponse(await fetch(`/api/products/${line.id}`, { cache: "no-store" }));
          return { ...line, ...product };
        }));
        updateLines(ticketLines.current.map((line, index) => latest[index].status === "fulfilled" ? latest[index].value : line));
        refreshStock();
      }
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  // Eliminar o cancelar cancel quotation de forma controlada y consistente
  async function cancelQuotation() {
    if (sale?.status !== "QUOTATION" || busy.current || pending) return;
    busy.current = true;
    scannerRequest.current?.abort();
    setPending(true);
    setError("");
    try {
      const cancelled = await readResponse(
        await fetch(`/api/sales/${sale.id}/status`, {
          body: JSON.stringify({
            cancellationReason: cancelReason,
            status: "CANCELLED",
          }),
          headers: { "Content-Type": "application/json" },
          method: "PATCH",
        }),
      );
      setSale(cancelled);
      refreshStock();
      setNotice(`Cotización N.º ${cancelled.saleNumber} cancelada.`);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  async function scanSku(event) {
    event.preventDefault();
    const code = scannerRef.current?.value.trim().toUpperCase();
    if (!code || !canEdit || busy.current) return;
    if (!branchId) {
      setError("Selecciona una sucursal antes de escanear productos.");
      return;
    }
    scannerRequest.current?.abort();
    const controller = new AbortController();
    scannerRequest.current = controller;
    setError("");
    try {
      const query = new URLSearchParams({ sku: code, pageSize: "1", isActive: "true" });
      const result = await readResponse(
        await fetch(
          `/api/products?${query}`,
          { cache: "no-store", signal: controller.signal },
        ),
      );
      if (controller.signal.aborted || busy.current) return;
      const product = result.items[0];
      if (!product) {
        setError(`No existe un producto activo con el SKU ${code}.`);
        return;
      }
      const added = addProduct(product);
      if (scannerRef.current?.value.trim().toUpperCase() === code && (added || product.category === "PRESCRIPTION_LENS")) {
        scannerRef.current.value = "";
      }
      if (added) setNotice(`${product.name} se agregó al ticket.`);
    } catch (requestError) {
      if (!controller.signal.aborted) setError(requestError.message);
    }
  }

  function reset() {
    if (!canLeaveTicket()) return;
    clearTicket();
  }

  function clearTicket() {
    scannerRequest.current?.abort();
    if (scannerRef.current) scannerRef.current.value = "";
    rememberOperation(null);
    if (!sale && draftScope) writeLocalTicket(draftScope, []);
    setCustomer(null);
    choosePatient(null);
    setPatientBirthDate("");
    updateLines([]);
    setScannedLens(null);
    setSelectedLensId("");
    setSelectedLensMountId("");
    setOpticalAdditions([]);
    setDiscountCents(0);
    setDiscountReason("");
    setDiscountAuthorization(null);
    setAttachPrescription(false);
    setPrescriptionMode("internal");
    setExternalPrescription(EMPTY_EXTERNAL_PRESCRIPTION);
    setPrescriptionFile(null);
    setPrescriptionReader({ file: null, loading: false, result: null });
    setSale(null);
    setReceipt(null);
    setCancelReason("");
    setExternalPrescriptionId(null);
    requestKeys.current.sale = null;
    setNewCustomer(false);
    setNewPatient(false);
    setShowQuotations(false);
    setCustomerSearch("");
    setPatientSearch("");
    setProductSearch("");
    setActiveCategory("ALL");
    setHistorySaleId(null);
    setError("");
    setNotice("");
    refreshStock();
  }

  function productStock(product) {
    if(!product || product.isActive === false)return {available:false,quantity:null};
    const fresh=[...products.items,...lensOptions.items].find((p)=>p.id===product.id)??product;
    return fresh.availability?.branches.find((b)=>b.id===branchId)??{available:false,quantity:null};
  }

  return (
    <PosInterface
      model={{
        activeCategory,
        addConfiguredLens,
        addProduct,
        attachPrescription,
        canEdit,
        canPay,
        canReadSales: Boolean(actor?.permissions.includes("sales.read")),
        canSell,
        cancelQuotation,
        cancelReason,
        branches, branchId, changeBranch,
        stockRevision, productStock,
        quotationUnchanged,
        historySaleId, setHistorySaleId,
        cashRegister,
        checkoutBlockedReason,
        chooseCustomer,
        choosePatient,
        createCustomer,
        createPatient,
        customer,
        customerSearch,
        customers,
        discountAuthorization,
        discountCents,
        discountReason,
        draftIncomplete,
        error,
        externalPrescription,
        internalPrescriptions,
        issueCurrentReceipt: payment.issueCurrentReceipt,
        lensOptions,
        lines,
        loadQuotation,
        loadQuotations,
        money,
        newCustomer,
        newPatient,
        notice,
        offersPrescriptionAttachment,
        opticalAdditions,
        patient,
        patientBirthDate,
        patientSearch,
        patients,
        paymentAttempt: payment.attempt?.saleId === sale?.id ? payment.attempt : null,
        pending,
        prescriptionFile,
        prescriptionId,
        prescriptionLookup,
        prescriptionMode,
        prescriptionReader,
        productSearch,
        products,
        quantity,
        quotationList,
        quotationQuery,
        setQuotationQuery,
        readExternalPrescriptionImage,
        receipt,
        registerPayment: payment.registerPayment,
        retryPayment: payment.retryPayment,
        verifyPayment: payment.verifyPayment,
        pauseTicket,
        hasPausedTicket,
        resumeTicket: () => { if (canLeaveTicket()) void restoreTicket(draftScope, true); },
        reset,
        sale,
        saveOperation,
        scanSku,
        scannerRef,
        selectedLensId,
        selectedLensMountId,
        setActiveCategory,
        setAttachPrescription,
        setCancelReason,
        setCashRegister,
        setCustomerSearch,
        setDiscountAuthorization,
        setDiscountCents,
        setDiscountReason,
        setExternalEye,
        setExternalPrescription,
        setExternalPrescriptionId,
        setNewCustomer,
        setNewPatient,
        setPatientBirthDate,
        setPatientSearch,
        setPrescriptionFile,
        setPrescriptionId,
        setPrescriptionMode,
        setPrescriptionReader,
        setProductSearch,
        setSelectedLensId,
        setSelectedLensMountId,
        setShowQuotations,
        showQuotations,
        soldFrames,
        subtotal,
        total,
      }}
    />
  );
}
