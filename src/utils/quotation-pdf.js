import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { QUOTATION_DISCLAIMER, QUOTATION_NOTICE, QUOTATION_STATES } from "./quotation-data.js";

const PAGE = { height: 841.89, width: 595.28 };
const MARGIN = 46;
const MONEY = new Intl.NumberFormat("es-CL", { currency: "CLP", maximumFractionDigits: 0, style: "currency" });
const DATE = new Intl.DateTimeFormat("es-CL", { dateStyle: "medium", timeZone: "America/Santiago" });
const DATE_TIME = new Intl.DateTimeFormat("es-CL", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Santiago" });

function safeText(value, font) {
  const supported = new Set(font.getCharacterSet());
  return [...String(value ?? "").normalize("NFC").replace(/\s+/g, " ")]
    .map((character) => supported.has(character.codePointAt(0)) ? character : "?")
    .join("");
}

function wrap(value, font, size, maxWidth) {
  const words = safeText(value, font).split(" ");
  const rows = [];
  let row = "";
  for (const word of words) {
    const candidate = row ? `${row} ${word}` : word;
    if (row && font.widthOfTextAtSize(candidate, size) > maxWidth) {
      rows.push(row);
      row = word;
    } else {
      row = candidate;
    }
    while (font.widthOfTextAtSize(row, size) > maxWidth) {
      let end = 1;
      while (end < row.length && font.widthOfTextAtSize(row.slice(0, end + 1), size) <= maxWidth) end += 1;
      rows.push(row.slice(0, end));
      row = row.slice(end);
    }
  }
  if (row) rows.push(row);
  return rows.length ? rows : [""];
}

export async function createQuotationPdf(data) {
  const doc = await PDFDocument.create();
  doc.setTitle(`Cotización N.º ${data.saleNumber}`);
  doc.setAuthor("Óptica Stylo");
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const pages = [];
  const right = PAGE.width - MARGIN;
  let page;
  let y;

  function newPage() {
    page = doc.addPage([PAGE.width, PAGE.height]);
    pages.push(page);
    y = PAGE.height - MARGIN;
    if (pages.length > 1) {
      page.drawText(`ÓPTICA STYLO / Cotización N.º ${data.saleNumber}`, { color: rgb(0.03, 0.42, 0.35), font: bold, size: 10, x: MARGIN, y });
      y -= 30;
    }
  }

  function rightText(value, edge, size, font = regular, color = rgb(0.09, 0.21, 0.18)) {
    const content = safeText(value, font);
    page.drawText(content, { color, font, size, x: edge - font.widthOfTextAtSize(content, size), y });
  }

  function line(text, size = 10, font = regular, color = rgb(0.09, 0.21, 0.18), gap = 4) {
    for (const row of wrap(text, font, size, PAGE.width - (2 * MARGIN))) {
      if (y < MARGIN + size + gap) newPage();
      page.drawText(row, { color, font, size, x: MARGIN, y });
      y -= size + gap;
    }
  }

  function sectionTitle(text) {
    if (y < MARGIN + 46) newPage();
    page.drawText(text, { color: rgb(0.03, 0.42, 0.35), font: bold, size: 11, x: MARGIN, y });
    y -= 19;
  }

  function field(label, value) {
    const left = `${label}:`;
    const rows = wrap(`${left} ${value || "No informado"}`, regular, 9, PAGE.width - (2 * MARGIN));
    for (const row of rows) line(row, 9, regular, rgb(0.25, 0.35, 0.32), 3);
  }

  newPage();
  page.drawText("ÓPTICA STYLO", { color: rgb(0.03, 0.42, 0.35), font: bold, size: 12, x: MARGIN, y });
  y -= 29;
  page.drawText("Cotización", { color: rgb(0.09, 0.21, 0.18), font: bold, size: 25, x: MARGIN, y });
  rightText(`N.º ${data.saleNumber}`, right, 14, bold);
  y -= 27;
  page.drawLine({ color: rgb(0.03, 0.42, 0.35), end: { x: PAGE.width - MARGIN, y }, start: { x: MARGIN, y }, thickness: 2 });
  y -= 24;
  field("Emisión", DATE.format(new Date(data.createdAt)));
  field("Vigencia", data.quotationValidUntil ? DATE_TIME.format(new Date(data.quotationValidUntil)) : "Sin fecha registrada");
  if (data.updatedAt && new Date(data.updatedAt) > new Date(data.createdAt)) field("Actualización", DATE_TIME.format(new Date(data.updatedAt)));
  field("Sucursal", data.branch?.name);
  if (data.branch?.address) field("Dirección", data.branch.address);
  y -= 9;
  sectionTitle("Cliente");
  const customerName = [data.customer?.firstNames, data.customer?.lastNames].filter(Boolean).join(" ");
  field("Nombre", customerName || "Sin cliente registrado");
  y -= 9;
  sectionTitle("Detalle comercial");
  const drawTableHeader = () => {
    if (y < MARGIN + 70) newPage();
    page.drawText("Producto", { color: rgb(0.25, 0.35, 0.32), font: bold, size: 8, x: MARGIN, y });
    rightText("Cant.", right - 160, 9, bold);
    rightText("Unitario", right - 79, 9, bold);
    rightText("Subtotal", right, 9, bold);
    y -= 14;
    page.drawLine({ color: rgb(0.75, 0.83, 0.8), end: { x: PAGE.width - MARGIN, y }, start: { x: MARGIN, y }, thickness: 0.7 });
    y -= 12;
  };
  const drawItem = (item, label = item.name) => {
    const rows = wrap([label, item.sku && `SKU ${item.sku}`, item.configuration].filter(Boolean).join(" · "), regular, 9, 290);
    if (y - rows.length * 12 < MARGIN) { newPage(); drawTableHeader(); }
    rightText(String(item.quantity), right - 160, 9);
    rightText(MONEY.format(item.unitPriceCents), right - 79, 9);
    rightText(MONEY.format(item.lineTotalCents), right, 9, bold);
    for (const row of rows) {
      if (y < MARGIN) { newPage(); drawTableHeader(); }
      page.drawText(row, { color: rgb(0.09, 0.21, 0.18), font: regular, size: 9, x: MARGIN, y });
      y -= 12;
    }
    y -= 7;
  };
  drawTableHeader();
  for (const item of data.items ?? []) drawItem(item);
  for (const item of data.opticalAdditions ?? []) drawItem(item, `${item.name} · ${item.description || "Adicional óptico"}`);
  y -= 8;
  if (y < MARGIN + 150) newPage();
  page.drawLine({ color: rgb(0.03, 0.42, 0.35), end: { x: PAGE.width - MARGIN, y }, start: { x: PAGE.width - 230, y }, thickness: 1.2 });
  y -= 22;
  page.drawText("Subtotal", { color: rgb(0.25, 0.35, 0.32), font: regular, size: 10, x: PAGE.width - MARGIN - 180, y });
  rightText(MONEY.format(data.subtotalCents), right, 10);
  if (data.shippingFeeCents > 0) {
    y -= 20;
    page.drawText("Despacho", { color: rgb(0.25, 0.35, 0.32), font: regular, size: 10, x: right - 180, y });
    rightText(MONEY.format(data.shippingFeeCents), right, 10);
  }
  if (data.discount) {
    y -= 20;
    page.drawText(data.discount.authorized ? "Descuento autorizado" : "Descuento por autorizar", { color: rgb(0.25, 0.35, 0.32), font: regular, size: 10, x: right - 180, y });
    rightText(`-${MONEY.format(data.discount.amountCents)}`, right, 10);
  }
  y -= 20;
  page.drawText("Total cotizado", { color: rgb(0.03, 0.42, 0.35), font: bold, size: 13, x: PAGE.width - MARGIN - 180, y });
  rightText(MONEY.format(data.totalCents), right, 13, bold);
  y -= 35;
  line(`Estado: ${QUOTATION_STATES[data.state]}. ${QUOTATION_DISCLAIMER}`, 9, bold, rgb(0.03, 0.42, 0.35), 4);
  line(QUOTATION_NOTICE, 8.5, regular, rgb(0.35, 0.43, 0.4), 4);
  pages.forEach((current, index) => {
    const footer = { color: rgb(0.4, 0.48, 0.45), font: regular, size: 8, y: 24 };
    const pagination = `Página ${index + 1} de ${pages.length}`;
    current.drawText("Óptica Stylo / Cotización comercial", { ...footer, x: MARGIN });
    current.drawText(pagination, { ...footer, x: right - regular.widthOfTextAtSize(pagination, 8) });
  });
  return doc.save();
}
