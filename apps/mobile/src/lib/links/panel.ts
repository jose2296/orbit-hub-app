import { LINK_TYPES } from '@orbit-hub/contracts';
import type { Link, LinkOrigin, LinkType } from '@orbit-hub/contracts';

/**
 * Que extremos de un vinculo se ven desde uno de ellos.
 *
 * Un vinculo no tiene direccion para quien lo mira: la nota que menciona una
 * lista y la lista mencionada por la nota son el mismo par, y las dos pantallas
 * tienen que decir lo mismo. Por eso lo que se devuelve es **el otro extremo** y
 * no `from`/`to`: una pantalla que leyera el sentido del reclamo mostraria la
 * mitad de sus vinculos.
 *
 * Todo lo de aqui es puro. La cache la lee el hook y la disponibilidad llega como
 * un conjunto de claves, asi que las reglas de que se ve se prueban sin un
 * store.
 */

/** Una punta: el tipo de cosa y su id. La forma que la seccion recibe como entidad. */
export interface LinkEnd {
  type: LinkType;
  id: string;
}

export type LinkEndLike = Pick<Link, 'id' | 'fromType' | 'fromId' | 'toType' | 'toId' | 'origin' | 'deletedAt'>;

/** Lo minimo que el panel necesita de una fila: los extremos y de donde salio. */
export interface LinkedRow {
  linkId: string;
  origin: LinkOrigin;
  /** El otro extremo, ya resuelto desde la punta que se esta mirando. */
  target: LinkEnd;
  /**
   * Si el otro extremo esta en la cache.
   *
   * `false` no es "no hay vinculo": es un vinculo a algo que todavia no llego, o
   * a algo que ya no esta. Las dos cosas se pintan apagadas y **no desaparecen**:
   * una fila que se esconde sola es una fila que la persona cree que perdio.
   */
  available: boolean;
}

export interface LinkedGroup {
  type: LinkType;
  rows: LinkedRow[];
}

/** La clave de una punta: el tipo y el id, con el id normalizado. */
export function endKey(end: LinkEnd): string {
  return `${end.type}:${end.id.toLowerCase()}`;
}

/** Dos puntas son la misma cuando lo son el tipo y el id; las mayusculas no cuentan. */
export function sameEnd(left: LinkEnd, right: LinkEnd): boolean {
  return left.type === right.type && left.id.toLowerCase() === right.id.toLowerCase();
}

/**
 * El otro extremo del vinculo visto desde `side`, o `null` si `side` no es una
 * de sus puntas.
 *
 * Un vinculo que apunta a si mismo devuelve `null` por los dos lados: no se
 * dibuja como una relacion que no existe. La comparacion de ids ignora
 * mayusculas por la misma razon que el contrato.
 */
export function otherEndOf(link: LinkEndLike, side: LinkEnd): LinkEnd | null {
  const from: LinkEnd = { type: link.fromType, id: link.fromId };
  const to: LinkEnd = { type: link.toType, id: link.toId };

  if (from.id.toLowerCase() === to.id.toLowerCase()) return null;

  if (sameEnd(from, side)) return to;
  if (sameEnd(to, side)) return from;
  return null;
}

/**
 * Si un vinculo se puede desenlazar desde el panel.
 *
 * **Solo los manuales.** Un vinculo `mention` no es una fila suelta: es lo que
 * dice el texto de una nota, y el proximo guardado lo vuelve a derivar del
 * documento. Borrarlo desde aqui no desenlaza nada — el chip sigue escrito y el
 * vinculo reaparece — asi que la unica salida honesta es decir de donde viene y
 * mandar a quitar el `@` de la nota.
 *
 * La regla vive aqui, en una funcion, y no en el JSX: la seccion la usa para
 * decidir si ofrece la accion, y las acciones la vuelven a usar antes de
 * escribir, porque un control que no se pinta no es una garantia.
 */
export function canUnlink(origin: LinkOrigin): boolean {
  return origin === 'manual';
}

/** Una accion del chip que no es un toque: hoy, desenlazar. */
export interface LinkChipAction {
  name: 'unlink';
  /** El nombre que el lector de pantalla lee en el rotor de acciones. */
  label: string;
}

/**
 * Las acciones de accesibilidad de un chip.
 *
 * La pulsacion larga no existe para quien usa un lector de pantalla: sin una
 * accion en el arbol, un chip se puede abrir o no, pero no se puede desenlazar de
 * ninguna manera. La accion se ofrece exactamente donde `canUnlink` dice que se
 * puede, para que el limite del vinculo de mencion valga tambien por esta puerta
 * y no haya dos reglas que se puedan contradecir.
 *
 * El nombre se pasa y no se traduce aqui: este modulo es puro y no sabe de idiomas.
 */
export function chipActions(origin: LinkOrigin, label: string): LinkChipAction[] {
  return canUnlink(origin) ? [{ name: 'unlink', label }] : [];
}

/**
 * Los vinculos de una entidad, agrupados por el tipo de su otro extremo.
 *
 * - Se ignoran las filas con lapida: un vinculo desenlazado no se pinta.
 * - Se ignora el par que apunta a si mismo, y se descarta el duplicado: la
 *   identidad de un vinculo es la pareja, aunque la cache traiga dos filas de
 *   una version anterior.
 * - Los grupos salen en el orden de `LINK_TYPES`, que es el orden en que la app
 *   piensa sus cosas, y no en el que las filas llegaron de la cache.
 * - Las filas de un grupo van las disponibles primero, y despues por la clave de
 *   su destino, para que dos renders no las bailen.
 */
export function linkedRowsFor(
  links: LinkEndLike[],
  side: LinkEnd,
  available: ReadonlySet<string>,
): LinkedGroup[] {
  const porTipo = new Map<LinkType, Map<string, LinkedRow>>();

  for (const link of links) {
    if (link.deletedAt !== null) continue;

    const target = otherEndOf(link, side);
    if (target === null) continue;

    const clave = endKey(target);
    const filas = porTipo.get(target.type) ?? new Map<string, LinkedRow>();
    if (filas.has(clave)) continue;

    filas.set(clave, {
      linkId: link.id,
      origin: link.origin,
      target,
      available: available.has(clave),
    });
    porTipo.set(target.type, filas);
  }

  return LINK_TYPES.filter((type) => porTipo.has(type)).map((type) => ({
    type,
    rows: [...(porTipo.get(type) ?? new Map<string, LinkedRow>()).values()].sort(
      (a, b) =>
        Number(b.available) - Number(a.available) ||
        endKey(a.target).localeCompare(endKey(b.target)),
    ),
  }));
}
