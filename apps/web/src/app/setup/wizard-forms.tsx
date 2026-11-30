"use client";

import { useActionState, useState } from "react";
import { completeSetupAction, createOwnerAction, saveInstanceAction, submitSetupToken } from "./actions";
import { INITIAL_STATE } from "./state";
import { LANGUAGES } from "./constants";
import {
  FormControl,
  FormField,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Select, SelectTrigger, SelectContent, SelectItem, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

/* Formularios del asistente. Ningún campo de contraseña o secreto se devuelve al cliente tras enviarlo. */

export function TokenForm() {
  const [state, action, pending] = useActionState(submitSetupToken, INITIAL_STATE);
  return (
    <form action={action} aria-label="Token de instalación" className="space-y-6">
      <FormField>
        <FormLabel htmlFor="setup-token">Token de instalación (SETUP_TOKEN)</FormLabel>
        <FormControl>
          <Input id="setup-token" name="token" type="password" autoComplete="off" required />
        </FormControl>
      </FormField>
      <Button type="submit" disabled={pending}>
        Continuar
      </Button>
      {state.error ? <FormMessage variant="destructive">{state.error}</FormMessage> : null}
    </form>
  );
}

export function OwnerForm() {
  const [state, action, pending] = useActionState(createOwnerAction, INITIAL_STATE);
  // Nombre y correo se mantienen tras un error (React limpia los formularios al terminar la acción).
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  return (
    <form action={action} aria-label="Propietario de la instancia" className="space-y-6">
      <p>Crea la cuenta del propietario. Con ella se entra en /acceso y tiene todos los permisos.</p>
      <FormField>
        <FormLabel htmlFor="owner-name">Nombre</FormLabel>
        <FormControl>
          <Input
            id="owner-name"
            name="name"
            autoComplete="name"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </FormControl>
        {state.fields?.name ? <FormMessage variant="destructive">{state.fields.name}</FormMessage> : null}
      </FormField>
      <FormField>
        <FormLabel htmlFor="owner-email">Correo electrónico</FormLabel>
        <FormControl>
          <Input
            id="owner-email"
            name="email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </FormControl>
        {state.fields?.email ? <FormMessage variant="destructive">{state.fields.email}</FormMessage> : null}
      </FormField>
      <FormField>
        <FormLabel htmlFor="owner-password">Contraseña (mínimo 12 caracteres)</FormLabel>
        <FormControl>
          <Input
            id="owner-password"
            name="password"
            type="password"
            autoComplete="new-password"
            minLength={12}
            required
          />
        </FormControl>
        {state.fields?.password ? (
          <FormMessage variant="destructive">{state.fields.password}</FormMessage>
        ) : null}
      </FormField>
      <Button type="submit" disabled={pending}>
        Crear propietario
      </Button>
      {state.error ? <FormMessage variant="destructive">{state.error}</FormMessage> : null}
    </form>
  );
}

export function InstanceForm() {
  const [state, action, pending] = useActionState(saveInstanceAction, INITIAL_STATE);
  const [timezone, setTimezone] = useState("Europe/Madrid");
  const [instanceName, setInstanceName] = useState("");
  const [agencyName, setAgencyName] = useState("");
  return (
    <form action={action} aria-label="Datos de la instancia" className="space-y-6">
      <FormField>
        <FormLabel htmlFor="inst-name">Nombre de la instancia</FormLabel>
        <FormControl>
          <Input
            id="inst-name"
            name="instanceName"
            required
            value={instanceName}
            onChange={(e) => setInstanceName(e.target.value)}
          />
        </FormControl>
        {state.fields?.instanceName ? (
          <FormMessage variant="destructive">{state.fields.instanceName}</FormMessage>
        ) : null}
      </FormField>
      <FormField>
        <FormLabel htmlFor="inst-agency">Nombre de la agencia</FormLabel>
        <FormControl>
          <Input
            id="inst-agency"
            name="agencyName"
            required
            value={agencyName}
            onChange={(e) => setAgencyName(e.target.value)}
          />
        </FormControl>
        {state.fields?.agencyName ? (
          <FormMessage variant="destructive">{state.fields.agencyName}</FormMessage>
        ) : null}
      </FormField>
      <FormField>
        <FormLabel htmlFor="inst-tz">Zona horaria (IANA, p. ej. Europe/Madrid)</FormLabel>
        <FormControl>
          <Input
            id="inst-tz"
            name="timezone"
            required
            value={timezone}
            onChange={(e) => setTimezone(e.target.value)}
          />
        </FormControl>
        {state.fields?.timezone ? (
          <FormMessage variant="destructive">{state.fields.timezone}</FormMessage>
        ) : null}
      </FormField>
      <FormField>
        <FormLabel htmlFor="inst-lang">Idioma</FormLabel>
        <FormControl>
          <Select name="language" defaultValue="es">
            <SelectTrigger id="inst-lang">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {LANGUAGES.map((l) => (
                <SelectItem key={l.value} value={l.value}>
                  {l.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FormControl>
        {state.fields?.language ? (
          <FormMessage variant="destructive">{state.fields.language}</FormMessage>
        ) : null}
      </FormField>
      <Button type="submit" disabled={pending}>
        Guardar datos
      </Button>
      {state.error ? <FormMessage variant="destructive">{state.error}</FormMessage> : null}
    </form>
  );
}

export function CloseForm() {
  const [state, action, pending] = useActionState(completeSetupAction, INITIAL_STATE);
  if (state.closed) {
    return (
      <section aria-label="Instalación completada" className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle>Instalación completada</CardTitle>
          </CardHeader>
          <CardContent>
            <Alert variant="success">
              <AlertTitle>Instalación completada</AlertTitle>
              <AlertDescription>
                Retira <code>SETUP_TOKEN</code> de Vercel: la aplicación ya no lo usa. Después, <code>/setup</code> responde 404.{" "}
                Inicia sesión en <a href="/acceso">/acceso</a> para administrar canales e IA.
              </AlertDescription>
            </Alert>
          </CardContent>
        </Card>
      </section>
    );
  }
  return (
    <form action={action} aria-label="Cerrar instalación" className="space-y-6">
      <Button type="submit" disabled={pending}>
        Finalizar instalación
      </Button>
      {state.error ? <FormMessage variant="destructive">{state.error}</FormMessage> : null}
    </form>
  );
}
