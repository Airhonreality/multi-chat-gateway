/** Mensaje de error de un campo (o general) de un formulario de administración. */
export function ErrorText({ state, field }: { state: { error?: string; fields?: Record<string, string> }; field?: string }) {
  const message = field ? state.fields?.[field] : state.error;
  return message ? (
    <p role="alert" style={{ color: "#b00020", margin: "4px 0" }}>
      {message}
    </p>
  ) : null;
}
