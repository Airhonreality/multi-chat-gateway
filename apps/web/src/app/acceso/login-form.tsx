"use client";

import { useRef, useState, type FormEvent } from "react";
import { AlertCircle, Info } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { FormControl, FormField, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { strings } from "@/lib/strings";
import {
  describeSignInFailure,
  installationPendingNotice,
  organizationExistsNotice,
  sessionExpiredNotice,
  validateLoginFields,
  type LoginFieldErrors,
  type LoginNotice,
} from "./auth-errors";

const COPY = strings.auth;

/** Aviso con icono y título. Error: rojo. Notice: neutral. Siempre con texto. */
function NoticeBox({ notice }: { notice: LoginNotice }) {
  const isError = notice.tone === "error";
  const Icon = isError ? AlertCircle : Info;
  return (
    <Alert
      variant={isError ? "destructive" : "info"}
      role={isError ? "alert" : "status"}
      className="flex items-start gap-3 p-4"
    >
      <Icon aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
      <div className="min-w-0 space-y-1">
        <AlertTitle>{notice.title}</AlertTitle>
        <AlertDescription className="leading-snug">{notice.message}</AlertDescription>
        {notice.code ? <p className="text-xs opacity-80">{COPY.errorCode(notice.code)}</p> : null}
        {notice.action ? (
          <a href={notice.action.href} className="inline-block pt-1 text-sm font-medium underline underline-offset-4">
            {notice.action.label}
          </a>
        ) : null}
      </div>
    </Alert>
  );
}

/**
 * Formulario de acceso con Better Auth (correo y contraseña). El registro no es público: solo existe el
 * primer uso (sin organización). El enlace a crear cuenta se muestra solo si `showRegisterLink` lo indica.
 */
export function LoginForm({
  next,
  installationPending = false,
  sessionExpired = false,
  organizationExists = false,
  showRegisterLink = false,
}: {
  next: string;
  installationPending?: boolean;
  sessionExpired?: boolean;
  organizationExists?: boolean;
  showRegisterLink?: boolean;
}) {
  const [notice, setNotice] = useState<LoginNotice | null>(null);
  const [fieldErrors, setFieldErrors] = useState<LoginFieldErrors>({});
  const [pending, setPending] = useState(false);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const email = String(emailRef.current?.value ?? "").trim();
    const password = String(passwordRef.current?.value ?? "");
    const errors = validateLoginFields(email, password);
    setFieldErrors(errors);
    setNotice(null);
    if (errors.email || errors.password) {
      (errors.email ? emailRef : passwordRef).current?.focus();
      return;
    }

    setPending(true);
    try {
      const res = await fetch("/api/auth/sign-in/email", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      if (res.ok) {
        window.location.assign(next);
        return;
      }
      const body: unknown = await res.json().catch(() => null);
      setNotice(describeSignInFailure(res.status, body));
      // Con credenciales incorrectas se borra solo la contraseña; el correo se conserva.
      if (res.status === 401 && passwordRef.current) {
        passwordRef.current.value = "";
        passwordRef.current.focus();
      }
    } catch {
      setNotice(describeSignInFailure(0, null));
    } finally {
      setPending(false);
    }
  }

  return (
    <Card className="w-full sm:w-[400px]">
      <div className="p-6 sm:p-8">
        <CardTitle className="mb-6 text-center">{COPY.loginTitle}</CardTitle>
        <form method="post" onSubmit={onSubmit} noValidate aria-label={COPY.loginFormLabel} className="space-y-4">
          {organizationExists ? <NoticeBox notice={organizationExistsNotice()} /> : null}
          {installationPending ? <NoticeBox notice={installationPendingNotice()} /> : null}
          {sessionExpired && !notice ? (
            <NoticeBox notice={sessionExpiredNotice()} />
          ) : null}
          {notice ? <NoticeBox notice={notice} /> : null}
          <FormField>
            <FormLabel htmlFor="login-email">{COPY.email}</FormLabel>
            <FormControl>
              <Input
                id="login-email"
                ref={emailRef}
                name="email"
                type="email"
                inputMode="email"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                required
                aria-invalid={fieldErrors.email ? true : undefined}
                aria-describedby={fieldErrors.email ? "login-email-error" : undefined}
              />
            </FormControl>
            {fieldErrors.email ? (
              <FormMessage id="login-email-error" variant="destructive">
                {fieldErrors.email}
              </FormMessage>
            ) : null}
          </FormField>
          <FormField>
            <FormLabel htmlFor="login-password">{COPY.password}</FormLabel>
            <FormControl>
              <Input
                id="login-password"
                ref={passwordRef}
                name="password"
                type="password"
                autoComplete="current-password"
                required
                aria-invalid={fieldErrors.password ? true : undefined}
                aria-describedby={fieldErrors.password ? "login-password-error" : undefined}
              />
            </FormControl>
            {fieldErrors.password ? (
              <FormMessage id="login-password-error" variant="destructive">
                {fieldErrors.password}
              </FormMessage>
            ) : null}
          </FormField>
          <Button type="submit" disabled={pending} aria-busy={pending} className="w-full">
            {pending ? COPY.loginPending : COPY.loginSubmit}
          </Button>
          {showRegisterLink ? (
            <p className="mt-4 text-center text-xs text-muted-foreground">
              {COPY.noAccount}{" "}
              <a href="/registro" className="underline underline-offset-4 hover:text-primary">
                {COPY.createAccount}
              </a>
            </p>
          ) : null}
        </form>
      </div>
    </Card>
  );
}
