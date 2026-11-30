const BRAND_NAME = "Stylo Vivo";
const TEMPLATE_VERSION = "2026-08-22.v1";

export const OTP_EMAIL_TEMPLATE_CODES = Object.freeze([
  "CUSTOMER_PATIENT_OTP", "CUSTOMER_COMMERCE_OTP", "CUSTOMER_PASSWORD_RESET",
]);

export const TRANSACTIONAL_EMAIL_TEMPLATE_CODES = Object.freeze([
  "SHIPPING_UPDATE",
  "ACCOUNT_CREATED",
  ...OTP_EMAIL_TEMPLATE_CODES,
  "APPOINTMENT_CONFIRMED",
  "APPOINTMENT_REMINDER",
  "APPOINTMENT_PROFESSIONAL",
  "ORDER_CONFIRMED",
  "PAYMENT_CONFIRMED",
  "POS_PAYMENT_RECEIPT",
  "POS_FINAL_RECEIPT",
  QUOTATION_EMAIL,
]);

export function escapeEmailHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function clp(value) {
  const amount = Number(value);
  if (!Number.isSafeInteger(amount) || amount < 0) return null;
  return new Intl.NumberFormat("es-CL", {
    currency: "CLP",
    maximumFractionDigits: 0,
    style: "currency",
  }).format(amount);
}

function localDate(value, timeZone) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("es-CL", {
    dateStyle: "long",
    timeStyle: "short",
    timeZone,
  }).format(date);
}

function saleReference(payload) {
  const value = Number(payload.saleNumber);
  return Number.isSafeInteger(value) && value > 0 ? `N.º ${value}` : null;
}

function receiptReference(payload) {
  const value = Number(payload.receiptNumber);
  return Number.isSafeInteger(value) && value > 0 ? `N.º ${value}` : null;
}

const professionalAppointmentMessages = {
  confirmed: ["Nueva reserva", "Se confirmó una reserva en tu agenda."],
  rescheduled: ["Reserva reprogramada", "Se actualizó el horario de una reserva de tu agenda."],
  assigned: ["Reserva asignada", "Se te asignó una reserva. Revisa el horario que quedó en tu agenda."],
  released: ["Reserva reasignada", "Esta reserva se asignó a otro profesional y se liberó el horario en tu agenda."],
  cancelled: ["Reserva cancelada", "Se canceló una reserva de tu agenda."],
};

function professionalAppointmentContent(payload, timeZone) {
  const [title, intro] = professionalAppointmentMessages[payload.action];
  return {
    title,
    intro,
    facts: [
      ["Referencia de reserva", payload.appointmentId],
      ["Paciente", payload.patientName],
      ["Tipo de atención", "Atención clínica"],
      ["Sucursal", payload.branchName],
      ["Horario anterior", payload.previousStartAt && localDate(payload.previousStartAt, timeZone)],
      [payload.previousStartAt ? "Nuevo horario" : "Fecha y hora", localDate(payload.startAt, timeZone)],
    ],
  };
}

