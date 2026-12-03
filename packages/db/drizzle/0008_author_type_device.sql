-- Saliente del historial enviado desde el teléfono u otro dispositivo (docs/08 §3.3).
-- ADD VALUE IF NOT EXISTS: idempotente si el valor ya existe. Se aplica igual en PGlite y Postgres.
ALTER TYPE "public"."author_type" ADD VALUE IF NOT EXISTS 'device';
