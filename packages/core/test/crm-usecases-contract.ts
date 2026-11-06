import { beforeEach, afterEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import {
  addContactNote,
  assignContactOwner,
  createProject,
  getContactDetail,
  listSegments,
  listSegmentMembers,
  moveStage,
  saveSegment,
  searchContacts,
  setContactTags,
  type ApplicationPorts,
  type Clock,
  type Contact,
  type IdGenerator,
  type PipelineStage,
} from "../src";
import { newWorld, type ContractWorld, type RepositoryHarness } from "./repository-contract";

/**
 * Contrato de los casos de uso del CRM (packages/core/src/crm/use-cases.ts). Cada implementación
 * de repositorios (mock y Drizzle/PGlite) los ejecuta contra una base limpia.
 */

export interface CrmUseCaseHarness extends RepositoryHarness {
  readonly clock: Clock;
  readonly ids: IdGenerator;
}

const MEMBER = randomUUID();

function contact(w: ContractWorld, over: Partial<Contact> = {}): Contact {
  const now = new Date();
  return {
    id: randomUUID(),
    organizationId: w.orgA,
    displayName: "Cliente",
    phoneE164: `+3461${Math.floor(Math.random() * 1e7).toString().padStart(7, "0")}`,
    email: null,
    tags: [],
    stageId: null,
    projectId: null,
    segment: "lead",
    notesPinned: null,
    createdAt: now,
    updatedAt: now,
    ...over,
  };
}

export function crmUseCaseContract(name: string, makeHarness: () => Promise<CrmUseCaseHarness>): void {
  describe(`casos de uso CRM: ${name}`, () => {
    let h: CrmUseCaseHarness;
    let w: ContractWorld;
    let r: ApplicationPorts;
    let deps: ApplicationPorts & { clock: Clock; ids: IdGenerator };
    let stages: Record<"lead" | "quote" | "in_production" | "delivered" | "closed_won" | "closed_lost", PipelineStage>;

    beforeEach(async () => {
      h = await makeHarness();
      w = newWorld();
      await h.prepare(w);
      r = h.repos;
      deps = { ...r, clock: h.clock, ids: h.ids };
      const kinds = ["lead", "quote", "in_production", "delivered", "closed_won", "closed_lost"] as const;
      const names = ["Lead", "Presupuesto", "En produccion", "Entregado", "Ganado", "Perdido"];
      stages = {} as typeof stages;
      const list: PipelineStage[] = kinds.map((kind, i) => ({
        id: randomUUID(),
        organizationId: w.orgA,
        name: names[i]!,
        position: i + 1,
        kind,
      }));
      for (const s of list) stages[s.kind] = s;
      await h.seedStages(list);
    });

    afterEach(async () => {
      await h.close();
    });

    async function newContact(over: Partial<Contact> = {}): Promise<Contact> {
      const c = contact(w, over);
      await r.contacts.upsert(c);
      return c;
    }

    it("mover de sin etapa a lead: es válido, cambia la etapa y deja auditoría de-a con el operador", async () => {
      const c = await newContact();
      const out = await moveStage(
        { organizationId: w.orgA, target: { kind: "contact", contactId: c.id }, toStageId: stages.lead.id, actorMembershipId: MEMBER },
        deps,
      );
      expect(out.ok).toBe(true);
      const audit = await r.audit.listByEntity(w.orgA, "contact", c.id);
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        actorType: "user",
        actorId: MEMBER,
        action: "contact.stage.changed",
        before: { stageId: null, stageKind: null },
        after: { stageId: stages.lead.id, stageKind: "lead" },
      });
      expect((await r.contacts.findById(c.id, w.orgA))!.stageId).toBe(stages.lead.id);
    });

    it("recorre el camino de venta válido y audita cada paso; closed_won es terminal", async () => {
      const c = await newContact();
      const path = ["lead", "quote", "in_production", "delivered", "closed_won"] as const;
      for (const kind of path) {
        const out = await moveStage(
          { organizationId: w.orgA, target: { kind: "contact", contactId: c.id }, toStageId: stages[kind].id, actorMembershipId: MEMBER },
          deps,
        );
        expect(out.ok, kind).toBe(true);
      }
      const back = await moveStage(
        { organizationId: w.orgA, target: { kind: "contact", contactId: c.id }, toStageId: stages.lead.id, actorMembershipId: MEMBER },
        deps,
      );
      expect(back).toMatchObject({ ok: false, error: { code: "INVALID_TRANSITION" } });
      expect(await r.audit.listByEntity(w.orgA, "contact", c.id)).toHaveLength(path.length);
    });

    it("transición inválida: lead a entregado se rechaza, indica destinos permitidos y no cambia ni audita", async () => {
      const c = await newContact({ stageId: stages.lead.id, segment: "lead" });
      const out = await moveStage(
        { organizationId: w.orgA, target: { kind: "contact", contactId: c.id }, toStageId: stages.delivered.id, actorMembershipId: MEMBER },
        deps,
      );
      expect(out.ok).toBe(false);
      if (!out.ok) {
        expect(out.error.code).toBe("INVALID_TRANSITION");
        expect(out.error.message).toContain("Presupuesto");
        expect(out.error.message).toContain("Perdido");
      }
      expect((await r.contacts.findById(c.id, w.orgA))!.stageId).toBe(stages.lead.id);
      expect(await r.audit.listByEntity(w.orgA, "contact", c.id)).toEqual([]);
    });

    it("transiciones inválidas: misma etapa, y sin etapa directamente a presupuesto", async () => {
      const same = await newContact({ stageId: stages.quote.id, segment: "in_progress" });
      const sameOut = await moveStage(
        { organizationId: w.orgA, target: { kind: "contact", contactId: same.id }, toStageId: stages.quote.id, actorMembershipId: MEMBER },
        deps,
      );
      expect(sameOut).toMatchObject({ ok: false, error: { code: "INVALID_TRANSITION" } });

      const none = await newContact();
      const noneOut = await moveStage(
        { organizationId: w.orgA, target: { kind: "contact", contactId: none.id }, toStageId: stages.quote.id, actorMembershipId: MEMBER },
        deps,
      );
      expect(noneOut).toMatchObject({ ok: false, error: { code: "INVALID_TRANSITION" } });
    });

    it("etapa inexistente, contacto ajeno o de otra organización devuelven NOT_FOUND", async () => {
      const c = await newContact();
      const badStage = await moveStage(
        { organizationId: w.orgA, target: { kind: "contact", contactId: c.id }, toStageId: randomUUID(), actorMembershipId: MEMBER },
        deps,
      );
      expect(badStage).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
      const otherOrg = await moveStage(
        { organizationId: w.orgB, target: { kind: "contact", contactId: c.id }, toStageId: stages.lead.id, actorMembershipId: MEMBER },
        deps,
      );
      expect(otherOrg).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    });

    it("con etapa esperada distinta de la actual devuelve CONCURRENT_UPDATE y no cambia nada", async () => {
      const c = await newContact({ stageId: stages.lead.id, segment: "lead" });
      const out = await moveStage(
        {
          organizationId: w.orgA,
          target: { kind: "contact", contactId: c.id },
          toStageId: stages.quote.id,
          expectedStageId: null,
          actorMembershipId: MEMBER,
        },
        deps,
      );
      expect(out).toMatchObject({ ok: false, error: { code: "CONCURRENT_UPDATE" } });
      expect((await r.contacts.findById(c.id, w.orgA))!.stageId).toBe(stages.lead.id);
    });

    it("el segmento de bandeja cambia con la etapa, los segmentos guardados se recalculan y el proveedor no cambia", async () => {
      const c = await newContact({ stageId: stages.lead.id, segment: "lead" });
      const supplier = await newContact({ segment: "supplier" });
      const saved = await saveSegment({ organizationId: w.orgA, name: "Presupuestos", filter: { stageKinds: ["quote"] } }, deps);
      expect(saved.ok && saved.value.memberCount).toBe(0);

      const out = await moveStage(
        { organizationId: w.orgA, target: { kind: "contact", contactId: c.id }, toStageId: stages.quote.id, actorMembershipId: MEMBER },
        deps,
      );
      expect(out).toMatchObject({ ok: true, value: { segment: "in_progress" } });
      expect((await r.contacts.findById(c.id, w.orgA))!.segment).toBe("in_progress");

      const [listed] = await listSegments(w.orgA, deps);
      expect(listed!.memberCount).toBe(1);
      const members = await listSegmentMembers({ organizationId: w.orgA, segmentId: listed!.id }, deps);
      expect(members.ok && members.value.contacts.map((x) => x.id)).toEqual([c.id]);

      const sup = await moveStage(
        { organizationId: w.orgA, target: { kind: "contact", contactId: supplier.id }, toStageId: stages.lead.id, actorMembershipId: MEMBER },
        deps,
      );
      expect(sup).toMatchObject({ ok: true, value: { segment: "supplier" } });
    });

    it("el cierre perdido puede reabrirse a lead; la auditoría conserva ambos pasos", async () => {
      const c = await newContact({ stageId: stages.quote.id, segment: "in_progress" });
      const lost = await moveStage(
        { organizationId: w.orgA, target: { kind: "contact", contactId: c.id }, toStageId: stages.closed_lost.id, actorMembershipId: MEMBER },
        deps,
      );
      expect(lost.ok).toBe(true);
      const reopen = await moveStage(
        { organizationId: w.orgA, target: { kind: "contact", contactId: c.id }, toStageId: stages.lead.id, actorMembershipId: MEMBER },
        deps,
      );
      expect(reopen.ok).toBe(true);
      expect(await r.audit.listByEntity(w.orgA, "contact", c.id)).toHaveLength(2);
    });

    it("proyectos: se crean ligados a contacto y etapa, y su cambio de etapa queda auditado", async () => {
      const c = await newContact();
      const created = await createProject(
        { organizationId: w.orgA, contactId: c.id, name: "  Cocina roble  ", kind: "carpinteria", stageId: stages.lead.id },
        deps,
      );
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      expect(created.value.name).toBe("Cocina roble");
      const moved = await moveStage(
        { organizationId: w.orgA, target: { kind: "project", projectId: created.value.id }, toStageId: stages.quote.id, actorMembershipId: MEMBER },
        deps,
      );
      expect(moved.ok).toBe(true);
      const audit = await r.audit.listByEntity(w.orgA, "project", created.value.id);
      expect(audit).toHaveLength(1);
      expect(audit[0]!.action).toBe("project.stage.changed");

      expect(await createProject({ organizationId: w.orgA, contactId: c.id, name: "X", kind: "barco", stageId: null }, deps))
        .toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
      expect(await createProject({ organizationId: w.orgA, contactId: randomUUID(), name: "X", kind: "otro", stageId: null }, deps))
        .toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    });

    it("notas: se rechaza la vacía, se guarda sin espacios y aparece en la ficha del contacto", async () => {
      const c = await newContact();
      expect(await addContactNote({ organizationId: w.orgA, contactId: c.id, body: "   ", authorMembershipId: MEMBER }, deps))
        .toMatchObject({ ok: false, error: { code: "EMPTY_BODY" } });
      const added = await addContactNote({ organizationId: w.orgA, contactId: c.id, body: "  Llamar el lunes  ", authorMembershipId: MEMBER }, deps);
      expect(added.ok).toBe(true);
      const detail = await getContactDetail({ organizationId: w.orgA, contactId: c.id }, deps);
      expect(detail.ok && detail.value.notes.map((n) => n.body)).toEqual(["Llamar el lunes"]);
      expect(await addContactNote({ organizationId: w.orgB, contactId: c.id, body: "x", authorMembershipId: MEMBER }, deps))
        .toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    });

    it("etiquetas: se normalizan y deduplican, se validan los límites y la búsqueda las encuentra", async () => {
      const c = await newContact({ displayName: "Marta Solís" });
      const ok = await setContactTags({ organizationId: w.orgA, contactId: c.id, tags: ["  Urgente ", "urgente", "Cocina"] }, deps);
      expect(ok).toEqual({ ok: true, value: { tags: ["urgente", "cocina"] } });
      expect(await setContactTags({ organizationId: w.orgA, contactId: c.id, tags: ["x".repeat(41)] }, deps))
        .toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
      const many = Array.from({ length: 21 }, (_, i) => `etiqueta${i}`);
      expect(await setContactTags({ organizationId: w.orgA, contactId: c.id, tags: many }, deps))
        .toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
      const found = await searchContacts({ organizationId: w.orgA, query: "URGENTE" }, deps);
      expect(found.hits.map((hit) => hit.contactId)).toEqual([c.id]);
    });

    it("búsqueda global: texto vacío no devuelve nada, incluye etapas y el límite se acota", async () => {
      await newContact({ displayName: "Carmen Vega", stageId: stages.quote.id, segment: "in_progress" });
      expect(await searchContacts({ organizationId: w.orgA, query: "   " }, deps)).toMatchObject({ hits: [] });
      const res = await searchContacts({ organizationId: w.orgA, query: "carmen" }, deps);
      expect(res.stages.map((s) => s.kind)).toEqual(["lead", "quote", "in_production", "delivered", "closed_won", "closed_lost"]);
      expect(res.hits).toHaveLength(1);
      expect(res.hits[0]).toMatchObject({ displayName: "Carmen Vega", stageName: "Presupuesto", stageKind: "quote", score: 2 });
      const big = await searchContacts({ organizationId: w.orgA, query: "c", limit: 500 }, deps);
      expect(big.hits.length).toBeLessThanOrEqual(50);
    });

    it("búsqueda con mayúsculas acentuadas: ÓSCAR encuentra Óscar", async () => {
      await newContact({ displayName: "Óscar Núñez" });
      const res = await searchContacts({ organizationId: w.orgA, query: "ÓSCAR" }, deps);
      expect(res.hits.map((hit) => hit.displayName)).toEqual(["Óscar Núñez"]);
    });

    it("asignación: el operador queda en el contacto y el filtro por operador lo recoge", async () => {
      const c = await newContact();
      expect(await assignContactOwner({ organizationId: w.orgA, contactId: c.id, membershipId: MEMBER }, deps))
        .toEqual({ ok: true, value: { contactId: c.id, ownerMembershipId: MEMBER } });
      const seg = await saveSegment({ organizationId: w.orgA, name: "Mis clientes", filter: { ownerMembershipId: MEMBER } }, deps);
      expect(seg.ok && seg.value.memberCount).toBe(1);
      await assignContactOwner({ organizationId: w.orgA, contactId: c.id, membershipId: null }, deps);
      const [mine] = await listSegments(w.orgA, deps);
      expect(mine!.memberCount).toBe(0);
      expect(await assignContactOwner({ organizationId: w.orgA, contactId: randomUUID(), membershipId: MEMBER }, deps))
        .toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    });

    it("segmentos: nombre duplicado y criterios no válidos se rechazan; actualizar conserva el id", async () => {
      const first = await saveSegment({ organizationId: w.orgA, name: "Presupuestos", filter: { stageKinds: ["quote"] } }, deps);
      expect(first.ok).toBe(true);
      if (!first.ok) return;
      expect(await saveSegment({ organizationId: w.orgA, name: "presupuestos", filter: {} }, deps))
        .toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
      expect(await saveSegment({ organizationId: w.orgA, name: "Raro", filter: { stageKinds: ["desconocida" as never] } }, deps))
        .toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
      const updated = await saveSegment(
        { organizationId: w.orgA, id: first.value.id, name: "Presupuestos abiertos", filter: { stageKinds: ["quote", "in_production"] } },
        deps,
      );
      expect(updated.ok && updated.value.id).toBe(first.value.id);
      const list = await listSegments(w.orgA, deps);
      expect(list.map((s) => s.name)).toEqual(["Presupuestos abiertos"]);
      expect(await saveSegment({ organizationId: w.orgA, id: randomUUID(), name: "Otro", filter: {} }, deps))
        .toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    });
  });
}
