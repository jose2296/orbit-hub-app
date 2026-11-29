import { LINK_TYPES } from '@orbit-hub/contracts';
import type { LinkType } from '@orbit-hub/contracts';

import {
  levelRows,
  pickerRowOf,
  type PickerLevel,
  type PickerRow,
} from '@/lib/pickers/entity-levels';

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
 * Lo que si se comparte es el recorrido (`lib/pickers/entity-levels`): las dos
 * hojas ensenan la misma cuenta, un nivel a la vez, y solo se diferencian en que
 * tipos pueden elegir y en que una lista se abre para llegar a sus tareas.
 *
 * Puro: la seccion le pasa los registros que ya leyo y este modulo decide que se
 * ofrece, en que nivel y en que orden.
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

function byName(a: { name: string }, b: { name: string }): number {
  return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
}

/**
 * Si el selector puede ofrecer esta punta.
 *
 * Tres condiciones, y las tres son un toque que no haria nada: un tipo que la
 * seccion no ofrece, la propia entidad abierta —el contrato y el CHECK de la
 * tabla no aceptan un vinculo que apunta a su origen— y algo que ya esta
 * enlazado.
 */
export function linkPickerOffers(
  record: Pick<LinkRecord, 'type' | 'id'>,
  options: LinkPickerOptions,
): boolean {
  const tipos = options.types ?? LINK_TYPES;
  if (!tipos.includes(record.type)) return false;
  // Por id y no por tipo: el contrato y el CHECK de la tabla comparan las dos
  // puntas por el id, sin mirar el tipo, asi que la misma cosa elegida con otro
  // tipo sigue siendo un vinculo que apunta a su origen.
  if (
    options.exclude !== null &&
    record.id.toLowerCase() === options.exclude.id.toLowerCase()
  ) {
    return false;
  }
  return !options.linked?.has(endKey(record));
}

/** Las puntas que el selector ofrece, sin ordenar. */
export function linkPickerCandidates(
  records: readonly LinkRecord[],
  options: LinkPickerOptions,
): LinkRecord[] {
  return records.filter((record) => linkPickerOffers(record, options));
}

/**
 * Los destinos del selector en una sola lista, agrupados por tipo y en el orden
 * del contrato.
 *
 * Es la busqueda plana de antes, que sigue existiendo para quien la use; la hoja
 * ya recorre el arbol y solo cae aqui cuando alguien escribe.
 */
export function linkPickerRows(
  records: LinkRecord[],
  options: LinkPickerOptions,
): LinkRecord[] {
  const buscado = normalise(options.query);

  return linkPickerCandidates(records, options)
    .filter((record) => buscado.length === 0 || normalise(record.name).includes(buscado))
    .sort(
      (a, b) =>
        LINK_TYPES.indexOf(a.type) - LINK_TYPES.indexOf(b.type) || byName(a, b),
    );
}

/**
 * Las filas del nivel que se esta viendo.
 *
 * Los contenedores se ofrecen siempre, enlazados o no, porque son el camino
 * hasta lo que hay dentro: esconder una carpeta enlazada dejaria sus notas sin
 * forma de alcanzarlas. Lo que si se cae es la fila que no se abre y que
 * tampoco se puede elegir, que seria un toque sin respuesta.
 *
 * Una lista se abre solo cuando tiene alguna tarea que ofrecer; si todas sus
 * tareas ya estan enlazadas, la lista se elige y no se entra.
 */
export function linkPickerLevelRows(
  records: readonly LinkRecord[],
  level: PickerLevel,
  options: LinkPickerOptions,
): PickerRow[] {
  const listsWithTasks = new Set(
    records
      .filter(
        (record) =>
          record.type === 'list_item' &&
          record.listId !== null &&
          linkPickerOffers(record, options),
      )
      .map((record) => record.listId),
  );

  return levelRows(records, level, {
    enters: (node) => node.type === 'list' && listsWithTasks.has(node.id),
  }).filter((row) => row.enters || linkPickerOffers(row, options));
}

