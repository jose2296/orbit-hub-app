/**
 * El arbol de cosas de la app, un nivel a la vez: los espacios, lo que hay dentro
 * de un espacio, lo que hay dentro de una carpeta y las tareas de una lista.
 *
 * Vive aqui, y no dentro del selector de menciones, porque hay dos selectores
 * —el `@` del documento y el panel de vinculos— que recorren la misma cuenta.
 * Entre ellos solo cambian los tipos que pueden elegir y si una lista se abre
 * para llegar a sus tareas; el resto es la misma regla, y estaba escrita una sola
 * vez para el `@` y ninguna para el panel, que ensenaba todo plano.
 *
 * Es puro: no lee la cache. Quien lo usa le pasa los registros que ya leyo, y por
 * eso las reglas del recorrido se prueban sin almacenamiento.
 */

import type { IconRef, ListKind } from '@orbit-hub/contracts';

/** Los siete tipos a los que un selector de la app puede llevar. */
export type PickerType =
  | 'workspace'
  | 'folder'
  | 'list'
  | 'list_item'
  | 'note'
  | 'collection'
  | 'bookmark';

/**
 * Un nivel del selector: `null` es la lista de espacios y, si no, `space:<id>`,
 * `folder:<id>` o `list:<id>`. Una tarea no es un nivel: se elige, no se abre.
 */
export type PickerLevel = string | null;

/** Lo minimo que el recorrido necesita saber de una cosa. */
export interface PickerNode<T extends PickerType = PickerType> {
  type: T;
  id: string;
  name: string;
  /** El espacio en el que esta. Un espacio es el suyo propio. */
  workspaceId: string | null;
  /** La carpeta que lo contiene; en una carpeta, su carpeta madre. */
  folderId: string | null;
  /** La lista de una tarea, que es donde se llega a ella. */
  listId?: string | null;
  /** Un tablero se dibuja distinto de una lista. */
  kind?: ListKind | null;
  /** El icono tal como se configuro: un emoji, un vector, o ninguno. */
  icon: IconRef | null;
  /** El emoji propio, cuando el icono es uno. */
  emoji?: string | null;
  /** El color del espacio, que es con lo que se pinta la fila. */
  colour: string | null;
}

/** Una fila ya resuelta: lo que se dibuja y lo que se elige. */
export interface PickerRow<T extends PickerType = PickerType> {
  key: string;
  type: T;
  id: string;
  name: string;
  /** El emoji que se dibuja antes del nombre: el propio, o el de su tipo. */
  icon: string;
  /** El icono configurado, para dibujarlo con `AppIcon` cuando no es un emoji. */
  iconRef: IconRef | null;
  colour: string | null;
  /** Si tocar la fila entra en ella, en vez de elegirla. */
  enters: boolean;
}

/** El emoji de cada tipo, para lo que no tiene uno propio. */
export const PICKER_TYPE_EMOJI: Record<PickerType, string> = {
  workspace: '🏠',
  folder: '📁',
  list: '📋',
  list_item: '✅',
  note: '📝',
  collection: '🗂️',
  bookmark: '🔖',
};

/** El emoji con el que se dibuja un tablero, para no confundirlo con una lista. */
export const BOARD_EMOJI = '🗂️';

/** El emoji que se pinta antes de un nombre, a partir de lo que la cosa tiene. */
export function pickerIconText(node: Pick<PickerNode, 'type' | 'emoji' | 'kind'>): string {
  const own = node.emoji ?? null;
  if (own !== null && own.length > 0) return own;
  if (node.type === 'list' && node.kind === 'board') return BOARD_EMOJI;
  return PICKER_TYPE_EMOJI[node.type];
}

/**
 * El orden de un nivel, de arriba abajo: primero lo que se abre —carpetas y
 * listas— y despues lo que solo se elige. Es como se lee un espacio en el resto
 * de la app, y una tarea va ultima porque solo aparece dentro de su lista.
 */
export const PICKER_ORDER: Record<PickerType, number> = {
  workspace: 0,
  folder: 0,
  list: 1,
  note: 2,
  collection: 3,
  bookmark: 4,
  list_item: 5,
};

function byName(a: PickerNode, b: PickerNode): number {
  return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
}

/** Si un tipo siempre se abre al tocarlo: un espacio y una carpeta contienen cosas. */
export function isPickerContainer(type: PickerType): boolean {
  return type === 'workspace' || type === 'folder';
}

export interface PickerLevelOptions {
  /**
   * Los tipos que ademas se abren al tocarlos.
   *
   * Por defecto ninguno: el selector de menciones no necesita bajar a las tareas
   * de una lista, y su comportamiento no cambia por compartir este modulo. El
   * panel de vinculos si, y por eso pasa una funcion que dice que listas tienen
   * algo que ofrecer dentro.
   */
  enters?: (node: PickerNode) => boolean;
}

