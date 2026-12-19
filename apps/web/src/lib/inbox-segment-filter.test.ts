import { describe, expect, it } from "vitest";
import { countBySegment, filterBySegment, matchesSegment } from "./inbox-segment-filter";

const conversations = [
  { id: "a", unreadCount: 2, contactSegment: "lead" },
  { id: "b", unreadCount: 0, contactSegment: "in_progress" },
  { id: "c", unreadCount: 1, contactSegment: "in_progress" },
  { id: "d", unreadCount: 0, contactSegment: "after_sale" },
];

describe("filterBySegment", () => {
  it("'all' devuelve todas las conversaciones sin mutar la entrada", () => {
    const out = filterBySegment(conversations, "all");
    expect(out.map((c) => c.id)).toEqual(["a", "b", "c", "d"]);
    expect(out).not.toBe(conversations);
  });

  it("'unanswered' deja las que tienen mensajes sin leer", () => {
    expect(filterBySegment(conversations, "unanswered").map((c) => c.id)).toEqual(["a", "c"]);
  });

  it("'in_progress' deja las del segmento en curso", () => {
    expect(filterBySegment(conversations, "in_progress").map((c) => c.id)).toEqual(["b", "c"]);
  });

  it("devuelve lista vacía si ninguna coincide", () => {
    expect(filterBySegment([{ id: "x", unreadCount: 0, contactSegment: "lead" }], "unanswered")).toEqual([]);
  });
});

describe("matchesSegment", () => {
  it("un contacto sin mensajes sin leer no es 'sin responder'", () => {
    expect(matchesSegment({ unreadCount: 0, contactSegment: "in_progress" }, "unanswered")).toBe(false);
  });
});

describe("countBySegment", () => {
  it("cuenta cada chip sobre la lista recibida", () => {
    expect(countBySegment(conversations)).toEqual({ all: 4, unanswered: 2, in_progress: 2 });
  });

  it("con lista vacía todos los contadores son cero", () => {
    expect(countBySegment([])).toEqual({ all: 0, unanswered: 0, in_progress: 0 });
  });

  it("el contador coincide con el número de filas que muestra el filtro", () => {
    const counts = countBySegment(conversations);
    expect(counts.unanswered).toBe(filterBySegment(conversations, "unanswered").length);
    expect(counts.in_progress).toBe(filterBySegment(conversations, "in_progress").length);
  });
});
