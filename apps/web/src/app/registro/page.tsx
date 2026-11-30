"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Card, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FormControl, FormField, FormLabel, FormMessage } from "@/components/ui/form";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

/** Página de registro público. Crea una cuenta de usuario y su membresía en una organización. */
export default function RegistroPage() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setPending(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email: data.get("email"),
          password: data.get("password"),
          name: data.get("name"),
          organizationName: data.get("organizationName"),
        }),
      });
      if (!res.ok) {
        const json = (await res.json().catch(() => ({}))) as { error?: string };
        setError(json.error || "No se pudo crear la cuenta.");
        return;
      }
      router.push("/acceso");
    } catch {
      setError("No se pudo contactar con el servidor. Inténtalo de nuevo.");
    } finally {
      setPending(false);
    }
  }

  return (
    <Card className="p-6">
      <CardTitle className="mb-6 text-center">Crear cuenta</CardTitle>
      <form onSubmit={onSubmit} aria-label="Registro de cuenta" className="space-y-6">
        <FormField>
          <FormLabel htmlFor="reg-name">Nombre</FormLabel>
          <FormControl>
            <Input id="reg-name" name="name" type="text" required autoComplete="name" />
          </FormControl>
          <FormMessage />
        </FormField>
        <FormField>
          <FormLabel htmlFor="reg-email">Correo electrónico</FormLabel>
          <FormControl>
            <Input id="reg-email" name="email" type="email" required autoComplete="username" />
          </FormControl>
          <FormMessage />
        </FormField>
        <FormField>
          <FormLabel htmlFor="reg-organization">Nombre de la organización</FormLabel>
          <FormControl>
            <Input
              id="reg-organization"
              name="organizationName"
              type="text"
              required
              autoComplete="organization"
              defaultValue="Mi organización"
            />
          </FormControl>
          <FormMessage />
        </FormField>
        <FormField>
          <FormLabel htmlFor="reg-password">Contraseña (mínimo 12 caracteres)</FormLabel>
          <FormControl>
            <Input id="reg-password" name="password" type="password" required autoComplete="new-password" />
          </FormControl>
          <FormMessage />
        </FormField>
        {error ? (
          <Alert variant="destructive">
            <AlertTitle>Error al crear la cuenta</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        <Button type="submit" disabled={pending} className="w-full">
          {pending ? "Creando…" : "Crear cuenta"}
        </Button>
      </form>
      <p className="text-center text-xs text-muted-foreground mt-4">
        ¿Ya tienes cuenta?{" "}
        <a href="/acceso" className="underline underline-offset-4 hover:text-primary">
          Inicia sesión
        </a>
      </p>
    </Card>
  );
}
