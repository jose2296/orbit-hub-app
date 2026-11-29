import { linkOriginSchema, linkTypeSchema } from '@orbit-hub/contracts';
import type { Link, LinkOrigin, LinkType } from '@orbit-hub/contracts';

import type { CachedEntity } from '@/lib/offline/local-store';

/**
 * Un vinculo leido de la cache.
 *
 * Los extremos y el origen, que es todo lo que el panel necesita. No se valida
 * con `linkSchema` a proposito: un create recien escrito por este cliente
 * todavia no tiene espacio ni dueno —los deriva el servidor de las puntas— y el
 * contrato completo exige exactamente uno de los dos. Leerlo con el contrato
 * entero rechazaria la fila que se acaba de crear, que es justo la que hay que
 * pintar en el momento en que se crea.
 *
 * Lo que si se valida es lo que el cliente puede inventar: los dos tipos y el
 * origen. Un payload con una punta que no es del conjunto cerrado no es un
 * vinculo, y dibujarlo seria un chip que abre nada.
 */
export type CachedLink = Pick<
  Link,
  'id' | 'version' | 'deletedAt' | 'fromType' | 'fromId' | 'toType' | 'toId' | 'origin'
>;

function text(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * La fila de la cache como vinculo, o `null` si no lo es.
 *
 * Lo pendiente gana al payload, igual que en las demas entidades: lo ultimo
 * escrito en este dispositivo es lo que la persona acaba de ver.
 */
export function linkFromRow(row: CachedEntity): CachedLink | null {
  let payload: Record<string, unknown>;
  let pending: Record<string, unknown> = {};
  try {
    payload = JSON.parse(row.payload) as Record<string, unknown>;
    // Lo pendiente puede ser basura —una fila escrita por una version anterior—
    // y una fila del outbox no puede tumbar el panel.
    if (row.pending !== null) pending = JSON.parse(row.pending) as Record<string, unknown>;
  } catch {
    return null;
  }

  const record = { ...payload, ...pending };

  const fromType = linkTypeSchema.safeParse(record['fromType']);
  const toType = linkTypeSchema.safeParse(record['toType']);
  if (!fromType.success || !toType.success) return null;

  const fromId = text(record['fromId']);
  const toId = text(record['toId']);
  if (fromId === null || toId === null) return null;

  // Ausente es el default del contrato, que es `manual`; un valor que no es del
  // enum no se adivina y deja la fila fuera.
  const origin = linkOriginSchema.safeParse(record['origin'] ?? 'manual');
  if (!origin.success) return null;

  return {
    id: row.entityId,
    version: row.version,
    deletedAt: row.deletedAt,
    fromType: fromType.data as LinkType,
    fromId,
    toType: toType.data as LinkType,
    toId,
    origin: origin.data as LinkOrigin,
  };
}
