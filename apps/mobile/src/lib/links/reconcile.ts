import type { Link, LinkType } from '@orbit-hub/contracts';
import { linkIdFor, mentionsOf, pairKeyOf } from '@orbit-hub/contracts';

/**
 * La reconciliacion de menciones de una nota.
 *
 * El documento es la verdad de las menciones: lo que tiene un chip tiene que ser
 * un vinculo, y lo que ya no lo tiene deja de serlo. Solo lo derivable, eso si:
 * un vinculo creado a mano no se puede reconstruir de nada y esta funcion nunca
 * lo devuelve en `remove`.
 *
 * Las dos funciones son puras y no leen ni escriben nada. La lectura de la cache
 * y el encolado del outbox viven en `saveNoteAction`, que es quien conoce la
 * nota; asi una nota se puede guardar sin conectividad y el resultado de la
 * reconciliacion se puede probar sin un store.
 */

/** El vinculo que un chip del documento pide. El id sale de la pareja, no del azar. */
export type WantedLink = {
  id: string;
  fromType: 'note';
  fromId: string;
  toType: LinkType;
  toId: string;
  origin: 'mention';
};

/** La clave canonica de las puntas, que es la identidad del vinculo en el servidor. */
function keyOf(ends: {
  fromType: LinkType;
  fromId: string;
  toType: LinkType;
  toId: string;
}): string {
  return pairKeyOf(ends.fromType, ends.fromId, ends.toType, ends.toId);
}

/**
 * Los vinculos que el documento de `noteId` pide, con el id ya derivado.
 *
 * Un chip a la propia nota se descarta: el contrato y el CHECK de la tabla no
 * aceptan un vinculo que apunta a su origen, y encolarlo seria una operacion que
 * el servidor rechaza en cada guardado. El resto ya viene sin repetir del
 * extractor.
 */
export function linksForMentions(noteId: string, document: string): WantedLink[] {
  const wanted: WantedLink[] = [];

  for (const mention of mentionsOf(document)) {
    // Un id de elemento es el mismo escrito en mayusculas que en minusculas.
    if (mention.id.toLowerCase() === noteId.toLowerCase()) continue;

    wanted.push({
      id: linkIdFor(pairKeyOf('note', noteId, mention.type, mention.id)),
      fromType: 'note',
      fromId: noteId,
      toType: mention.type,
      toId: mention.id,
      origin: 'mention',
    });
  }

  return wanted;
}

/**
 * Que hay que crear y que hay que borrar para que la cache diga lo que el
 * documento dice.
 *
 * Se compara por la pareja y no por el id: la identidad de un vinculo es el par,
 * y una fila que entro por otro camino --un vinculo manual del mismo par, o una
 * fila de antes de que el id se derivara-- sigue siendo el mismo vinculo. Por eso
 * una fila que ya existe no se vuelve a crear aunque su id no sea el derivado: el
 * servidor unificaria el origen y no cambiaria nada, y el outbox quedaria con una
 * operacion de mas.
 *
 * `remove` es solo lo que se puede volver a derivar: `origin === 'mention'`. Un
 * vinculo manual sobrevive a cualquier guardado, aunque el documento no lo nombre.
 */
export function reconcileLinks(
  existing: Link[],
  wanted: WantedLink[],
): { create: WantedLink[]; remove: Link[] } {
  const wantedKeys = new Set(wanted.map(keyOf));
  const existingKeys = new Set(existing.map(keyOf));

  return {
    create: wanted.filter((link) => !existingKeys.has(keyOf(link))),
    remove: existing.filter(
      (link) => link.origin === 'mention' && !wantedKeys.has(keyOf(link)),
    ),
  };
}
