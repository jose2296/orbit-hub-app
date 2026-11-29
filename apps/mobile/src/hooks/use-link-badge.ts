import { useSyncExternalStore } from 'react';

import {
  linkBadgesSnapshot,
  subscribeToLinkBadges,
  type LinkBadge,
} from '@/lib/links/badges';
import { endKey } from '@/lib/links/panel';

/**
 * El primer vinculo de una tarea, para el chip de su fila.
 *
 * Lee del mapa compartido de `lib/links/badges`: una sola lectura de las filas
 * de `link` para todas las filas visibles, y una sola suscripcion al store. Lo
 * que esta funcion evita es exactamente el coste que la fila no puede pagar —
 * una consulta por fila, y otra por cada aviso de autoguardado.
 *
 * `null` es "no hay vinculo", que es tambien "todavia no se ha leido": un chip
 * que aparece una decima despues es mejor que una fila que bloquea la lista.
 */
export function useLinkBadge(itemId: string): LinkBadge | null {
  const badges = useSyncExternalStore(
    subscribeToLinkBadges,
    linkBadgesSnapshot,
    linkBadgesSnapshot,
  );

  return badges.get(endKey({ type: 'list_item', id: itemId })) ?? null;
}
