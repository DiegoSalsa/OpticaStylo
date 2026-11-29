import { authenticateRequest } from "@/auth/authenticate-request";
import { getExternalPrescription } from "@/services/external-prescription-service";
import { createPrivateStoreResponse as createSuccessResponse } from "@/utils/store-response";
import { executeClinicalHandler as executeApiHandler } from "@/utils/error-handler";

// GET /api/external-prescriptions/[prescriptionId]/ - consultar el recurso aplicando autenticación, validaciones y reglas de negocio
export async function GET(request, { params }) {
  return executeApiHandler(async () => {
    const actor = await authenticateRequest(request);
    const { prescriptionId } = await params;
    const branchId = new URL(request.url).searchParams.get("branchId");
    return createSuccessResponse(await getExternalPrescription(prescriptionId, actor, { branchId }));
  });
}
