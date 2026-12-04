export function modelSpec(manifest, name, precision = "fp32") {
  if (!["fp32", "q8"].includes(precision))
    throw new Error("Invalid model precision.");
  if (precision === "q8" && name === "generate-low")
    throw new Error(
      "Q8 currently requires the Desktop GPU profile. Use FP32 for lower-buffer mode.",
    );
  if (precision === "q8" && name === "generate") {
    const spec = manifest.precisions?.q8?.models?.generate;
    if (!spec)
      throw new Error("Q8 model assets are unavailable. Refresh the page.");
    return spec;
  }
  if (!Object.hasOwn(manifest.model_weights, name))
    throw new Error(`Unknown model: ${name}`);
  return {
    graph: `models/${name}.onnx`,
    weights: manifest.model_weights[name].map((path) => ({
      path,
      asset: `models/${path}`,
    })),
  };
}

export function precisionManifest(manifest, precision = "fp32") {
  if (!["fp32", "q8"].includes(precision))
    throw new Error("Invalid model precision.");
  const required = new Set(
    Object.keys(manifest.files).filter(
      (path) =>
        path.startsWith("vendor/") ||
        (path.startsWith("seed/") &&
          (precision === "fp32" || path !== "seed/noise-low.f32")),
    ),
  );
  for (const name of Object.keys(manifest.model_weights)) {
    if (precision === "q8" && name === "generate-low") continue;
    const spec = modelSpec(manifest, name, precision);
    required.add(spec.graph);
    for (const weight of spec.weights) required.add(weight.asset);
  }
  const files = {};
  for (const path of required) {
    if (!manifest.files[path])
      throw new Error(`Missing ${precision} asset: ${path}`);
    files[path] = manifest.files[path];
  }
  return { ...manifest, files };
}
