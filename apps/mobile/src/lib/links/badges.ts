import type { IconRef } from '@orbit-hub/contracts';

import { getLocalStoreReady, subscribeToLocalStore } from '@/lib/offline';

import {
  endKey,
  linkedRowsFor,
  sameEnd,
  type LinkEnd,
} from './panel';
import { linkFromRow, type CachedLink } from './record';
import {
  LINK_TYPE_EMOJI,
  readLinkRecordsFor,
  type LinkRecord,
} from './records';

/**
 * El primer vinculo de cada entidad, listo para un chip de fila.
 *
 * ------------------------------------------------------------------
 * POR QUE UN MAPA Y NO UNA CONSULTA POR FILA
 * ------------------------------------------------------------------
 *
 * La fila de una tarea se pinta en listas largas, y un chip no puede costar una
 * lectura del almacen por fila. La lectura estrecha que ya usa el panel es
 * `listCached('link')` —un tipo, no los siete— pero repetirla por cada fila
 * visible, y otra vez por cada aviso del store, es justo el coste que este
 * feature evito en el panel. Asi que se lee una vez y se reparte: este modulo
 * mantiene el mapa de todas las puntas, un solo lector y una sola suscripcion,
 * y cada fila solo pregunta por su id.
 *
 * ------------------------------------------------------------------
 * EL ORDEN ES EL DEL PANEL
 * ------------------------------------------------------------------
 *
 * El chip ensena el **primer** vinculo tal como lo ordena el panel: por el orden
 * de `LINK_TYPES`, las puntas disponibles antes que las que no estan en la
 * cache, y por la clave del destino. No es un orden propio de la fila; usar
 * `linkedRowsFor` es lo que garantiza que la fila y el panel no ensenen dos
 * "primeros" distintos.
 */
export interface LinkBadge {
  linkId: string;
  target: LinkEnd;
  /** El nombre actual del destino, o `null` si no esta en la cache. */
  name: string | null;
  /** El emoji que se dibuja: el propio o el de su tipo. */
  emoji: string;
  /** El icono configurado, para dibujarlo con `AppIcon` cuando no es un emoji. */
  icon: IconRef | null;
}

function iconSignature(icon: IconRef | null): string {
  return icon === null ? '' : JSON.stringify(icon);
}

function sameBadge(a: LinkBadge | undefined, b: LinkBadge | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return (
    a.linkId === b.linkId &&
    endKey(a.target) === endKey(b.target) &&
    a.name === b.name &&
    a.emoji === b.emoji &&
    iconSignature(a.icon) === iconSignature(b.icon)
  );
}

function sameBadges(
  before: ReadonlyMap<string, LinkBadge>,
  after: ReadonlyMap<string, LinkBadge>,
): boolean {
  if (before.size !== after.size) return false;
  for (const [key, badge] of after) {
    if (!sameBadge(before.get(key), badge)) return false;
  }
  return true;
}

/**
 * El mapa a partir de las filas y los destinos ya leidos, **sin tocar la cache**.
 *
 * Vive aparte para poder probar la regla —que se enlaza y en que orden— sin un
 * almacen: las filas y los registros entran como datos, y lo que sale es lo que
 * se pinta.
 */
export function linkBadgesFrom(
  rows: readonly CachedLink[],
  records: ReadonlyMap<string, LinkRecord>,
): Map<string, LinkBadge> {
  const bySide = new Map<string, { side: LinkEnd; links: CachedLink[] }>();

  for (const link of rows) {
    const from: LinkEnd = { type: link.fromType, id: link.fromId };
    const to: LinkEnd = { type: link.toType, id: link.toId };
    // Un vinculo que apunta a si mismo no es una relacion y no se pinta.
    if (sameEnd(from, to)) continue;

    for (const side of [from, to] as const) {
      const key = endKey(side);
      const entry = bySide.get(key) ?? { side, links: [] };
      entry.links.push(link);
      bySide.set(key, entry);
    }
  }

  const available = new Set(records.keys());
  const badges = new Map<string, LinkBadge>();

  for (const [key, entry] of bySide) {
    const first = linkedRowsFor(entry.links, entry.side, available)[0]?.rows[0];
    if (first === undefined) continue;

    const record: LinkRecord | null =
      records.get(endKey(first.target)) ?? null;
    badges.set(key, {
      linkId: first.linkId,
      target: first.target,
      name: record?.name ?? null,
      emoji: record?.emoji ?? LINK_TYPE_EMOJI[first.target.type],
      icon: record?.icon ?? null,
    });
  }

  return badges;
}

/**
 * Un pase por las filas de `link` y otro por los destinos que esas filas nombran.
 *
 * La lectura de destinos es la acotada de `readLinkRecordsFor`: un `getCached`
 * por punta, y solo las puntas que algun vinculo nombra. No se llama a
 * `readLinkRecords`, que recorre y parsea los siete tipos.
 */
export async function readLinkBadges(): Promise<Map<string, LinkBadge>> {
  const store = await getLocalStoreReady();
  const rows = (await store.listCached('link'))
    .map(linkFromRow)
    .filter((link): link is CachedLink => link !== null && link.deletedAt === null);

  // Las puntas que las filas nombran, sin repetir: lo que hay que resolver.
  const ends = new Map<string, LinkEnd>();
  for (const link of rows) {
    const from: LinkEnd = { type: link.fromType, id: link.fromId };
    const to: LinkEnd = { type: link.toType, id: link.toId };
    if (sameEnd(from, to)) continue;
    ends.set(endKey(from), from);
    ends.set(endKey(to), to);
  }

  const { records } = await readLinkRecordsFor([...ends.values()]);
  return linkBadgesFrom(rows, records);
}

/*
 * El mapa, compartido y con una sola suscripcion.
 *
 * `reading` deduplica las lecturas que se piden mientras una esta en vuelo, y
 * `again` no deja perder el aviso que llego en medio: sin el, el segundo cambio
 * de la cache se quedaba esperando al siguiente.
 */
let badges: ReadonlyMap<string, LinkBadge> = new Map();
let reading: Promise<void> | null = null;
let again = false;
let releaseStore: (() => void) | null = null;

const listeners = new Set<() => void>();

function announce(): void {
  for (const listener of listeners) listener();
}

async function readAgain(): Promise<void> {
  if (reading !== null) {
    again = true;
    return reading;
  }

  reading = (async () => {
    try {
      do {
        again = false;
        const next = await readLinkBadges();
        // Un autoguardado de una nota no cambia ningun vinculo: el mapa igual no
        // despierta a las filas, que son muchas y no tienen nada nuevo que ver.
        if (!sameBadges(badges, next)) {
          badges = next;
          announce();
        }
      } while (again);
    } finally {
      reading = null;
    }
  })();

  return reading;
}

/** La lectura empieza con el primer lector y para con el ultimo. */
function ensureSubscription(): void {
  if (releaseStore !== null) return;
  releaseStore = subscribeToLocalStore(() => {
    void readAgain();
  });
  void readAgain();
}

export function subscribeToLinkBadges(listener: () => void): () => void {
  listeners.add(listener);
  ensureSubscription();

  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && releaseStore !== null) {
      releaseStore();
      releaseStore = null;
    }
  };
}

/** La instantanea que `useSyncExternalStore` compara: cambia solo al cambiar el mapa. */
export function linkBadgesSnapshot(): ReadonlyMap<string, LinkBadge> {
  return badges;
}