function contentFor(email, timeZone) {
  const payload = email.payload ?? {};
  switch (email.templateCode) {
    case QUOTATION_EMAIL:
      return {
        brand: "Óptica Stylo",
        title: `Cotización ${saleReference(payload) ?? ""}`.trim(),
        intro: `Adjuntamos tu cotización en PDF con el detalle de productos e importes. ${QUOTATION_NOTICE}`,
        facts: [["Sucursal", payload.branchName], ["Vigencia", payload.validUntil ? localDate(payload.validUntil, timeZone) : "Sin fecha registrada"], ["Total cotizado", clp(payload.totalCents)]],
        attachment: payload.pdfBase64 && { content: payload.pdfBase64, filename: `cotizacion-${Number(payload.saleNumber)}.pdf` },
      };
    case "SHIPPING_UPDATE":
      return { title: payload.synthetic ? "Actualización de despacho SINTÉTICO" : "Actualización de despacho", intro: "Consulta el progreso del despacho desde el detalle privado de tu pedido.", facts: [["OT", payload.ot], ["Etapa", ({ PREPARED: "Preparado", OT_ISSUED: "Orden de transporte emitida", HANDED_OVER: "Entregado al transportista", DELIVERED: "Entregado", EXCEPTION: "Incidencia logística" })[payload.stage] ?? "Actualización logística"]] };
    case "ACCOUNT_CREATED":
      return {
        facts: [],
        intro: `${typeof payload.firstNames === "string" && payload.firstNames.trim()
          ? `Hola ${payload.firstNames.trim()}. `
          : ""}Tu cuenta fue creada correctamente. Ya puedes ingresar con el correo que registraste.`,
        title: "Cuenta creada",
      };
    case "CUSTOMER_PATIENT_OTP":
      return {
        facts: [["Código de verificación", typeof payload.code === "string" ? payload.code : null]],
        intro: "Usa este código para confirmar que controlas el correo registrado en tu atención clínica. Vence en diez minutos.",
        title: "Verifica tu correo clínico",
      };
    case "CUSTOMER_COMMERCE_OTP":
      return {facts:[["Código de verificación",typeof payload.code==="string"?payload.code:null]],intro:"Usa este código para verificar tu correo y recuperar el acceso comercial solicitado. Vence en diez minutos. No lo compartas.",title:"Verifica tu acceso comercial"};
    case "CUSTOMER_PASSWORD_RESET":
      return {
        facts: [["Código de recuperación", payload.code]],
        intro: "Ingresa este código en la página de recuperación para cambiar tu contraseña. Vence en diez minutos. Si no lo pediste, puedes ignorar este mensaje.",
        title: "Recupera tu contraseña",
      };
    case "APPOINTMENT_CONFIRMED":
      return {
        facts: [["Fecha y hora", localDate(payload.startAt, timeZone)]],
        intro: "Tu reserva quedó confirmada. Si necesitas cambiarla, comunícate con el equipo de la óptica.",
        title: "Reserva confirmada",
      };
    case "APPOINTMENT_REMINDER":
      return {
        facts: [["Fecha y hora", localDate(payload.startAt, timeZone)]],
        intro: "Te recordamos que tienes una reserva próxima.",
        title: "Recordatorio de reserva",
      };
    case "APPOINTMENT_PROFESSIONAL":
      return professionalAppointmentContent(payload, timeZone);
    case "ORDER_CONFIRMED":
      return {
        facts: [["Pedido", saleReference(payload)], ["Total", clp(payload.totalCents)]],
        intro: "Recibimos tu pedido y quedó registrado para continuar su proceso.",
        title: "Pedido confirmado",
      };
    case "PAYMENT_CONFIRMED":
      return {
        facts: [["Pedido", saleReference(payload)], ["Monto confirmado", clp(payload.amountCents)]],
        intro: "El pago fue conciliado y registrado correctamente.",
        title: "Pago confirmado",
      };
    case "POS_PAYMENT_RECEIPT":
      return {
        facts: [
          ["Comprobante", receiptReference(payload)],
          ["Venta", saleReference(payload)],
          ["Abonado acumulado", clp(payload.paidCents)],
          ["Saldo", clp(payload.balanceCents)],
        ],
        intro: "Registramos un abono para tu compra. Este comprobante corresponde únicamente a ese estado de la venta.",
        title: "Comprobante de abono",
      };
    case "POS_FINAL_RECEIPT":
      return {
        facts: [
          ["Comprobante", receiptReference(payload)],
          ["Venta", saleReference(payload)],
          ["Total", clp(payload.totalCents)],
          ["Saldo", clp(payload.balanceCents)],
        ],
        intro: "La venta quedó pagada y este es su comprobante final.",
        title: "Comprobante final de venta",
      };
    default:
      throw new Error(`Plantilla transaccional desconocida: ${email.templateCode}.`);
  }
}

function visibleFacts(facts) {
  return facts.filter(([, value]) => value != null && value !== "");
}

export function renderTransactionalEmail(email, { mode, timeZone = "America/Santiago" }) {
  const content = contentFor(email, timeZone);
  const facts = visibleFacts(content.facts);
  const isTest = mode === "test";
  const prefix = isTest ? "[PRUEBA] " : "";
  const brand = content.brand ?? BRAND_NAME;
  const subject = `${prefix}${brand} · ${content.title}`;
  const testHtml = isTest
    ? '<div style="background:#fff3cd;color:#5f4600;padding:12px 20px;text-align:center;font-weight:700">MENSAJE DE PRUEBA · No fue enviado al destinatario original</div>'
    : "";
  const factHtml = facts.length > 0
    ? `<table role="presentation" style="width:100%;border-collapse:collapse;margin:24px 0">${facts.map(([label, value]) => `<tr><td style="padding:12px 0;border-top:1px solid #dce7e3;color:#55706a">${escapeEmailHtml(label)}</td><td style="padding:12px 0;border-top:1px solid #dce7e3;text-align:right;font-weight:700">${escapeEmailHtml(value)}</td></tr>`).join("")}</table>`
    : "";
  const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeEmailHtml(subject)}</title></head><body style="margin:0;background:#f4f1eb;font-family:Arial,sans-serif;color:#17352f;line-height:1.6">${testHtml}<main style="max-width:600px;margin:0 auto;padding:24px"><section style="background:#ffffff;border:1px solid #dce7e3;border-radius:18px;padding:32px"><p style="margin:0 0 8px;color:#08705d;font-size:14px;font-weight:800;letter-spacing:.08em;text-transform:uppercase">${brand}</p><h1 style="margin:0 0 20px;font-size:28px;line-height:1.2">${escapeEmailHtml(content.title)}</h1><p style="margin:0">${escapeEmailHtml(content.intro)}</p>${factHtml}<p style="margin:24px 0 0;color:#55706a;font-size:13px">Este correo contiene solo la información mínima de esta operación.</p></section><p style="text-align:center;color:#6f7d79;font-size:12px">Plantilla ${TEMPLATE_VERSION}</p></main></body></html>`;
  const textFacts = facts.map(([label, value]) => `${label}: ${value}`).join("\n");
  const text = [
    isTest ? "MENSAJE DE PRUEBA. No fue enviado al destinatario original." : null,
    brand,
    content.title,
    content.intro,
    textFacts || null,
    `Plantilla ${TEMPLATE_VERSION}`,
  ].filter(Boolean).join("\n\n");
  return { html, subject, text,
    version: content.brand ? "quotation.v1" : TEMPLATE_VERSION,
    ...(content.attachment ? { attachments: [content.attachment] } : {}),
  };
}
import { QUOTATION_EMAIL, QUOTATION_NOTICE } from "../../utils/quotation-data.js";
