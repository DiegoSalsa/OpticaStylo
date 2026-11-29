import { createHash } from "node:crypto";

import { operationBranch } from "../auth/branch-identity.js";
import { PERMISSIONS } from "../auth/permissions.js";
import {saleBranchScope} from "../auth/sale-branch-access.js";
import {canAccessExternalPrescription} from "../repositories/external-prescription-repository.js";
import { requirePermissions } from "../auth/require-permission.js";
import { getCloudinaryMediaGateway } from "../integrations/media/cloudinary-media-gateway.js";
import { readPrescriptionImage } from "../integrations/prescriptions/prescription-reader.js";
import {
  createPointOfSaleExternalPrescription as createPosPrescriptionRepository,
  findExternalPrescriptionById,
  findExternalPrescriptionFileById,
  listExternalPrescriptionsByPatient,
  listExternalPrescriptionsByCustomer,
} from "../repositories/external-prescription-repository.js";
import { findPatientById } from "../repositories/patient-repository.js";
import { AppError } from "../utils/app-error.js";
import { validatePatientId } from "../validations/patient-validation.js";
import {
  validateExternalPrescriptionData,
  validateExternalPrescriptionId,
  validatePrescriptionImage,
  validatePrescriptionImageBytes,
} from "../validations/store-validation.js";

function notFound() {
  throw new AppError({
    code: "EXTERNAL_PRESCRIPTION_NOT_FOUND",
    message: "No se encontró la receta externa.",
    status: 404,
  });
}

function normalizeNotes(value) {
  if (value == null || value === "") return null;
  const notes = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
  if (!notes || notes.length > 1000) {
    throw new AppError({
      code: "INVALID_PRESCRIPTION_DATA",
      message: "Las notas de la receta no pueden superar 1000 caracteres.",
      status: 400,
    });
  }
  return notes;
}

async function ensurePatient(patientId, dependencies, actor) {
  const id = validatePatientId(patientId);
  const patient = await (dependencies.findPatientById ? dependencies.findPatientById(id) : findPatientById(id, actor));
  if (!patient) {
    throw new AppError({ code: "PATIENT_NOT_FOUND", message: "No se encontró el paciente.", status: 404 });
  }
  return id;
}

async function createWithRepository(data, actor, dependencies) {
  const result = await (
    dependencies.createPrescription ?? createPosPrescriptionRepository
  )(data, actor.userId);
  if (result.reason === "CUSTOMER_NOT_FOUND") {
    throw new AppError({ code: "CUSTOMER_NOT_FOUND", message: "No se encontró el cliente.", status: 404 });
  }
  if (result.reason === "PATIENT_NOT_FOUND") {
    throw new AppError({ code: "PATIENT_NOT_FOUND", message: "No se encontró el paciente.", status: 404 });
  }
  return result.prescription;
}

async function uploadPrescriptionImage(image, dependencies) {
  const data = validatePrescriptionImageBytes(
    Buffer.from(await image.file.arrayBuffer()),
    image.mediaType,
  );
  if (data.length !== image.size) {
    throw new AppError({ code: "INVALID_PRESCRIPTION_IMAGE", message: "El tamaño recibido no coincide con el archivo declarado.", status: 400 });
  }
  const cloudinary = await (dependencies.mediaGateway ?? getCloudinaryMediaGateway())
    .uploadPrivatePrescription({ data });
  return {
    cloudinary,
    data: null,
    filename: image.filename,
    mediaType: image.mediaType,
    sha256: createHash("sha256").update(data).digest("hex"),
    size: data.length,
  };
}

async function readPrescriptionImageDraft(image, dependencies) {
  const data = validatePrescriptionImageBytes(
    Buffer.from(await image.file.arrayBuffer()),
    image.mediaType,
  );
  if (data.length !== image.size) {
    throw new AppError({
      code: "INVALID_PRESCRIPTION_IMAGE",
      message: "El tamaño recibido no coincide con el archivo declarado.",
      status: 400,
    });
  }
  return (dependencies.readImage ?? readPrescriptionImage)({
    data,
    mediaType: image.mediaType,
  });
}

async function createUploadedPrescription(data, actor, dependencies) {
  try {
    return await createWithRepository(data, actor, dependencies);
  } catch (error) {
    if (data.cloudinary) {
      await (dependencies.mediaGateway ?? getCloudinaryMediaGateway())
        .deletePrivatePrescription(data.cloudinary);
    }
    throw error;
  }
}

export async function createPointOfSaleExternalPrescription(input, actor, dependencies = {}) {
  requirePermissions(actor, [PERMISSIONS.SALES_CREATE]);
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new AppError({ code: "INVALID_PRESCRIPTION_IMAGE", message: "Los datos de la receta no son válidos.", status: 400 });
  }
  const customerId = validateExternalPrescriptionId(input.customerId);
  const branchId = dependencies.createPrescription ? undefined : await operationBranch(actor, input.branchId);
  const patientId = await ensurePatient(input.patientId, dependencies, branchId ? { ...actor, activeBranchId: branchId } : actor);
  const confirmedData = validateExternalPrescriptionData(input.confirmedData);
  let file = { data: null, filename: null, mediaType: null, sha256: null, size: null, source: "MANUAL" };
  if (input.image) {
    const image = validatePrescriptionImage(input.image);
    file = {
      ...(await uploadPrescriptionImage(image, dependencies)),
      source: "IMAGE",
    };
  }
  return createUploadedPrescription({
    ...file,
    ...(branchId && { branchId }),
    confirmedAt: dependencies.currentDate ?? new Date(),
    confirmedData,
    customerId,
    patientId,
  }, actor, dependencies);
}

