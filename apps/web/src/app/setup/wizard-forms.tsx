"use client";

import { useActionState, useRef, useState } from "react";
import { completeSetupAction, createOwnerAction, saveInstanceAction, submitSetupToken } from "./actions";
import { INITIAL_STATE } from "./state";
import { LANGUAGES } from "./constants";
import { strings } from "@/lib/strings";
import { FormControl, FormField, FormLabel, FormMessage, useFocusFirstInvalid } from "@/components/ui/form";
import { Select, SelectTrigger, SelectContent, SelectGroup, SelectItem, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, AlertDescription } from "@/components/ui/alert";

/*
 * Formularios del asistente. Ningún campo de contraseña o secreto se devuelve al cliente tras enviarlo.
 * Cada campo: etiqueta visible, ayuda bajo el campo, error junto al campo (`aria-invalid`,
 * `aria-describedby`). Tras un error el foco va al primer campo inválido.
 */
const COPY = strings.setup;

/** Atributos de accesibilidad de un campo según el error de la acción. */
function fieldA11y(fields: Record<string, string> | undefined, name: string, hasHelp: boolean) {
  const error = fields?.[name];
  const ids = [hasHelp ? `${name}-help` : null, error ? `${name}-error` : null].filter(Boolean).join(" ");
  return {
    "aria-invalid": error ? (true as const) : undefined,
    "aria-describedby": ids || undefined,
  };
}

export function TokenForm() {
  const [state, action, pending] = useActionState(submitSetupToken, INITIAL_STATE);
  return (
    <form action={action} aria-label={COPY.tokenFormLabel} className="space-y-6">
      <FormField>
        <FormLabel htmlFor="setup-token">{COPY.tokenLabel}</FormLabel>
        <FormControl>
          <Input id="setup-token" name="token" type="password" autoComplete="off" required aria-describedby="setup-token-help" />
        </FormControl>
        <FormMessage id="setup-token-help">{COPY.tokenHelp}</FormMessage>
      </FormField>
      <Button type="submit" disabled={pending}>
        {COPY.continue}
      </Button>
      {state.error ? <FormMessage variant="destructive">{state.error}</FormMessage> : null}
    </form>
  );
}

export function OwnerForm() {
  const [state, action, pending] = useActionState(createOwnerAction, INITIAL_STATE);
  const formRef = useRef<HTMLFormElement>(null);
  useFocusFirstInvalid(formRef, state.fields);
  // Nombre y correo se mantienen tras un error (React limpia los formularios al terminar la acción).
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  return (
    <form ref={formRef} action={action} aria-label={COPY.ownerFormLabel} className="space-y-6">
      <p>{COPY.ownerIntro}</p>
      <FormField>
        <FormLabel htmlFor="owner-name">{COPY.ownerName}</FormLabel>
        <FormControl>
          <Input
            id="owner-name"
            name="name"
            autoComplete="name"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            {...fieldA11y(state.fields, "name", false)}
          />
        </FormControl>
        {state.fields?.name ? <FormMessage id="name-error" variant="destructive">{state.fields.name}</FormMessage> : null}
      </FormField>
      <FormField>
        <FormLabel htmlFor="owner-email">{COPY.ownerEmail}</FormLabel>
        <FormControl>
          <Input
            id="owner-email"
            name="email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            {...fieldA11y(state.fields, "email", true)}
          />
        </FormControl>
        <FormMessage id="email-help">{COPY.ownerEmailHelp}</FormMessage>
        {state.fields?.email ? <FormMessage id="email-error" variant="destructive">{state.fields.email}</FormMessage> : null}
      </FormField>
      <FormField>
        <FormLabel htmlFor="owner-password">{COPY.ownerPassword}</FormLabel>
        <FormControl>
          <Input
            id="owner-password"
            name="password"
            type="password"
            autoComplete="new-password"
            minLength={12}
            required
            {...fieldA11y(state.fields, "password", false)}
          />
        </FormControl>
        {state.fields?.password ? <FormMessage id="password-error" variant="destructive">{state.fields.password}</FormMessage> : null}
      </FormField>
      <Button type="submit" disabled={pending}>
        {COPY.createOwner}
      </Button>
      {state.error ? <FormMessage variant="destructive">{state.error}</FormMessage> : null}
    </form>
  );
}

