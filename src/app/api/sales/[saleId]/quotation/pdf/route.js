import { authenticateRequest } from "@/auth/authenticate-request";
import { getSale } from "@/services/sale-service";
import { createQuotationPdf } from "@/utils/quotation-pdf";
import { quotationDocumentData, quotationState } from "@/utils/quotation-data";
import { executeApiHandler } from "@/utils/error-handler";

export async function GET(request, { params }) {
  return executeApiHandler(async () => {
    const actor = await authenticateRequest(request);
    const { saleId } = await params;
    const sale = await getSale(saleId, actor);
    if (!quotationState(sale)) {
      return new Response("La operación no es una cotización.", { status: 409 });
    }
    const pdf = await createQuotationPdf(quotationDocumentData(sale));
    const download = new URL(request.url).searchParams.get("download") === "1";
    const filename = `cotizacion-${sale.saleNumber}.pdf`;
    return new Response(pdf, {
      headers: {
        "Cache-Control": "private, no-store",
        "Content-Disposition": `${download ? "attachment" : "inline"}; filename="${filename}"`,
        "Content-Type": "application/pdf",
        "X-Content-Type-Options": "nosniff",
      },
    });
  });
}