/** Las filas de un nivel, en el orden en que se leen. */
export function levelRows<T extends PickerType>(
  nodes: readonly PickerNode<T>[],
  level: PickerLevel,
  options: PickerLevelOptions = {},
): PickerRow<T>[] {
  if (level === null) {
    return nodes
      .filter((node) => node.type === 'workspace')
      .sort(byName)
      .map((node) => rowOf(node, options));
  }

  const [kind, id] = splitLevel(level);

  // Las tareas no cuelgan de una carpeta sino de su lista: se llega a ellas
  // entrando en la lista, y por eso solo existen en ese nivel.
  if (kind === 'list') {
    return nodes
      .filter((node) => node.type === 'list_item' && node.listId === id)
      .sort(byName)
      .map((node) => rowOf(node, options));
  }

  const folders = new Set(nodes.filter((node) => node.type === 'folder').map((node) => node.id));
  const inside = nodes.filter((node) => {
    // Un espacio no esta dentro de otro, y una tarea no esta dentro de una
    // carpeta: su sitio es su lista y se llega por ella.
    if (node.type === 'workspace' || node.type === 'list_item') return false;
    if (node.workspaceId === null) return false;
    if (kind === 'space') {
      // Lo archivado en una carpeta que ya no esta se muestra al principio de su
      // espacio: escondido seria un dato que la persona no puede alcanzar.
      const orphan = node.folderId !== null && !folders.has(node.folderId);
      return node.workspaceId === id && (node.folderId === null || orphan);
    }
    return node.folderId === id;
  });

  return inside
    .sort((a, b) => {
      const byKind = PICKER_ORDER[a.type] - PICKER_ORDER[b.type];
      return byKind !== 0 ? byKind : byName(a, b);
    })
    .map((node) => rowOf(node, options));
}

/** El nivel que abre una fila, o `null` cuando la fila no es un contenedor abierto. */
export function levelOf<T extends PickerType>(
  row: Pick<PickerRow<T>, 'type' | 'id' | 'enters'>,
): PickerLevel {
  if (!row.enters) return null;
  if (row.type === 'workspace') return `space:${row.id}`;
  if (row.type === 'folder') return `folder:${row.id}`;
  if (row.type === 'list') return `list:${row.id}`;
  return null;
}

/** La clave del nivel de una cosa, para saber cual esta abierta. */
export function levelKeyOf(node: Pick<PickerNode, 'type' | 'id'>): string | null {
  if (node.type === 'workspace') return `space:${node.id}`;
  if (node.type === 'folder') return `folder:${node.id}`;
  if (node.type === 'list') return `list:${node.id}`;
  return null;
}

/** La cosa que el nivel tiene abierta, o `null` en la lista de espacios. */
export function nodeAt<T extends PickerType>(
  nodes: readonly PickerNode<T>[],
  level: PickerLevel,
): PickerNode<T> | null {
  if (level === null) return null;
  return nodes.find((node) => levelKeyOf(node) === level) ?? null;
}

/**
 * Si el nivel que se ve tiene uno encima.
 *
 * Se pregunta por el camino y no por la cosa abierta: son dos hechos distintos.
 * Un contenedor puede desaparecer de la cache mientras la hoja esta abierta
 * —borrado o movido desde otra pestana— y el nivel sigue teniendo vuelta. Si la
 * cabecera se pintara solo cuando `nodeAt` encuentra algo, la hoja se quedaria
 * sin nombre y sin forma de salir.
 */
export function pickerHasPath(path: readonly PickerLevel[]): boolean {
  return path.length > 0;
}

/**
 * Una fila sin mirar el arbol.
 *
 * Lo usan los resultados de una busqueda, que no estan en el nivel que se ve y
 * por eso nunca se abren: se eligen.
 */
export function pickerRowOf<T extends PickerType>(node: PickerNode<T>): PickerRow<T> {
  return rowOf(node, { enters: () => false });
}

function splitLevel(level: string): ['space' | 'folder' | 'list', string] {
  const at = level.indexOf(':');
  const kind = level.slice(0, at) as 'space' | 'folder' | 'list';
  return [kind, level.slice(at + 1)];
}

function rowOf<T extends PickerType>(
  node: PickerNode<T>,
  options: PickerLevelOptions,
): PickerRow<T> {
  return {
    key: `${node.type}:${node.id}`,
    type: node.type,
    id: node.id,
    name: node.name,
    icon: pickerIconText(node),
    iconRef: node.icon,
    colour: node.colour,
    enters: isPickerContainer(node.type) || options.enters?.(node) === true,
  };
}