export function InstanceForm() {
  const [state, action, pending] = useActionState(saveInstanceAction, INITIAL_STATE);
  const formRef = useRef<HTMLFormElement>(null);
  useFocusFirstInvalid(formRef, state.fields);
  const [timezone, setTimezone] = useState("Europe/Madrid");
  const [instanceName, setInstanceName] = useState("");
  const [agencyName, setAgencyName] = useState("");
  // El idioma viaja en un input oculto con estado: el select de Radix no enviaba su valor en este formulario
  // y el formulario se reinicia tras cada acción.
  const [language, setLanguage] = useState("es");
  return (
    <form ref={formRef} action={action} aria-label={COPY.instanceFormLabel} className="space-y-6">
      <FormField>
        <FormLabel htmlFor="inst-name">{COPY.instanceName}</FormLabel>
        <FormControl>
          <Input
            id="inst-name"
            name="instanceName"
            required
            value={instanceName}
            onChange={(e) => setInstanceName(e.target.value)}
            {...fieldA11y(state.fields, "instanceName", false)}
          />
        </FormControl>
        {state.fields?.instanceName ? <FormMessage id="instanceName-error" variant="destructive">{state.fields.instanceName}</FormMessage> : null}
      </FormField>
      <FormField>
        <FormLabel htmlFor="inst-agency">{COPY.agencyName}</FormLabel>
        <FormControl>
          <Input
            id="inst-agency"
            name="agencyName"
            required
            value={agencyName}
            onChange={(e) => setAgencyName(e.target.value)}
            {...fieldA11y(state.fields, "agencyName", false)}
          />
        </FormControl>
        {state.fields?.agencyName ? <FormMessage id="agencyName-error" variant="destructive">{state.fields.agencyName}</FormMessage> : null}
      </FormField>
      <FormField>
        <FormLabel htmlFor="inst-tz">{COPY.timezoneLabel}</FormLabel>
        <FormControl>
          <Input
            id="inst-tz"
            name="timezone"
            required
            value={timezone}
            onChange={(e) => setTimezone(e.target.value)}
            {...fieldA11y(state.fields, "timezone", false)}
          />
        </FormControl>
        {state.fields?.timezone ? <FormMessage id="timezone-error" variant="destructive">{state.fields.timezone}</FormMessage> : null}
      </FormField>
      <FormField>
        <FormLabel htmlFor="inst-lang">{COPY.language}</FormLabel>
        <FormControl>
          <input type="hidden" name="language" value={language} />
          <Select value={language} onValueChange={setLanguage}>
            <SelectTrigger id="inst-lang" {...fieldA11y(state.fields, "language", false)}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {LANGUAGES.map((l) => (
                  <SelectItem key={l.value} value={l.value}>
                    {l.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </FormControl>
        {state.fields?.language ? <FormMessage id="language-error" variant="destructive">{state.fields.language}</FormMessage> : null}
      </FormField>
      <Button type="submit" disabled={pending}>
        {COPY.saveInstance}
      </Button>
      {state.error ? <FormMessage variant="destructive">{state.error}</FormMessage> : null}
    </form>
  );
}

export function CloseForm() {
  const [state, action, pending] = useActionState(completeSetupAction, INITIAL_STATE);
  if (state.closed) {
    return (
      <section aria-label={COPY.doneTitle} className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle>{COPY.doneTitle}</CardTitle>
          </CardHeader>
          <CardContent>
            <Alert variant="success">
              <AlertDescription>
                {COPY.doneRemove}{" "}
                <a href="/acceso" className="underline">{COPY.doneLogin}</a>
              </AlertDescription>
            </Alert>
          </CardContent>
        </Card>
      </section>
    );
  }
  return (
    <form action={action} aria-label={COPY.closeFormLabel} className="space-y-6">
      <Button type="submit" disabled={pending}>
        {COPY.finish}
      </Button>
      {state.error ? <FormMessage variant="destructive">{state.error}</FormMessage> : null}
    </form>
  );
}
