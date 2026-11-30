"use client";

import { useState, type FormEvent } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { FormControl, FormField, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";

/** Formulario de acceso con Better Auth (correo y contraseña). El registro público está deshabilitado. */
export function LoginForm({ next }: { next: string }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setPending(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/sign-in/email", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: data.get("email"), password: data.get("password") }),
      });
      if (res.ok) {
        window.location.assign(next);
        return;
      }
      setError(res.status === 503 ? "El acceso no está disponible en este momento." : "Correo o contraseña no válidos.");
    } catch {
      setError("No se pudo contactar con el servidor. Inténtalo de nuevo.");
    } finally {
      setPending(false);
    }
  }

  return (
    <Card>
      <CardTitle className="mb-6 text-center">Acceder</CardTitle>
      <form onSubmit={onSubmit} className="space-y-4">
        <FormField>
          <FormLabel>Correo electrónico</FormLabel>
          <FormControl>
            <Input name="email" type="email" required autoComplete="username" />
          </FormControl>
          <FormMessage />
        </FormField>
        <FormField>
          <FormLabel>Contraseña</FormLabel>
          <FormControl>
            <Input name="password" type="password" required autoComplete="current-password" />
          </FormControl>
          <FormMessage />
        </FormField>
        {error ? (
          <Alert variant="destructive">
            <AlertTitle>Error de acceso</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        <Button type="submit" disabled={pending} className="w-full">
          Entrar
        </Button>
        <p className="text-center text-xs text-muted-foreground mt-4">
          ¿No tienes cuenta?{" "}
          <a href="/registro" className="underline underline-offset-4 hover:text-primary">
            Crea una cuenta
          </a>
        </p>
      </form>
    </Card>
  );
}
