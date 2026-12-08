const localRuntime = process.env.NEXT_PUBLIC_VTO_RUNTIME_LOCAL === "true";

export const MEDIAPIPE_WASM_URL = localRuntime
  ? "/virtual-try-on/runtime/wasm"
  : "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.0.1/wasm";
export const FACE_LANDMARKER_MODEL_URL = localRuntime
  ? "/virtual-try-on/runtime/face_landmarker.task"
  : "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";

// Recurso de muestra libre del pipeline. No representa un catálogo comercial.
export const DEMO_3D_GLASSES = Object.freeze({
  name: "Harley-Davidson HD0896",
  sku: "HD0896-001",
  modelUrl: "/virtual-try-on/models/Harley-Davidson_HD0896_001_V4_definitivo.glb",
  metadataUrl: "/virtual-try-on/models/Harley-Davidson_HD0896_001_V4_definitivo.tryon.json",
});

export const RB2140_3D_GLASSES = Object.freeze({
  assetId: "rb2140-901-50-v2.19",
  isDemo: true,
  lensOpacity: 0.85,
  lensTintStrength: 0.05,
  name: "Ray-Ban Original Wayfarer RB2140",
  sku: "RB2140-901-50",
  modelUrl: "/virtual-try-on/models/RB2140-901-50-v2.19.glb",
  metadataUrl: "/virtual-try-on/models/RB2140-901-50-v2.19.tryon.json",
});

export const BUILT_IN_3D_GLASSES = Object.freeze([
  RB2140_3D_GLASSES,
  Object.freeze({ ...DEMO_3D_GLASSES, assetId: "demo", isDemo: true }),
  Object.freeze({
    assetId: "guess-gu50126-005-v0.4.0",
    licenseCode: "OWNED_BY_OPTICA_STYLO",
    name: "GUESS GU50126 005",
    sku: "ROM-D1944C66DDFC799F4BF9",
    modelUrl: "/virtual-try-on/models/guess-gu50126-005-v0.4.0.glb",
    metadataUrl: "/virtual-try-on/models/guess-gu50126-005-v0.4.0.tryon.json",
  }),
  Object.freeze({
    assetId: "guess-gu50126-052-v0.1.0",
    licenseCode: "OWNED_BY_OPTICA_STYLO",
    name: "GUESS GU50126 052",
    sku: "ROM-3AFB99B904DE6ED5F436",
    modelUrl: "/virtual-try-on/models/guess-gu50126-052-v0.1.0.glb",
    metadataUrl: "/virtual-try-on/models/guess-gu50126-052-v0.1.0.tryon.json",
  }),
]);

export const FACE_LANDMARK_INDICES = Object.freeze({
  LEFT_EYE_OUTER: 33,
  RIGHT_EYE_OUTER: 263,
  LEFT_EYE_INNER: 133,
  RIGHT_EYE_INNER: 362,
  NOSE_BRIDGE: 6,
  NOSE_TIP: 1,
  FOREHEAD: 10,
  CHIN: 152,
  LEFT_EAR: 234,
  RIGHT_EAR: 454,
  LEFT_TEMPLE: 127,
  RIGHT_TEMPLE: 356,
});