export async function readPointOfSaleExternalPrescriptionImage(input, actor, dependencies = {}) {
  requirePermissions(actor, [PERMISSIONS.SALES_CREATE]);
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new AppError({
      code: "INVALID_PRESCRIPTION_IMAGE",
      message: "Debe adjuntar una imagen de receta para leerla.",
      status: 400,
    });
  }
  return readPrescriptionImageDraft(validatePrescriptionImage(input.image), dependencies);
}

export async function createExternalPrescription(input, actor, dependencies = {}) {
  requirePermissions(actor, [PERMISSIONS.SALES_CREATE]);
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new AppError({ code: "INVALID_PRESCRIPTION_DATA", message: "Los datos de la receta no son válidos.", status: 400 });
  }
  const customerId = validateExternalPrescriptionId(input.customerId);
  const branchId = dependencies.createPrescription ? undefined : await operationBranch(actor, input.branchId);
  const patientId = await ensurePatient(input.patientId, dependencies, branchId ? { ...actor, activeBranchId: branchId } : actor);
  const source = typeof input.source === "string" ? input.source.trim().toUpperCase() : "";
  const confirmedAt = dependencies.currentDate ?? new Date();
  if (source === "MANUAL") {
    return createWithRepository({
      ...(branchId && { branchId }), confirmedAt,
      confirmedData: validateExternalPrescriptionData(input.data),
      customerId,
      data: null,
      filename: null,
      mediaType: null,
      patientId,
      sha256: null,
      size: null,
      source,
    }, actor, dependencies);
  }
  if (source === "IMAGE") {
    const image = validatePrescriptionImage(input.file);
    return createUploadedPrescription({
      ...(branchId && { branchId }), confirmedAt,
      confirmedData: { notes: normalizeNotes(input.notes) },
      customerId,
      ...(await uploadPrescriptionImage(image, dependencies)),
      patientId,
      source,
    }, actor, dependencies);
  }
  throw new AppError({ code: "INVALID_PRESCRIPTION_SOURCE", message: "La receta externa debe registrarse manualmente o mediante imagen.", status: 400 });
}

export async function getExternalPrescriptionList(searchParams, actor, dependencies = {}) {
  requirePermissions(actor, [PERMISSIONS.SALES_READ]);
  if (searchParams.has("customerId")) {
    let pagination;
    if(searchParams.has("page")){
      const page=Number(searchParams.get("page")),pageSize=Number(searchParams.get("pageSize")??20);
      if(!Number.isSafeInteger(page)||page<1||page>100000||!Number.isInteger(pageSize)||pageSize<1||pageSize>50)throw new AppError({code:"INVALID_PRESCRIPTION_PAGE",message:"La página de recetas no es válida.",status:400});
      pagination={page,pageSize};
    }
    return (dependencies.listByCustomer ?? listExternalPrescriptionsByCustomer)(validateExternalPrescriptionId(searchParams.get("customerId")),dependencies.listByCustomer?undefined:await saleBranchScope(actor),pagination);
  }
  const patientId = await ensurePatient(searchParams.get("patientId"), dependencies, actor);
  return (dependencies.listByPatient ?? listExternalPrescriptionsByPatient)(patientId,dependencies.listByPatient?undefined:await saleBranchScope(actor));
}

export async function getExternalPrescription(id, actor, dependencies = {}) {
  requirePermissions(actor, [PERMISSIONS.SALES_READ]);
  const prescriptionId = validateExternalPrescriptionId(id);
  if (!dependencies.findPrescription) {
    const branchId = dependencies.branchId ? await operationBranch(actor, dependencies.branchId) : null;
    if (!await canAccessExternalPrescription(prescriptionId, await saleBranchScope(actor, branchId))) notFound();
  }
  const prescription = await (dependencies.findPrescription ?? findExternalPrescriptionById)(prescriptionId);
  if (!prescription) notFound();
  return prescription;
}

export async function getExternalPrescriptionFile(id, actor, dependencies = {}) {
  requirePermissions(actor, [PERMISSIONS.SALES_READ]);
  if(!dependencies.findFile&&!await canAccessExternalPrescription(validateExternalPrescriptionId(id),await saleBranchScope(actor)))notFound();
  const file = await (dependencies.findFile ?? findExternalPrescriptionFileById)(
    validateExternalPrescriptionId(id),
  );
  if (!file) notFound();
  if (!file.cloudinary) return file;
  const data = await (dependencies.mediaGateway ?? getCloudinaryMediaGateway())
    .downloadPrivatePrescription(file.cloudinary);
  return { ...file, data };
}
