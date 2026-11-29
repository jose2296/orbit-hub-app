import { iconRefSchema } from '@orbit-hub/contracts';
import type { IconRef, LinkType, ListKind } from '@orbit-hub/contracts';

import { hostDe } from '@/lib/bookmarks/title';
import { getLocalStoreReady } from '@/lib/offline';
import type { CachedEntity } from '@/lib/offline';
import { routeForList } from '@/lib/lists/route';

import { endKey } from './panel';
/**
 * Lo que el panel sabe de cada cosa a la que puede apuntar un vinculo.
 *
 * Es el hermano de `readMentionRecords` y no el mismo lector, por una razon que
 * importa: una mencion solo puede apuntar a cinco tipos —el extractor de chips
 * no conoce mas— y un vinculo apunta a siete. Compartir el lector obligaria a
 * ensenarle a `MentionRecord` dos tipos que el documento no puede citar, y el
 * dia que el chip los citara el parser los rechazaria en silencio.
 *
 * El nombre y la ruta se resuelven al pintar, asi que renombrar el destino no
 * toca ninguna fila; ver el spec.
 */

/** El nombre con el que se dibuja un destino que no tiene uno propio. */
export const LINK_TYPE_EMOJI: Record<LinkType, string> = {
  workspace: '🏠',
  folder: '📁',
  list: '📋',
  list_item: '✅',
  note: '📝',
  collection: '🗂️',
  bookmark: '🔖',
};

export interface LinkRecord {
  type: LinkType;
  id: string;
  /** El nombre actual del destino, ya resuelto desde la cache. */
  name: string;
  /** El emoji que se dibuja antes del nombre: el que se le dio, o el de su tipo. */
  emoji: string | null;
  /** El icono configurado, para dibujarlo con `AppIcon` cuando no es un emoji. */
  icon: IconRef | null;
  workspaceId: string | null;
  /** La carpeta que lo contiene; en una carpeta, su carpeta madre. */
  folderId: string | null;
  /** El tipo de lista, para que un tablero abra el tablero. */
  kind: ListKind | null;
  /** La lista de una tarea, que es a donde lleva su ruta. */
  listId: string | null;
  /** El color del espacio en el que esta, que es con lo que se pinta su fila. */
  colour: string | null;
  /** A donde navega un chip. */
  route: string;
}

const TYPES: readonly LinkType[] = [
  'workspace',
  'folder',
  'list',
  'list_item',
  'note',
  'collection',
  'bookmark',
];

