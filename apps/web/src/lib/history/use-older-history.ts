"use client";

import { useEffect, useRef, useState, type RefObject } from "react";

/** Distancia al borde superior (px) a partir de la cual se pide la página anterior. */
export const OLDER_HISTORY_THRESHOLD_PX = 120;

export interface UseOlderHistoryOptions {
  /** Contenedor con scroll de la conversación. */
  containerRef: RefObject<HTMLElement | null>;
  /**
   * Carga la página anterior por cursor. Devuelve `false` cuando no quedan más páginas. Sin
   * `loadOlder` el hook no hace nada: la conversación actual no tiene paginación por cursor todavía.
   */
  loadOlder?: () => Promise<boolean>;
}

/**
 * Paginación hacia atrás de la conversación: al subir por encima del umbral pide la página
 * anterior, una cada vez, y expone `loading` para mostrar "Cargando historial anterior".
 * Conserva la posición de desplazamiento al prepender: recuerda la altura antes de cargar y
 * compensa la diferencia cuando termina la carga.
 */
export function useOlderHistory({ containerRef, loadOlder }: UseOlderHistoryOptions): { loading: boolean; exhausted: boolean } {
  const [loading, setLoading] = useState(false);
  const [exhausted, setExhausted] = useState(false);
  const inFlight = useRef(false);
  const loaderRef = useRef(loadOlder);

  useEffect(() => {
    loaderRef.current = loadOlder;
  }, [loadOlder]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !loadOlder || exhausted) return;

    const onScroll = () => {
      const loader = loaderRef.current;
      if (!loader || inFlight.current || el.scrollTop > OLDER_HISTORY_THRESHOLD_PX) return;
      inFlight.current = true;
      setLoading(true);
      const previousHeight = el.scrollHeight;
      loader()
        .then((hasMore) => {
          if (!hasMore) setExhausted(true);
          window.requestAnimationFrame(() => {
            el.scrollTop += el.scrollHeight - previousHeight;
          });
        })
        .catch(() => undefined)
        .finally(() => {
          inFlight.current = false;
          setLoading(false);
        });
    };

    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [containerRef, loadOlder, exhausted]);

  return { loading, exhausted };
}
