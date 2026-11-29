import { LINK_TYPES } from '@orbit-hub/contracts';
import type { LinkType } from '@orbit-hub/contracts';

import { endKey, type LinkEnd } from './panel';
import type { LinkRecord } from './records';

/**
 * Las filas del selector del panel.
 *
 * Es el mismo conjunto de cosas que el selector de menciones (`@`) mas las dos
 * que el documento no puede citar: una fila de tarea y una coleccion. No se
 * reusa aquella hoja porque su `MentionPick.type` es `MentionType`, y ampliarla
 * meteria en el diario un chip que el parser rechaza.
 *
 * Puro: la seccion le pasa los registros que ya leyo y esta funcion decide que
 * se ofrece y en que orden.
 */

export interface LinkPickerOptions {
  /** Los tipos que esta seccion ofrece, o `undefined` para todos. */
  types: readonly LinkType[] | undefined;
  /** La entidad que esta abierta: no se ofrece a si misma. */
  exclude: LinkEnd | null;
  /** Lo que se ha escrito en el buscador. Vacio es no filtrar. */
  query: string;
  /**
   * Las puntas que ya estan enlazadas.
   *
   * Enlazar dos veces el mismo par escribe una fila que el servidor ya tiene:
   * el toque no cambia nada y parece un boton roto. Se ofrecen solo las que
   * todavia no lo estan.
   */
  linked?: ReadonlySet<string>;
}

/** Lo que el buscador ignora: mayusculas y espacios de los extremos. */
function normalise(value: string): string {
  return value.trim().toLocaleLowerCase();
}

/**
 * Los destinos que el selector pinta, agrupados por tipo y en el orden del
 * contrato.
 *
 * Un destino que es la propia entidad no se ofrece: el contrato y el CHECK de la
 * tabla no aceptan un vinculo que apunta a su origen, asi que ofrecerlo seria un
 * toque que no hace nada. Un tipo que la seccion no ofrece se cae aunque exista,
 * para que "enlazar desde una nota" no ofrezca otro bookmark si la pantalla
 * decidiera no hacerlo.
 */
export function linkPickerRows(
  records: LinkRecord[],
  options: LinkPickerOptions,
): LinkRecord[] {
  const tipos = options.types ?? LINK_TYPES;
  const permitidos = new Set<LinkType>(tipos);
  const buscado = normalise(options.query);

  return records
    .filter((record) => permitidos.has(record.type))
    // Por id y no por tipo: el contrato y el CHECK de la tabla comparan las dos
    // puntas por el id, sin mirar el tipo, asi que la misma cosa elegida con
    // otro tipo sigue siendo un vinculo que apunta a su origen.
    .filter(
      (record) =>
        options.exclude === null ||
        record.id.toLowerCase() !== options.exclude.id.toLowerCase(),
    )
    .filter((record) => !options.linked?.has(endKey(record)))
    .filter((record) => buscado.length === 0 || normalise(record.name).includes(buscado))
    .sort(
      (a, b) =>
        LINK_TYPES.indexOf(a.type) - LINK_TYPES.indexOf(b.type) ||
        a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
    );
}
