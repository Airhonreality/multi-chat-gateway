import { describe, expect, it } from "vitest";
import { buildStartCommand, puedeOfrecerComandoDeArranque } from "./pairing-code";

const RUTA = "/home/ana/Proyectos/multi_chat_gateway";

describe("comando de arranque (CG-16, P-01, D-17)", () => {
  it("no se ofrece sin ruta conocida y sin gateway registrado", () => {
    expect(puedeOfrecerComandoDeArranque(null, null)).toBe(false);
  });

  it("no se ofrece sin ruta conocida si el gateway nunca ha enviado latido (equipo nuevo)", () => {
    expect(puedeOfrecerComandoDeArranque({ lastHeartbeatText: null }, null)).toBe(false);
  });

  it("se ofrece si el gateway ya envió latido alguna vez", () => {
    expect(puedeOfrecerComandoDeArranque({ lastHeartbeatText: "5/12/2026, 10:00:00" }, null)).toBe(true);
  });

  it("se ofrece si la app conoce la ruta del repositorio, aunque no haya latido", () => {
    expect(puedeOfrecerComandoDeArranque(null, RUTA)).toBe(true);
    expect(puedeOfrecerComandoDeArranque({ lastHeartbeatText: null }, RUTA)).toBe(true);
  });

  it("sin ruta, el comando queda como antes (sin cd)", () => {
    expect(buildStartCommand(null)).toBe("pnpm --filter gateway-baileys dev");
  });

  it("con ruta, el comando entra en la carpeta del repositorio con la ruta escapada", () => {
    expect(buildStartCommand(RUTA)).toBe(`cd '${RUTA}' && pnpm --filter gateway-baileys dev`);
  });
});
