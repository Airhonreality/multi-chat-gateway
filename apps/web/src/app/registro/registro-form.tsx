"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Card, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FormControl, FormField, FormLabel, FormMessage } from "@/components/ui/form";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { strings } from "@/lib/strings";
import { leerErroresDeRespuesta, type RegistroCampo, type RegistroFieldErrors } from "./registro-errors";

const COPY = strings.auth;

/** Id del mensaje de error de cada campo (lo referencia `aria-describedby`). */
function errorId(campo: RegistroCampo): string {
  return `reg-${campo}-error`;
}

/**
 * Formulario de primer uso: nombre de la organización, tu nombre, correo y contraseña (mínimo 12).
 * Tras crearla entra con esa misma cuenta y lleva a /canales para enlazar los canales.
 * Los errores del servidor se muestran junto a su campo; el aviso general solo cubre fallos sin campo.
 */
export function RegistroForm() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<RegistroFieldErrors>({});
  const [pending, setPending] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const email = String(data.get("email") ?? "").trim();
    const password = String(data.get("password") ?? "");
    setPending(true);
    setError(null);
    setFieldErrors({});
    try {
      const res = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          organizationName: data.get("organizationName"),
          name: data.get("name"),
          email,
          password,
        }),
      });
      if (!res.ok) {
        const json: unknown = await res.json().catch(() => null);
        const porCampo = leerErroresDeRespuesta(json);
        if (Object.keys(porCampo).length > 0) {
          setFieldErrors(porCampo);
          const primero = (Object.keys(porCampo)[0] ?? "organizationName") as RegistroCampo;
          document.getElementById(`reg-${primero === "organizationName" ? "organization" : primero}`)?.focus();
          return;
        }
        const resumen = typeof json === "object" && json !== null && "error" in json ? (json as { error?: unknown }).error : undefined;
        setError(typeof resumen === "string" && resumen ? resumen : COPY.registerFallback);
        // Si ya existe la organización, esta pantalla ya no sirve: se vuelve al acceso.
        if (res.status === 409) router.replace("/acceso?motivo=organizacion-existente");
        return;
      }
      const login = await fetch("/api/auth/sign-in/email", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      if (!login.ok) {
        setError(COPY.registerSignInFailed);
        return;
      }
      // Igual que el acceso normal: la cookie de sesión ya está puesta; la siguiente carga la lee el servidor.
      window.location.assign("/canales");
    } catch {
      setError(COPY.network);
    } finally {
      setPending(false);
    }
  }

  return (
    <Card className="p-6">
      <CardTitle className="mb-2 text-center">{COPY.registerTitle}</CardTitle>
      <p className="mb-6 text-center text-sm text-muted-foreground">{COPY.registerIntro}</p>
      <form onSubmit={onSubmit} noValidate aria-label={COPY.registerFormLabel} className="space-y-6">
        <FormField>
          <FormLabel htmlFor="reg-organization">{COPY.organizationName}</FormLabel>
          <FormControl>
            <Input
              id="reg-organization"
              name="organizationName"
              type="text"
              required
              minLength={2}
              autoComplete="organization"
              aria-invalid={fieldErrors.organizationName ? true : undefined}
              aria-describedby={fieldErrors.organizationName ? errorId("organizationName") : undefined}
            />
          </FormControl>
          {fieldErrors.organizationName ? (
            <FormMessage id={errorId("organizationName")} variant="destructive">
              {fieldErrors.organizationName}
            </FormMessage>
          ) : null}
        </FormField>
        <FormField>
          <FormLabel htmlFor="reg-name">{COPY.name}</FormLabel>
          <FormControl>
            <Input
              id="reg-name"
              name="name"
              type="text"
              required
              minLength={2}
              autoComplete="name"
              aria-invalid={fieldErrors.name ? true : undefined}
              aria-describedby={fieldErrors.name ? errorId("name") : undefined}
            />
          </FormControl>
          {fieldErrors.name ? (
            <FormMessage id={errorId("name")} variant="destructive">
              {fieldErrors.name}
            </FormMessage>
          ) : null}
        </FormField>
        <FormField>
          <FormLabel htmlFor="reg-email">{COPY.email}</FormLabel>
          <FormControl>
            <Input
              id="reg-email"
              name="email"
              type="email"
              inputMode="email"
              autoCapitalize="none"
              spellCheck={false}
              required
              autoComplete="username"
              aria-invalid={fieldErrors.email ? true : undefined}
              aria-describedby={fieldErrors.email ? errorId("email") : undefined}
            />
          </FormControl>
          {fieldErrors.email ? (
            <FormMessage id={errorId("email")} variant="destructive">
              {fieldErrors.email}
            </FormMessage>
          ) : null}
        </FormField>
        <FormField>
          <FormLabel htmlFor="reg-password">{COPY.registerPassword}</FormLabel>
          <FormControl>
            <Input
              id="reg-password"
              name="password"
              type="password"
              required
              minLength={12}
              autoComplete="new-password"
              aria-invalid={fieldErrors.password ? true : undefined}
              aria-describedby={fieldErrors.password ? errorId("password") : undefined}
            />
          </FormControl>
          {fieldErrors.password ? (
            <FormMessage id={errorId("password")} variant="destructive">
              {fieldErrors.password}
            </FormMessage>
          ) : null}
        </FormField>
        {error ? (
          <Alert variant="destructive">
            <AlertTitle>{COPY.registerErrorTitle}</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        <Button type="submit" disabled={pending} className="w-full">
          {pending ? COPY.registerPending : COPY.registerSubmit}
        </Button>
      </form>
    </Card>
  );
}
