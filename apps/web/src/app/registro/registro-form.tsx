"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Card, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FormControl, FormField, FormLabel, FormMessage } from "@/components/ui/form";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { strings } from "@/lib/strings";

const COPY = strings.auth;

/**
 * Formulario de primer uso: nombre de la organización, tu nombre, correo y contraseña (mínimo 12).
 * Tras crearla entra con esa misma cuenta y lleva a /canales para enlazar los canales.
 */
export function RegistroForm() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const email = String(data.get("email") ?? "").trim();
    const password = String(data.get("password") ?? "");
    setPending(true);
    setError(null);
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
        const json = (await res.json().catch(() => ({}))) as { error?: string };
        setError(json.error || COPY.registerFallback);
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
      <form onSubmit={onSubmit} aria-label={COPY.registerFormLabel} className="space-y-6">
        <FormField>
          <FormLabel htmlFor="reg-organization">{COPY.organizationName}</FormLabel>
          <FormControl>
            <Input id="reg-organization" name="organizationName" type="text" required minLength={2} autoComplete="organization" />
          </FormControl>
          <FormMessage />
        </FormField>
        <FormField>
          <FormLabel htmlFor="reg-name">{COPY.name}</FormLabel>
          <FormControl>
            <Input id="reg-name" name="name" type="text" required minLength={2} autoComplete="name" />
          </FormControl>
          <FormMessage />
        </FormField>
        <FormField>
          <FormLabel htmlFor="reg-email">{COPY.email}</FormLabel>
          <FormControl>
            <Input id="reg-email" name="email" type="email" required autoComplete="username" />
          </FormControl>
          <FormMessage />
        </FormField>
        <FormField>
          <FormLabel htmlFor="reg-password">{COPY.registerPassword}</FormLabel>
          <FormControl>
            <Input id="reg-password" name="password" type="password" required minLength={12} autoComplete="new-password" />
          </FormControl>
          <FormMessage />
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
