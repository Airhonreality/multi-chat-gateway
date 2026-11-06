import type { VectorIndexPort } from "@agency/core";

/**
 * Índice vectorial en memoria con embeddings simulados por hash de rasgos. Determinista: el mismo
 * texto produce siempre el mismo vector y el mismo orden de resultados. NO es un modelo de
 * embeddings: no captura sinónimos ni semántica. Los rasgos son tokens completos (peso 1) y
 * trigramas de cada token (peso 0,5), lo que da cierta tolerancia a erratas.
 * El proveedor real (y HNSW en PostgreSQL) queda fuera de esta etapa; ver docs/decisions/e10-fuentes.md.
 */

function fnv1a(text: string, seed: number): number {
  let h = (2166136261 ^ seed) >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

function features(text: string): Array<{ feature: string; weight: number }> {
  const normalized = text.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase();
  const tokens = normalized.split(/[^\p{L}\p{N}]+/u).filter((t) => t.length > 0);
  const out: Array<{ feature: string; weight: number }> = [];
  for (const token of tokens) {
    out.push({ feature: `w:${token}`, weight: 1 });
    const padded = ` ${token} `;
    for (let i = 0; i + 3 <= padded.length; i++) out.push({ feature: `g:${padded.slice(i, i + 3)}`, weight: 0.5 });
  }
  return out;
}

export function embedText(text: string, dims = 256): Float64Array {
  const vector = new Float64Array(dims);
  for (const { feature, weight } of features(text)) {
    const index = fnv1a(feature, 0) % dims;
    const sign = fnv1a(feature, 0x9e3779b9) & 1 ? 1 : -1;
    vector[index]! += sign * weight;
  }
  let norm = 0;
  for (const v of vector) norm += v * v;
  norm = Math.sqrt(norm);
  if (norm > 0) for (let i = 0; i < dims; i++) vector[i]! /= norm;
  return vector;
}

export class HashingVectorIndex implements VectorIndexPort {
  private readonly vectors = new Map<string, { vector: Float64Array; keys: Set<string> }>();
  /** Rasgo -> ids de documentos que lo contienen. Solo se puntúan documentos con rasgos comunes. */
  private readonly postings = new Map<string, Set<string>>();

  constructor(private readonly dims = 256) {}

  async upsert(id: string, text: string): Promise<void> {
    await this.remove(id);
    const keys = new Set(features(text).map((f) => f.feature));
    this.vectors.set(id, { vector: embedText(text, this.dims), keys });
    for (const key of keys) {
      const ids = this.postings.get(key) ?? new Set<string>();
      ids.add(id);
      this.postings.set(key, ids);
    }
  }

  async remove(id: string): Promise<void> {
    const entry = this.vectors.get(id);
    if (!entry) return;
    for (const key of entry.keys) {
      const ids = this.postings.get(key);
      ids?.delete(id);
      if (ids?.size === 0) this.postings.delete(key);
    }
    this.vectors.delete(id);
  }

  async query(text: string, limit: number): Promise<Array<{ id: string; score: number }>> {
    const q = embedText(text, this.dims);
    const candidates = new Set<string>();
    for (const { feature } of features(text)) {
      for (const id of this.postings.get(feature) ?? []) candidates.add(id);
    }
    const hits: Array<{ id: string; score: number }> = [];
    for (const id of candidates) {
      const v = this.vectors.get(id)!.vector;
      let score = 0;
      for (let i = 0; i < this.dims; i++) score += q[i]! * v[i]!;
      if (score > 0) hits.push({ id, score: Math.round(score * 1e9) / 1e9 });
    }
    hits.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return hits.slice(0, limit);
  }
}
