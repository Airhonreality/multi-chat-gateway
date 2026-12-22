import { describe, expect, it } from "vitest";
import {
  construirArranqueGateway,
  construirComandoControl,
  decidirArranque,
  interpretarEstado,
  interpretarStart,
  interpretarStop,
  sanearLineaDelGateway,
} from "./gateway-arranque";

const REPO = "/home/ana/Mis Proyectos/multi_chat_gateway";
const CODIGO = "eyJ2IjoxLCJ1IjoiaHR0cDovL2xvY2FsaG9zdDo1MDI5OCIsInQiOiJzZWNyZXRvLWxhcmdvIn0";

const ENTORNO_APP = {
  PATH: "/usr/bin:/home/ana/.local/bin",
  HOME: "/home/ana",
  LANG: "es_ES.UTF-8",
  ENCRYPTION_MASTER_KEY: "clave-de-cifrado-de-la-app",
  AUTH_SECRET: "secreto-de-sesion",
  DATABASE_URL: "postgres://usuario:clave@host/db",
};

const SCRIPT = `${REPO}/apps/gateway-baileys/scripts/gateway-control.sh`;

describe("construirArranqueGateway (el script gateway-control.sh es el dueño del arranque)", () => {
  const arranque = construirArranqueGateway({
    repoDir: REPO,
    appUrl: "http://localhost:50298/",
    codigo: CODIGO,
    entornoApp: ENTORNO_APP,
  });

  it("arranca el script por ruta absoluta con el subcomando start, sin pnpm ni shell", () => {
    expect(arranque.comando).toBe(SCRIPT);
    expect(arranque.argumentos).toEqual(["start"]);
    expect(arranque.comando).not.toContain("pnpm");
    expect(arranque.argumentos.join(" ")).not.toContain("tsx");
  });

  it("declara el operador app-web, que el script exige en start", () => {
    expect(arranque.entorno.MCG_OPERATOR).toBe("app-web");
  });

  it("no pone el código en argv", () => {
    expect(arranque.argumentos.join(" ")).not.toContain(CODIGO);
  });

  it("usa la carpeta del repositorio como cwd, aunque tenga espacios", () => {
    expect(arranque.cwd).toBe(REPO);
  });

  it("pasa el código solo en el entorno del hijo y la URL de la app sin barra final", () => {
    expect(arranque.entorno.GATEWAY_PAIRING_CODE).toBe(CODIGO);
    expect(arranque.entorno.APP_URL).toBe("http://localhost:50298");
  });

  it("mantiene la carpeta de datos de siempre del gateway", () => {
    expect(arranque.entorno.GATEWAY_DATA_DIR).toBe(`${REPO}/apps/gateway-baileys/data`);
  });

  it("no hereda los secretos de la app: solo la lista blanca de entorno", () => {
    expect(arranque.entorno.PATH).toBe(ENTORNO_APP.PATH);
    expect(arranque.entorno.ENCRYPTION_MASTER_KEY).toBeUndefined();
    expect(arranque.entorno.AUTH_SECRET).toBeUndefined();
    expect(arranque.entorno.DATABASE_URL).toBeUndefined();
  });
});

describe("construirComandoControl (stop y status usan el mismo script)", () => {
  it("stop y status: mismo script, operador app-web y sin código de emparejamiento", () => {
    for (const subcomando of ["stop", "status"] as const) {
      const comando = construirComandoControl({ repoDir: REPO, subcomando, entornoApp: ENTORNO_APP });
      expect(comando.comando).toBe(SCRIPT);
      expect(comando.argumentos).toEqual([subcomando]);
      expect(comando.entorno.MCG_OPERATOR).toBe("app-web");
      expect(comando.entorno.GATEWAY_PAIRING_CODE).toBeUndefined();
    }
  });
});

describe("interpretarStart (un gateway ya en marcha no es un error fatal)", () => {
  it("salida 0: ok con el pid que anuncia el script", () => {
    expect(
      interpretarStart({ codigo: 0, stdout: "Gateway arrancado (pid 4242). Salida: /x/gateway.log\n", stderr: "" }, CODIGO),
    ).toEqual({ ok: true, pid: 4242 });
  });

  it("salida 1 por lock ocupado: no ok, con el aviso del script (el llamador lee status)", () => {
    expect(
      interpretarStart({ codigo: 1, stdout: "", stderr: "Ya hay un gateway en marcha (pid 4242).\n" }, CODIGO),
    ).toEqual({ ok: false, error: "Ya hay un gateway en marcha (pid 4242)." });
  });

  it("nunca devuelve el código de emparejamiento aunque el script lo imprimiera", () => {
    const resultado = interpretarStart({ codigo: 1, stdout: "", stderr: `fallo con ${CODIGO}\nGATEWAY_PAIRING_CODE=x\n` }, CODIGO);
    expect(resultado.ok).toBe(false);
    if (!resultado.ok) expect(resultado.error).not.toContain(CODIGO);
  });
});

