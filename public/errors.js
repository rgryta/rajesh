export function errorText(error) {
  const message =
    typeof error?.message === "string"
      ? `${error.name || "Error"}: ${error.message}`
      : String(error);
  const stack = typeof error?.stack === "string" ? error.stack : "";
  return stack
    ? stack.includes(message)
      ? stack
      : `${message}\n${stack}`
    : message;
}
