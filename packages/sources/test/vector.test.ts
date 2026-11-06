import { describe, expect, it } from "vitest";
import { HashingVectorIndex, embedText } from "../src";

async function indexed() {
  const index = new HashingVectorIndex();
  await index.upsert("mesa-roble", "Mesa de roble macizo para comedor");
  await index.upsert("silla-haya", "Silla nórdica de haya para cocina");
  await index.upsert("puerta-lacada", "Puerta interior lacada en blanco");
  return index;
}

describe("HashingVectorIndex", () => {
  it("es determinista: el mismo texto produce el mismo vector", () => {
    expect(Array.from(embedText("Mesa de roble"))).toEqual(Array.from(embedText("Mesa de roble")));
  });

  it("ordena primero el documento que comparte términos", async () => {
    const index = await indexed();
    const hits = await index.query("mesa de roble", 3);
    expect(hits[0]?.id).toBe("mesa-roble");
    expect(hits[0]!.score).toBeGreaterThan(hits[1]?.score ?? 0);
  });

  it("tolera erratas leves gracias a los trigramas", async () => {
    const index = await indexed();
    const hits = await index.query("robel", 1);
    expect(hits[0]?.id).toBe("mesa-roble");
  });

  it("no devuelve resultados sin ningún rasgo en común y respeta el límite", async () => {
    const index = await indexed();
    expect(await index.query("zzqx", 5)).toEqual([]);
    expect(await index.query("de", 1)).toHaveLength(1);
  });

  it("quitar un documento lo elimina de los resultados", async () => {
    const index = await indexed();
    await index.remove("mesa-roble");
    const hits = await index.query("roble", 5);
    expect(hits.map((h) => h.id)).not.toContain("mesa-roble");
  });

  it("empates ordenados por id para que el resultado sea estable", async () => {
    const index = new HashingVectorIndex();
    await index.upsert("b", "tarima");
    await index.upsert("a", "tarima");
    expect((await index.query("tarima", 2)).map((h) => h.id)).toEqual(["a", "b"]);
  });
});