describe("interpretarEstado (lo que dice status)", () => {
  it("gateway en marcha con su pid", () => {
    expect(interpretarEstado("Gateway en marcha (pid 4242, lock tomado).\n")).toEqual({ enMarcha: true, pid: 4242, sinLock: null });
  });

  it("pid desconocido sigue contando como en marcha", () => {
    expect(interpretarEstado("Gateway en marcha (pid desconocido, lock tomado).\n")).toEqual({ enMarcha: true, pid: null, sinLock: null });
  });

  it("parado con aviso de un gateway de este repo sin lock (proceso legado)", () => {
    const salida = "Gateway parado (lock libre).\nAviso: gateway de este repo sin lock (lanzado fuera de gateway-control.sh): pid 1003876\n";
    expect(interpretarEstado(salida)).toEqual({ enMarcha: false, pid: null, sinLock: 1003876 });
  });

  it("parado sin avisos", () => {
    expect(interpretarEstado("Gateway parado (lock libre).\n")).toEqual({ enMarcha: false, pid: null, sinLock: null });
  });
});

describe("interpretarStop", () => {
  it("salida 0 con pid: ok", () => {
    expect(interpretarStop({ codigo: 0, stdout: "Gateway parado (pid 4242).\n", stderr: "" }, CODIGO)).toEqual({ ok: true, pid: 4242 });
  });

  it("salida 0 sin gateway en marcha: ok con pid null", () => {
    expect(interpretarStop({ codigo: 0, stdout: "Gateway parado (no estaba en marcha).\n", stderr: "" }, CODIGO)).toEqual({
      ok: true,
      pid: null,
    });
  });

  it("no termina en 20 s: error legible y sin matar a la fuerza", () => {
    expect(interpretarStop({ codigo: 1, stdout: "", stderr: "El gateway (pid 4242) no terminó en 20 s.\n" }, CODIGO)).toEqual({
      ok: false,
      error: "WhatsApp no se detuvo a tiempo. Espera un minuto y vuelve a intentarlo.",
    });
  });
});

describe("decidirArranque (reutilizar o arrancar)", () => {
  const vivo = () => true;
  const muerto = () => false;

  it("reutiliza el gateway en memoria si sigue vivo para el mismo gateway (sin código nuevo)", () => {
    expect(
      decidirArranque({ gatewayId: "gw-1", enMemoria: { pid: 4242, gatewayId: "gw-1" }, pidArchivo: null, estaVivo: vivo }),
    ).toEqual({ accion: "reutilizar", pid: 4242 });
  });

  it("arranca uno nuevo si el registro en memoria ya no está vivo", () => {
    expect(
      decidirArranque({ gatewayId: "gw-1", enMemoria: { pid: 4242, gatewayId: "gw-1" }, pidArchivo: null, estaVivo: muerto }),
    ).toEqual({ accion: "arrancar", detenerPid: null });
  });

  it("sin registro arranca uno nuevo", () => {
    expect(decidirArranque({ gatewayId: "gw-1", enMemoria: null, pidArchivo: null, estaVivo: vivo })).toEqual({
      accion: "arrancar",
      detenerPid: null,
    });
  });

  it("si la app se reinició y queda un gateway vivo por PID file, lo reutiliza (no corta un QR a medio escanear)", () => {
    expect(decidirArranque({ gatewayId: "gw-1", enMemoria: null, pidArchivo: 777, estaVivo: vivo })).toEqual({
      accion: "reutilizar",
      pid: 777,
    });
  });

  it("si el gateway en memoria es de otro gateway, lo sustituye", () => {
    expect(
      decidirArranque({ gatewayId: "gw-2", enMemoria: { pid: 4242, gatewayId: "gw-1" }, pidArchivo: null, estaVivo: vivo }),
    ).toEqual({ accion: "arrancar", detenerPid: 4242 });
  });

  it("pulsar Conectar con un gateway vivo no lo mata, esté o no en línea, aunque lleve más de 90 s", () => {
    const base = { gatewayId: "gw-1", pidArchivo: null, estaVivo: vivo };
    const enMemoria = { pid: 4242, gatewayId: "gw-1", iniciadoMs: 100_000 };
    expect(decidirArranque({ ...base, enMemoria, ahoraMs: 100_000 + 91_000, enLinea: false })).toEqual({
      accion: "reutilizar",
      pid: 4242,
    });
    expect(decidirArranque({ ...base, enMemoria, ahoraMs: 100_000 + 30_000, enLinea: false })).toEqual({
      accion: "reutilizar",
      pid: 4242,
    });
    expect(decidirArranque({ ...base, enMemoria, ahoraMs: 100_000 + 91_000, enLinea: true })).toEqual({
      accion: "reutilizar",
      pid: 4242,
    });
  });

  it("Reiniciar (forzar) detiene el gateway vivo y arranca otro, también si es de una ejecución anterior", () => {
    const enMemoria = { pid: 4242, gatewayId: "gw-1", iniciadoMs: 100_000 };
    expect(decidirArranque({ gatewayId: "gw-1", enMemoria, pidArchivo: null, estaVivo: vivo, forzar: true })).toEqual({
      accion: "arrancar",
      detenerPid: 4242,
    });
    expect(decidirArranque({ gatewayId: "gw-1", enMemoria: null, pidArchivo: 777, estaVivo: vivo, forzar: true })).toEqual({
      accion: "arrancar",
      detenerPid: 777,
    });
  });

  it("un gateway de otro canal sí se sustituye aunque no se fuerce", () => {
    expect(
      decidirArranque({ gatewayId: "gw-2", enMemoria: { pid: 4242, gatewayId: "gw-1" }, pidArchivo: null, estaVivo: vivo }),
    ).toEqual({ accion: "arrancar", detenerPid: 4242 });
  });
});

