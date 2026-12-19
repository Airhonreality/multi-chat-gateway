import { describe, expect, it } from "vitest";
import { decideSetupAccess, setupTokenExigido } from "./access";

const TOKEN = "token-falso-de-prueba";

describe("acceso a /setup y SETUP_TOKEN (P-02)", () => {
  it("producción sin token: la página no existe", () => {
    expect(decideSetupAccess({ NODE_ENV: "production" }, false)).toBe("not_found");
  });

  it("producción con token: exige el token (no se quita en servidores desplegados)", () => {
    expect(setupTokenExigido({ NODE_ENV: "production", SETUP_TOKEN: TOKEN })).toBe(true);
    expect(decideSetupAccess({ NODE_ENV: "production", SETUP_TOKEN: TOKEN }, false)).toBe("token_required");
    expect(decideSetupAccess({ NODE_ENV: "production", SETUP_TOKEN: TOKEN, MCG_REPO_DIR: "/x" }, false)).toBe("token_required");
  });

  it("fuera de producción con token y sin lanzador: exige el token", () => {
    expect(decideSetupAccess({ NODE_ENV: "development", SETUP_TOKEN: TOKEN }, false)).toBe("token_required");
    expect(decideSetupAccess({ NODE_ENV: "development", SETUP_TOKEN: TOKEN }, true)).toBe("allowed");
  });

  it("lanzador local con un SETUP_TOKEN heredado de .env.local: no se pide (el novato no lo tiene)", () => {
    const env = { NODE_ENV: "development", SETUP_TOKEN: TOKEN, MCG_REPO_DIR: "/home/ana/mcg" };
    expect(setupTokenExigido(env)).toBe(false);
    expect(decideSetupAccess(env, false)).toBe("allowed");
  });

  it("sin token definido nunca se exige, fuera de producción la página es libre", () => {
    expect(setupTokenExigido({ NODE_ENV: "development", SETUP_TOKEN: "" })).toBe(false);
    expect(decideSetupAccess({ NODE_ENV: "development" }, false)).toBe("allowed");
  });
});