/** El payload con lo pendiente encima, que es lo que la persona acaba de ver. */
function merged(row: CachedEntity): Record<string, unknown> {
  const payload = JSON.parse(row.payload) as Record<string, unknown>;
  const pending = row.pending ? (JSON.parse(row.pending) as Record<string, unknown>) : {};
  return { ...payload, ...pending };
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function emojiOf(value: unknown): string | null {
  const icon = iconRefSchema.safeParse(value);
  return icon.success && icon.data !== null && icon.data.type === 'emoji'
    ? icon.data.value
    : null;
}

function iconOf(value: unknown): IconRef | null {
  const icon = iconRefSchema.safeParse(value);
  return icon.success ? icon.data : null;
}

/**
 * El nombre de un registro, que no es el mismo campo en todos los tipos.
 *
 * Una coleccion y una carpeta son `name`; una nota, una lista, una tarea y un
 * libro son `title`; un bookmark es su titulo o, si no tiene, el host de su URL.
 * Leer `name` para todos convierte cada lista en un chip sin nombre, y leer
 * `title` para la coleccion hace lo mismo con ella.
 */
export function nameOfLinkRecord(
  type: LinkType,
  record: Record<string, unknown>,
): string {
  if (type === 'workspace' || type === 'folder' || type === 'collection') {
    return text(record['name']);
  }
  if (type === 'bookmark') {
    return text(record['title']) || hostDe(text(record['url'])) || text(record['url']);
  }
  return text(record['title']);
}

/** La ruta de un chip. Es la misma a la que lleva el buscador para ese tipo. */
export function routeOfLinkRecord(
  type: LinkType,
  id: string,
  record: Record<string, unknown>,
): string {
  switch (type) {
    case 'workspace':
      return `/(app)/workspace/${id}`;
    case 'folder': {
      const workspaceId = text(record['workspaceId']);
      // Una carpeta sin espacio es un dato roto y no un destino: se abre la
      // lista de espacios, que es donde se puede volver a elegir.
      return workspaceId.length > 0
        ? `/(app)/workspace/${workspaceId}/folder/${id}`
        : '/(app)/workspaces';
    }
    case 'list':
      return routeForList({
        id,
        kind: (record['kind'] as ListKind | undefined) ?? 'tasks',
      });
    case 'list_item': {
      const listId = text(record['listId']);
      // La ruta de una tarea es la de su lista, y la decide `routeForList`: un
      // tablero abre su tablero y una lista de tareas su lista. Sin la lista —un
      // dato roto— se abre la lista de listas, que es donde se puede elegir.
      return listId.length > 0
        ? routeForList({ id: listId, kind: 'tasks' })
        : '/(app)/lists';
    }
    case 'note':
      return `/(app)/note/${id}`;
    case 'collection':
      return `/(app)/collection/${id}`;
    case 'bookmark':
      return `/(app)/bookmark/${id}`;
  }
}

/** Un registro de la cache como destino de un vinculo, o `null` si no tiene nombre. */
export function linkRecordOf(
  type: LinkType,
  id: string,
  record: Record<string, unknown>,
): LinkRecord | null {
  const name = nameOfLinkRecord(type, record);
  // Un destino sin nombre es un chip mudo. Se deja fuera, y el vinculo que
  // apunta a el se pinta "no disponible", que es lo mismo que decir.
  if (name.length === 0) return null;

  return {
    type,
    id,
    name,
    emoji: emojiOf(record['icon']) ?? (type === 'collection' ? text(record['emoji']) || null : null),
    icon: iconOf(record['icon']),
    workspaceId: text(record['workspaceId']) || null,
    // En una carpeta la madre se llama `parentId`; el resto la lleva como
    // `folderId`. El arbol del selector necesita una sola forma de preguntarlo.
    folderId:
      type === 'folder'
        ? text(record['parentId']) || null
        : text(record['folderId']) || null,
    kind: (record['kind'] as ListKind | undefined) ?? null,
    listId: text(record['listId']) || null,
    // El color del espacio se resuelve al leer la cuenta entera; aqui solo un
    // espacio sabe el suyo.
    colour: type === 'workspace' ? text(record['color']) || null : null,
    route: routeOfLinkRecord(type, id, record),
  };
}

/** Todo lo vivo y con nombre al que un vinculo puede apuntar, leido de la cache. */
export async function readLinkRecords(): Promise<LinkRecord[]> {
  const store = await getLocalStoreReady();
  const out: LinkRecord[] = [];
  // El color es del espacio, y una fila se pinta con el del suyo: se resuelve una
  // vez por espacio en lugar de buscarlo para cada cosa del arbol.
  const colourOfSpace = new Map<string, string | null>();

  for (const type of TYPES) {
    const rows = await store.listCached(type);
    for (const row of rows) {
      if (row.deletedAt !== null) continue;
      const record = linkRecordOf(type, row.entityId, merged(row));
      if (record === null) continue;
      if (record.type === 'workspace') {
        colourOfSpace.set(record.id, record.colour);
      } else if (record.workspaceId !== null) {
        record.colour = colourOfSpace.get(record.workspaceId) ?? null;
      }
      out.push(record);
    }
  }

  // Una tarea se pinta con el color de su espacio, y lo hereda de su lista: la
  // tarea no lleva `workspaceId`, la lista si. Se resuelve despues de leer todo
  // para no depender del orden en que la cache devuelve los tipos.
  const colourOfList = new Map(
    out.filter((record) => record.type === 'list').map((record) => [record.id, record.colour]),
  );
  for (const record of out) {
    if (record.type === 'list_item' && record.listId !== null) {
      record.colour = colourOfList.get(record.listId) ?? null;
    }
  }

  return out;
}

/**
 * Los nombres y las rutas de las puntas que un panel necesita, y solo esas.
 *
 * ------------------------------------------------------------------
 * POR QUE ES OTRA LECTURA Y NO `readLinkRecords`
 * ------------------------------------------------------------------
 *
 * `readLinkRecords` recorre y parsea los siete tipos. El panel la llamaba en
 * cada aviso del store, y `notify()` dispara con cada escritura de la cache y
 * cada operacion encolada: un autoguardado de una nota son varias pasadas
 * completas por toda la app para pintar, como mucho, tres chips. Aqui se leen
 * los ids que las filas de `link` ya nombran, uno por punta y por su tipo, que
 * es una lectura acotada a lo que se va a dibujar.
 *
 * El selector conserva `readLinkRecords`: tiene que ofrecer todo lo que existe,
 * y solo corre mientras la hoja esta abierta.
 */
/**
 * Lo que la lectura acotada devuelve: los registros que se pueden pintar y los
 * documentos de las puntas que son notas.
 *
 * El documento va en su propio mapa y no en `LinkRecord` por dos razones. Una, un
 * registro es lo que se dibuja y un documento entero no se dibuja. Y dos, el
 * documento se guarda aunque el registro no exista —una nota sin titulo no es un
 * chip con nombre—: la regla de "mientras el texto lo mencione, el par es suyo"
 * no puede depender de que la nota tenga titulo, o un titulo vacio dejaria
 * desenlazar un par que el documento reclama.
 */
export interface LinkEndReads {
  records: Map<string, LinkRecord>;
  /** El documento de cada punta que es una nota, por la clave de la punta. */
  documents: Map<string, string>;
}

export async function readLinkRecordsFor(
  ends: readonly { type: LinkType; id: string }[],
): Promise<LinkEndReads> {
  const store = await getLocalStoreReady();
  const records = new Map<string, LinkRecord>();
  const documents = new Map<string, string>();
  // Las vistas y no solo las encontradas: dos vinculos a la misma punta que ya
  // no esta se leerian dos veces si solo se saltara lo que si se encontro.
  const vistas = new Set<string>();

  for (const end of ends) {
    // La clave sale de `endKey` y no de una copia de su forma: un cambio en como
    // se compara una punta tiene que llegar a la vez a los grupos y al mapa de
    // nombres, o un chip se pinta "no disponible" con el nombre ya leido.
    const key = endKey(end);
    if (vistas.has(key)) continue;
    vistas.add(key);

    const row = await cachedRow(store, end.type, end.id);
    if (row === null) continue;

    const payload = merged(row);

    // Lo pendiente gana al guardado: el documento que la persona acaba de
    // escribir es el que dice si el `@` esta o no.
    if (end.type === 'note') {
      const document = payload['document'];
      if (typeof document === 'string') documents.set(key, document);
    }

    const record = linkRecordOf(end.type, row.entityId, payload);
    if (record !== null) records.set(key, record);
  }

  return { records, documents };
}

/**
 * La fila de una punta, buscando el id sin mayusculas.
 *
 * `getCached` compara el texto tal cual, y dos ids que solo difieren en
 * mayusculas son el mismo elemento —lo dice el contrato, que normaliza el par, y
 * lo hace Postgres, que guarda el uuid en minusculas—. Primero el exacto, que es
 * el camino de todos los dias; solo si no esta se recorre el tipo, que es el caso
 * raro y no el de cada aviso.
 */
async function cachedRow(
  store: Awaited<ReturnType<typeof getLocalStoreReady>>,
  type: LinkType,
  id: string,
): Promise<CachedEntity | null> {
  const exacta = await store.getCached(type, id);
  if (exacta !== null) return exacta.deletedAt === null ? exacta : null;

  const buscado = id.toLowerCase();
  const filas = await store.listCached(type, { includeDeleted: true });
  const encontrada = filas.find((row) => row.entityId.toLowerCase() === buscado);

  return encontrada !== undefined && encontrada.deletedAt === null ? encontrada : null;
}