/**
 * Los resultados de la busqueda, en toda la cuenta.
 *
 * Quien escribe un nombre no sabe en que carpeta esta: filtrar solo el nivel que
 * se ve diria "no hay nada" sobre algo que existe, que es peor que no buscar.
 * Por eso los resultados salen de cualquier nivel y cada uno lleva su ruta
 * (`trail`), para que se sepa de donde vino.
 *
 * La ruta viene ya resuelta en la fila y no se pide al pintar: el indice de la
 * cuenta se construye una vez por busqueda, no una vez por fila y por tecla.
 */
export interface LinkPickerSearchRow extends PickerRow {
  /** Donde vive la cosa, en nombres: `Casa › Cine › Marvel`. */
  trail: string;
}

export function linkPickerSearchRows(
  records: readonly LinkRecord[],
  options: LinkPickerOptions,
): LinkPickerSearchRow[] {
  const buscado = normalise(options.query);
  if (buscado.length === 0) return [];

  const trailOf = linkPickerTrailIndex(records);

  return linkPickerCandidates(records, options)
    .filter((record) => normalise(record.name).includes(buscado))
    .sort(
      (a, b) =>
        LINK_TYPES.indexOf(a.type) - LINK_TYPES.indexOf(b.type) || byName(a, b),
    )
    .map((record) => ({ ...pickerRowOf(record), trail: trailOf(record) }));
}

/** La clave de una cosa en el indice, sin mirar mayusculas. */
function keyOf(type: LinkType, id: string): string {
  return `${type}:${id.toLowerCase()}`;
}

function indexOf(records: readonly LinkRecord[]): Map<string, LinkRecord> {
  return new Map(records.map((record) => [keyOf(record.type, record.id), record]));
}

/**
 * La cuenta indexada una vez, para pedirle la ruta de muchas cosas.
 *
 * `linkPickerTrail` construye el indice en cada llamada, que esta bien para una
 * consulta suelta y es caro para pintar filas: seria la cuenta entera por fila y
 * por tecla. Una busqueda indexa una vez y pregunta todas las veces que haga
 * falta.
 */
export function linkPickerTrailIndex(
  records: readonly LinkRecord[],
): (target: Pick<LinkRecord, 'type' | 'id'>) => string {
  const byKey = indexOf(records);
  return (target) => trailFrom(byKey, target);
}

/**
 * Donde vive una cosa, en nombres: `Casa › Cine › Marvel`.
 *
 * Para un resultado de la busqueda, que no esta en el nivel que se ve. Va del
 * espacio hacia dentro, sin el nombre de la propia cosa, y una tarea empieza en
 * su lista. Un ciclo en los datos no cuelga la busqueda: se corta al repetir una
 * carpeta, que es lo mismo que hace el arbol al recorrerlo.
 */
export function linkPickerTrail(
  records: readonly LinkRecord[],
  target: Pick<LinkRecord, 'type' | 'id'>,
): string {
  return trailFrom(indexOf(records), target);
}

function trailFrom(
  byKey: ReadonlyMap<string, LinkRecord>,
  target: Pick<LinkRecord, 'type' | 'id'>,
): string {
  const names: string[] = [];

  let node = byKey.get(keyOf(target.type, target.id));
  if (node === undefined) return '';

  if (node.type === 'list_item' && node.listId !== null) {
    const list = byKey.get(keyOf('list', node.listId));
    if (list !== undefined) {
      names.unshift(list.name);
      node = list;
    }
  }

  // El propio destino entra en lo visto: una carpeta que se tiene a si misma por
  // madre no agrega su nombre dos veces.
  const seen = new Set<string>([target.id.toLowerCase()]);
  let folderId = node.folderId;
  while (folderId !== null && !seen.has(folderId)) {
    seen.add(folderId);
    const folder = byKey.get(keyOf('folder', folderId));
    if (folder === undefined) break;
    names.unshift(folder.name);
    folderId = folder.folderId;
  }

  const space =
    node.workspaceId === null ? undefined : byKey.get(keyOf('workspace', node.workspaceId));
  if (space !== undefined) names.unshift(space.name);

  return names.join(' › ');
}
