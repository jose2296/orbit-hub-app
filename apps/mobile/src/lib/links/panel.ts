import { LINK_TYPES, mentionsOf } from '@orbit-hub/contracts';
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
  /**
   * Si el documento de una de las dos puntas escribe el par con un `@`.
   *
   * La fila puede ser `manual` y estar mencionada a la vez —la nota enlaza la
   * lista a mano y ademas la cita—. Mientras el texto lo diga, el par es del
   * texto: desenlazarlo desde el panel apagaria la fila y dejaria el chip
   * escrito, que es justo la desavenencia entre panel y nota que hay que evitar.
   * Ver `canUnlink`.
   */
  mentioned: boolean;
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
 * **Solo los manuales, y solo si el texto no lo reclama.** Un vinculo `mention`
 * no es una fila suelta: es lo que dice el texto de una nota, y el proximo
 * guardado lo vuelve a derivar del documento. Borrarlo desde aqui no desenlaza
 * nada — el chip sigue escrito y el vinculo reaparece — asi que la unica salida
 * honesta es decir de donde viene y mandar a quitar el `@` de la nota.
 *
 * Un `manual` cuyo par aparece mencionado en el documento de cualquiera de las
 * dos puntas cae en el mismo caso aunque su origen no lo diga: la fila manual y
 * el chip del texto son el mismo par, y la reconciliacion ya decidio que la
 * lapida manual gana. Desenlazarlo dejaria el panel sin fila y el documento con
 * el `@`, o sea el panel y la nota en desacuerdo sobre algo que existe. Mientras
 * haya mencion, el par se quita del texto; cuando el `@` se va, vuelve a ser una
 * fila manual normal.
 *
 * La regla vive aqui, en una funcion, y no en el JSX: la seccion la usa para
 * decidir si ofrece la accion, y las acciones la vuelven a usar antes de
 * escribir, porque un control que no se pinta no es una garantia.
 */
export function canUnlink(row: Pick<LinkedRow, 'origin' | 'mentioned'>): boolean {
  return row.origin === 'manual' && !row.mentioned;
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
 * puede, para que el limite del vinculo mencionado valga tambien por esta puerta
 * y no haya dos reglas que se puedan contradecir.
 *
 * El nombre se pasa y no se traduce aqui: este modulo es puro y no sabe de idiomas.
 */
export function chipActions(
  row: Pick<LinkedRow, 'origin' | 'mentioned'>,
  label: string,
): LinkChipAction[] {
  return canUnlink(row) ? [{ name: 'unlink', label }] : [];
}

/**
 * Que dice el chip sobre lo que se puede hacer con el, sin decir como se dice.
 *
 * El aviso y el sufijo del nombre accesible tienen que contar lo mismo, y el
 * limite del vinculo mencionado tiene su propio mensaje: no es "viene de una
 * mencion" —el origen es manual— sino "tambien esta en el texto". Devolver una
 * clave semantica y no un texto deja esa decision probada sin un renderer y sin
 * depender de un idioma.
 */
export type ChipHint = 'mention' | 'mentioned' | 'open' | 'unlink' | null;

/**
 * El aviso de un chip.
 *
 * Gana lo que el texto reclama, porque es lo unico que no se puede resolver
 * desde el panel: una mencion no navega y no se desenlaza, y un par mencionado
 * tampoco se desenlaza aunque la fila sea manual. Despues, abrir si se puede, y
 * si no, desenlazar (que es lo que queda a la pulsacion larga). `null` es un chip
 * sin nada que anunciar: su destino no esta y el texto no lo menciona.
 */
export function chipHint(
  row: Pick<LinkedRow, 'origin' | 'mentioned'>,
  canOpen: boolean,
): ChipHint {
  if (row.origin === 'mention') return 'mention';
  if (row.mentioned) return 'mentioned';
  if (canOpen) return 'open';
  return canUnlink(row) ? 'unlink' : null;
}

/** El documento de cada punta que es una nota, por la clave de la punta. */
export type NoteDocuments = ReadonlyMap<string, string>;

type Mention = { type: LinkType; id: string };

/** Las menciones de una punta, o `null` cuando su documento no esta en la cache. */
function mentionsIn(documents: NoteDocuments, end: LinkEnd): readonly Mention[] | null {
  const document = documents.get(endKey(end));
  return document === undefined ? null : mentionsOf(document);
}

function mentionsInclude(mentions: readonly Mention[], end: LinkEnd): boolean {
  return mentions.some((mention) => sameEnd(mention, end));
}

/**
 * Si el par esta escrito en el documento de alguna de sus dos notas.
 *
 * Se miran las dos puntas y no solo la que se esta mirando: el par es el mismo
 * mire desde donde mire, y una lista que menciona a una nota enlaza el mismo
 * vinculo que la nota que menciona a la lista. Un documento ausente es "no
 * menciona" y no una mencion optimista: sin la nota en la cache no hay nada que
 * leer, y el vinculo se comporta como antes de esta regla.
 */
export function mentionedInNoteDocuments(
  left: LinkEnd,
  right: LinkEnd,
  documents: NoteDocuments,
): boolean {
  const leftMentions = mentionsIn(documents, left);
  if (leftMentions !== null && mentionsInclude(leftMentions, right)) return true;

  const rightMentions = mentionsIn(documents, right);
  return rightMentions !== null && mentionsInclude(rightMentions, left);
}

/**
 * Las claves de los destinos cuyo par esta escrito en el texto, vistos desde
 * `side`.
 *
 * Se parsea cada documento una sola vez por lectura y no una vez por fila: un
 * aviso del store vuelve a pintar todos los chips, y una nota larga validada y
 * tokenizada por chip es el tipo de coste que este panel ya evito al dejar de
 * recorrer los siete tipos de la cache.
 */
export function mentionedTargets(
  links: LinkEndLike[],
  side: LinkEnd,
  documents: NoteDocuments,
): Set<string> {
  const cache = new Map<string, readonly Mention[] | null>();
  const mentionsOfEnd = (end: LinkEnd): readonly Mention[] | null => {
    const key = endKey(end);
    if (!cache.has(key)) cache.set(key, mentionsIn(documents, end));
    return cache.get(key) ?? null;
  };

  const out = new Set<string>();

  for (const link of links) {
    if (link.deletedAt !== null) continue;

    const target = otherEndOf(link, side);
    if (target === null) continue;

    const fromSide = mentionsOfEnd(side);
    const fromTarget = mentionsOfEnd(target);
    const mentioned =
      (fromSide !== null && mentionsInclude(fromSide, target)) ||
      (fromTarget !== null && mentionsInclude(fromTarget, side));

    if (mentioned) out.add(endKey(target));
  }

  return out;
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
 *
 * `mentioned` llega ya resuelto como un conjunto de claves de destino, igual que
 * `available`: quien lee los documentos es el hook, y esta funcion solo decide
 * que se pinta con esa respuesta. Sin conjunto, ninguna fila esta mencionada.
 */
export function linkedRowsFor(
  links: LinkEndLike[],
  side: LinkEnd,
  available: ReadonlySet<string>,
  mentioned: ReadonlySet<string> = new Set(),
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
      mentioned: mentioned.has(clave),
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
