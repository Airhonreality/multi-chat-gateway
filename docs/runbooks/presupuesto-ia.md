# Runbook · Presupuesto de IA agotado

**Ámbito:** límite diario de gasto de IA por organización. Al agotarse, la política fuerza `draft_only`: la IA deja de enviar y solo redacta borradores (`docs/decisions/e9-motor-ia.md` §2).

## Síntoma

- Los mensajes de la IA aparecen como borradores pendientes en vez de enviarse solos.
- `/admin/health`, sección "Presupuesto de IA del día", muestra estado `atencion` y "Presupuesto agotado".
- En el registro del servidor, las ejecuciones terminan en `draft` con motivo de presupuesto.

## Diagnóstico

**Mock o local:**

```bash
export PATH=/home/airhon/.local/bin:$PATH
pnpm --filter @agency/core exec vitest run ai-budget     # corte a draft_only y estados ok / alert / exhausted
curl -s http://localhost:3000/admin/health | grep -A2 "Presupuesto de IA"
```

**Producción:** el presupuesto todavía no tiene tabla propia ni persistencia (`docs/decisions/e9-motor-ia.md` §5). El gasto se reconstruye desde `ai_runs` (columnas de `packages/db/src/schema.ts`):

```sql
select date_trunc('day', created_at) as dia,
       sum(cost_micro_usd) as micro_usd,
       count(*) filter (where status = 'error') as errores
from ai_runs
group by 1
order by 1 desc
limit 7;
```

Revisar si el gasto sube por un volumen real de conversaciones o por reintentos. Los reintentos repetidos suelen indicar un proveedor con errores o lento (ver `docs/runbooks/caos.md`, escenario LLM).

## Mitigación

1. No subir el límite sin decisión del titular: el límite es un control de coste.
2. Mientras dure el agotamiento, la IA sigue generando borradores que requieren aprobación humana. No hay pérdida de mensajes; el operador puede aprobar, editar o rechazar desde la bandeja.
3. Si el titular decide ampliar el límite: cambiar `AI_BUDGET_USD_DAILY` en Vercel y redesplegar. **Aviso:** `AI_BUDGET_USD_DAILY` está documentada en doc 06 pero `packages/core/src/env.ts` todavía no la valida. Hasta que se implemente, el cambio no tiene efecto verificable en el código.
4. El corte se reinicia al cambiar de día UTC (la clave es el día `YYYY-MM-DD` en UTC).

## Rollback

- Restaurar el valor anterior de `AI_BUDGET_USD_DAILY` y redesplegar. No hay migración que revertir.
- Si el gasto fue anómalo, desactivar la IA por conversación (`automode` a `HUMAN`) mientras se investiga. La acción está en la bandeja y en `setAutomode`.

## Estado del ejercicio

- **No ejecutado en un ejercicio con una instancia real.**
- Ejecutado en este repositorio: las pruebas de presupuesto (`ai-budget`) indicadas arriba.
- Brecha abierta: persistencia del presupuesto y validación de `AI_BUDGET_USD_DAILY` (E9 §5 y `env.ts`).
