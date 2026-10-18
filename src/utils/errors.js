export function coreError(code, message, cause) {
  return Object.assign(new Error(message, cause ? { cause } : undefined), { code });
}

export function errorPayload(error, fallback = "CORE_ERROR") {
  return { code: typeof error.code === "string" ? error.code : fallback, message: error.message ?? String(error) };
}
