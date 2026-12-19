import { describe, expect, it } from "vitest";
import { decideAccess } from "./guard";
import type { Session } from "./types";

/** D-02: solo el propietario (rol admin) invita y restablece; el operador no. */
function session(role: Session["role"]): Session {
  return { userId: "u", organizationId: "o", membershipId: "m", role, source: "better-auth" };
}

describe("people:manage (D-02)", () => {
  it("permite al propietario", () => {
    expect(decideAccess(session("admin"), "people:manage")).toEqual({ allowed: true, status: 200 });
  });

  it("deniega al operador con 403 y sin sesión con 401", () => {
    expect(decideAccess(session("operador"), "people:manage")).toMatchObject({ allowed: false, status: 403 });
    expect(decideAccess(null, "people:manage")).toMatchObject({ allowed: false, status: 401 });
  });
});
