"use client";

import { useActionState } from "react";
import { changePasswordAction } from "./actions";
import { INITIAL_CHANGE_PASSWORD_STATE } from "./state";
import { strings } from "@/lib/strings";
import { FormControl, FormField, FormLabel } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";

const COPY = strings.changePassword;

export function ChangePasswordForm() {
  const [state, action, pending] = useActionState(changePasswordAction, INITIAL_CHANGE_PASSWORD_STATE);
  return (
    <form action={action} aria-label={COPY.title} className="w-full max-w-sm space-y-6">
      <h1 className="text-xl font-semibold">{COPY.title}</h1>
      <p className="text-sm text-muted-foreground">{COPY.intro}</p>
      <FormField>
        <FormLabel htmlFor="cp-actual">{COPY.current}</FormLabel>
        <FormControl>
          <Input id="cp-actual" name="currentPassword" type="password" autoComplete="current-password" required />
        </FormControl>
      </FormField>
      <FormField>
        <FormLabel htmlFor="cp-nueva">{COPY.next}</FormLabel>
        <FormControl>
          <Input id="cp-nueva" name="newPassword" type="password" autoComplete="new-password" required minLength={12} />
        </FormControl>
      </FormField>
      <FormField>
        <FormLabel htmlFor="cp-repite">{COPY.confirm}</FormLabel>
        <FormControl>
          <Input id="cp-repite" name="confirmPassword" type="password" autoComplete="new-password" required minLength={12} />
        </FormControl>
      </FormField>
      {state.error ? (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{state.error}</AlertDescription>
        </Alert>
      ) : null}
      <Button type="submit" className="w-full" disabled={pending}>
        {COPY.submit}
      </Button>
    </form>
  );
}