describe("sanearLineaDelGateway (el código no llega al log)", () => {
  it("quita el código de cualquier línea que lo contenga", () => {
    const linea = `{"msg":"x","codigo":"${CODIGO}"}`;
    const limpia = sanearLineaDelGateway(linea, CODIGO);
    expect(limpia).not.toBeNull();
    expect(limpia).not.toContain(CODIGO);
    expect(limpia).toContain("[oculto]");
  });

  it("descarta las líneas que nombran la variable del código", () => {
    expect(sanearLineaDelGateway("GATEWAY_PAIRING_CODE=abc", CODIGO)).toBeNull();
  });

  it("deja intactas las líneas normales", () => {
    expect(sanearLineaDelGateway("gateway.listening", CODIGO)).toBe("gateway.listening");
  });

  it("una línea con el código partido en varias apariciones queda sin ninguna", () => {
    const limpia = sanearLineaDelGateway(`${CODIGO} y otra vez ${CODIGO}`, CODIGO);
    expect(limpia).not.toContain(CODIGO);
  });
});

describe("construirArranqueGateway: puerto del gateway y perfil de prueba (MCG_GATEWAY_PORT, MCG_CAPTURE_*)", () => {
  const base = { repoDir: REPO, appUrl: "http://localhost:50298", codigo: CODIGO };

  it("sin MCG_GATEWAY_PORT el gateway recibe PORT=8080, el de siempre", () => {
    const arranque = construirArranqueGateway({ ...base, entornoApp: ENTORNO_APP });
    expect(arranque.entorno.PORT).toBe("8080");
    expect(arranque.entorno.MCG_GATEWAY_PORT).toBeUndefined();
  });

  it("con MCG_GATEWAY_PORT el gateway recibe ese mismo puerto como PORT", () => {
    const arranque = construirArranqueGateway({ ...base, entornoApp: { ...ENTORNO_APP, MCG_GATEWAY_PORT: "8091" } });
    expect(arranque.entorno.PORT).toBe("8091");
    expect(arranque.entorno.MCG_GATEWAY_PORT).toBe("8091");
  });

  it("no hereda un PORT suelto de la app: solo el que sale de MCG_GATEWAY_PORT", () => {
    const arranque = construirArranqueGateway({ ...base, entornoApp: { ...ENTORNO_APP, PORT: "3000" } });
    expect(arranque.entorno.PORT).toBe("8080");
  });

  it("un MCG_GATEWAY_PORT no válido impide construir el arranque (no cae a 8080)", () => {
    expect(() => construirArranqueGateway({ ...base, entornoApp: { ...ENTORNO_APP, MCG_GATEWAY_PORT: "abc" } })).toThrow(
      /MCG_GATEWAY_PORT/,
    );
  });

  it("las carpetas de captura del perfil pasan al gateway; sin perfil no aparecen", () => {
    const conPerfil = construirArranqueGateway({
      ...base,
      entornoApp: {
        ...ENTORNO_APP,
        MCG_CAPTURE_DIR: "/perfil/captures",
        MCG_CAPTURE_COLD_DIR: "/perfil/captures-cold",
      },
    });
    expect(conPerfil.entorno.MCG_CAPTURE_DIR).toBe("/perfil/captures");
    expect(conPerfil.entorno.MCG_CAPTURE_COLD_DIR).toBe("/perfil/captures-cold");
    const sinPerfil = construirArranqueGateway({ ...base, entornoApp: ENTORNO_APP });
    expect(sinPerfil.entorno.MCG_CAPTURE_DIR).toBeUndefined();
    expect(sinPerfil.entorno.MCG_CAPTURE_COLD_DIR).toBeUndefined();
  });
});
