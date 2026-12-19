import { headers } from "next/headers";
import { resolveSession } from "@/lib/auth/session";
import { decideAccess } from "@/lib/auth/guard";
import { getRuntime } from "@/lib/runtime";
import { strings } from "@/lib/strings";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { InviteOperatorForm, ResetPasswordForm } from "./forms";

const COPY = strings.people;

/**
 * Sección Personas de /settings (D-02). Lista los miembros de la organización, invita operadores y
 * restablece sus contraseñas. Solo `people:manage` (propietario). Las acciones vuelven a comprobarlo.
 */
export async function PersonasSection() {
  const session = await resolveSession(process.env, await headers());
  if (!session || !decideAccess(session, "people:manage").allowed) {
    return (
      <Alert variant="destructive">
        <AlertDescription>{COPY.forbidden}</AlertDescription>
      </Alert>
    );
  }
  const runtime = await getRuntime();
  if (runtime.mode !== "live") {
    return (
      <Alert variant="destructive">
        <AlertDescription>{COPY.unavailable}</AlertDescription>
      </Alert>
    );
  }
  const members = await runtime.container.people.listMembers(session.organizationId);

  return (
    <section aria-labelledby="h-personas" className="space-y-6 max-w-3xl">
      <div>
        <h2 id="h-personas" className="text-lg font-semibold">{COPY.title}</h2>
        <p className="text-sm text-muted-foreground mt-1">{COPY.intro}</p>
      </div>
      <Card className="border border-border">
        <CardHeader>
          <CardTitle>{COPY.listTitle}</CardTitle>
        </CardHeader>
        <CardContent>
          <ul className="divide-y divide-border" aria-label={COPY.listTitle}>
            {members.map((member) => {
              const isOperator = member.role === "agent";
              return (
                <li key={member.membershipId} className="py-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <p className="font-medium">{member.name}</p>
                    <p className="text-sm text-muted-foreground">{member.email}</p>
                    <p className="text-sm">
                      {isOperator ? COPY.roleOperator : COPY.roleOwner}
                      {member.mustChangePassword ? ` · ${COPY.statusPendingChange}` : ""}
                    </p>
                  </div>
                  {isOperator ? <ResetPasswordForm membershipId={member.membershipId} name={member.name} /> : null}
                </li>
              );
            })}
          </ul>
        </CardContent>
      </Card>
      <Card className="border border-border">
        <CardHeader>
          <CardTitle>{COPY.inviteTitle}</CardTitle>
        </CardHeader>
        <CardContent>
          <InviteOperatorForm />
        </CardContent>
      </Card>
    </section>
  );
}
