/** Mensaje de error de un campo (o general) de un formulario de administración. */
export function ErrorText({ state, field }: { state: { error?: string; fields?: Record<string, string> }; field?: string }) {
  const message = field ? state.fields?.[field] : state.error;
  return message ? (
    <p role="alert" className="text-destructive my-1">
      {message}
    </p>
  ) : null;
}
