import type { Bookmark } from "@orbit-hub/contracts";
import { prioritySchema } from "@orbit-hub/contracts";
import { useCallback, useEffect, useMemo, useState } from "react";

import type { BookmarkSortMode, BookmarkDoneFilter } from "@/lib/bookmarks/preferences";
import { PRIORITY_RANK } from "@/lib/lists/item-presentation";
import { getLocalStoreReady, subscribeToLocalStore } from "@/lib/offline";
import type { CachedEntity } from "@/lib/offline";

/**
 * Leer bookmarks de la cache.
 *
 * La pantalla lee de aqui y nunca de la API, que es lo que hace que la app
 * funcione sin conexion. El molde es `use-notes.ts`: la fila trae el
 * envoltorio (id, version, updatedAt, deletedAt) como canonico, el payload
 * como servidor y `pending` como lo ultimo escrito, que gana.
 */

export function withBookmarkDefaults(value: unknown): Bookmark {
  const record = (value ?? {}) as Record<string, unknown>;
  const role = record.role;
  const state = record.extractionState;
  /*
    La prioridad se valida con el enum del contrato y no con una lista de valores
    copiada aqui: una cuarta copia de la escala es una que se puede desincronizar
    de las otras sin que nada lo cante. `safeParse` de un ausente o de basura
    falla, y el fallo se lee como "sin prioridad", que es lo que significa.
  */
  const priority = prioritySchema.safeParse(record.priority);

  return {
    id: typeof record.id === "string" ? record.id : "",
    version: typeof record.version === "number" ? record.version : 0,
    createdAt: typeof record.createdAt === "string" ? record.createdAt : "",
    updatedAt: typeof record.updatedAt === "string" ? record.updatedAt : "",
    // `null` es "sin asignar" y es un valor, no un dato roto: convertirlo en `""` hacia que un
    // enlace suelto pareciera estar en un espacio que no existe.
    workspaceId: typeof record.workspaceId === "string" ? record.workspaceId : null,
    folderId: typeof record.folderId === "string" ? record.folderId : null,
    collectionId: typeof record.collectionId === "string" ? record.collectionId : null,
    url: typeof record.url === "string" ? record.url : "",
    title: typeof record.title === "string" ? record.title : "",
    siteName: typeof record.siteName === "string" ? record.siteName : null,
    description: typeof record.description === "string" ? record.description : null,
    imageUrl: typeof record.imageUrl === "string" ? record.imageUrl : null,
    // El listado REST recorta `document` y `plainText` (son hasta 512 KB y el
    // listado no los usa), y un bookmark recien creado aun no tiene ni
    // extraccion. Asi que una fila sin texto no es un dato roto: se lee
    // vacia y el lector pide el texto completo aparte.
    document: typeof record.document === "string" ? record.document : "",
    plainText: typeof record.plainText === "string" ? record.plainText : "",
    extractionState:
      state === "pending" ||
      state === "ready" ||
      state === "metadata_only" ||
      state === "failed"
        ? state
        : "pending",
    extractionError:
      typeof record.extractionError === "string" ? record.extractionError : null,
    // Un array y no lo que haya: un payload con un texto donde el contrato
    // dice lista es un bookmark que no se puede filtrar por etiqueta.
    tags: Array.isArray(record.tags) ? (record.tags as string[]) : [],
    position: typeof record.position === "number" ? Math.max(0, record.position) : 0,
    // Un bookmark guardado antes de que existiera la columna no trae estos dos, y
    // ese ausente significa lo mismo que el default de la base: sin leer y sin
    // prioridad. Se leen asi en vez de `undefined` para que la fila no tenga que
    // preguntar si el campo existe.
    completed: record.completed === true,
    priority: priority.success ? priority.data : "none",
    role: role === "owner" || role === "editor" || role === "viewer" ? role : "editor",
    shared: record.shared === true,
    deletedAt: typeof record.deletedAt === "string" ? record.deletedAt : null,
  };
}

export function readBookmarkFromRow(row: CachedEntity): Bookmark {
  const server = JSON.parse(row.payload) as Record<string, unknown>;
  const pending = row.pending
    ? (JSON.parse(row.pending) as Record<string, unknown>)
    : null;

  // Lo pendiente gana, para que un bookmark muestre lo que se acaba de
  // escribir y no lo ultimo que llego a la red.
  return withBookmarkDefaults({
    ...server,
    id: row.entityId,
    version: row.version,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
    ...pending,
  });
}

export interface BookmarkFilters {
  workspaceId?: string;
  folderId?: string | null;
  /**
   * `"unclassified"` pide los que no estan en ninguna coleccion, que es
   * distinto de `undefined` ("sin opinion sobre la coleccion"). Igual que
   * `folderId` en notas: `null` es la raiz y `undefined` es no filtrar.
   */
  collectionId?: string | null | "unclassified";
  /**
   * `false` pide solo los pendientes y `true` solo los hechos. `undefined` es
   * no tener opinion sobre el estado, que es distinto de "solo pendientes".
   */
  completed?: boolean;
}

/**
 * El filtro de la vista, en el parametro que entiende `applyBookmarkFilters`.
 *
 * `pending` pide los no hechos, `done` los hechos y `all` no tiene opinion —
 * `undefined`, que no es lo mismo que `false`: confundirlos hacia que "todo" se
 * viera como "pendientes", que es el fallo que esta traduccion evita.
 *
 * Vive aqui, junto a `applyBookmarkFilters`, y no en el hook: es la unica
 * frontera entre una preferencia de la vista y una consulta, y una copia dentro
 * de cada pantalla seria otra respuesta a la misma pregunta.
 */
export function toCompletedFilter(
  doneFilter: BookmarkDoneFilter,
): boolean | undefined {
  if (doneFilter === "pending") return false;
  if (doneFilter === "done") return true;
  return undefined;
}

/**
 * Que bookmarks pide una pantalla.
 *
 * Exportada y pura porque "sin opinion sobre la coleccion" y "sin coleccion"
 * son dos preguntas distintas y solo una de ellas es `undefined`. Confundirlas
 * esconde todos los sin-clasificar de un espacio, y nada lo canta, porque una
 * pantalla sin bookmarks se ve igual que una pantalla sin nada que mostrar.
 */
export function applyBookmarkFilters(
  bookmarks: Bookmark[],
  filters: BookmarkFilters,
): Bookmark[] {
  return bookmarks.filter((bookmark) => {
    if (filters.workspaceId !== undefined && bookmark.workspaceId !== filters.workspaceId) {
      return false;
    }
    if (filters.folderId !== undefined && bookmark.folderId !== filters.folderId) {
      return false;
    }
    if (filters.collectionId !== undefined) {
      if (filters.collectionId === "unclassified") {
        // `unclassified` filtra por IS NULL en cliente: ni coleccion ni pista
        // de ella. `==` y no `===` a proposito, por si un payload viejo trae
        // el campo ausente en vez de nulo.
        // eslint-disable-next-line eqeqeq
        if (bookmark.collectionId != null) return false;
      } else if (bookmark.collectionId !== filters.collectionId) {
        return false;
      }
    }
    if (filters.completed !== undefined && bookmark.completed !== filters.completed) {
      return false;
    }
    return true;
  });
}

/*
  `position` cero significa "sin colocar", y no es el primer sitio.

  Es el valor que escribe `newBookmark` y el default de la columna, asi que casi
  todo enlace recien guardado llega con cero. Ordenarlo por el numero crudo lo
  pondria encima de todo lo que la persona ya habia ordenado, y la primera vez
  que abriera la hoja de reordenar arrastraria ese orden equivocado a la columna.
  Se usa el mismo centinela que `content-order.ts`, para que las dos pantallas
  que ordenan `position` digan lo mismo.
*/
const PLACED_AFTER = Number.MAX_SAFE_INTEGER;

function manualRank(bookmark: Bookmark): number {
  return bookmark.position > 0 ? bookmark.position : PLACED_AFTER;
}

/**
 * Bookmarks de una lista, en el orden que pida la pantalla.
 *
 * `recent` es el orden de siempre y no se toca: lo ultimo guardado arriba, que
 * es "leer despues". `manual` respeta `position` y `priority` sube la escala.
 * Los dos desempatan por lo ultimo guardado para que una lista no baile entre
 * renders cuando dos filas comparten criterio.
 */
export function sortBookmarks(
  bookmarks: Bookmark[],
  mode: BookmarkSortMode = "recent",
): Bookmark[] {
  const copy = [...bookmarks];
  switch (mode) {
    case "manual":
      return copy.sort(
        (a, b) => manualRank(a) - manualRank(b) || b.updatedAt.localeCompare(a.updatedAt),
      );
    case "priority":
      return copy.sort(
        (a, b) =>
          PRIORITY_RANK[b.priority] - PRIORITY_RANK[a.priority] ||
          b.updatedAt.localeCompare(a.updatedAt),
      );
    default:
      return copy.sort(
        (a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.title.localeCompare(b.title),
      );
  }
}

/**
 * Que vacio toca, cuando no se ve ningun enlace.
 *
 * Existe porque "no hay nada", "esta todo hecho" y "el filtro de hechos no
 * encuentra nada" son tres estados distintos y solo uno de ellos es el final de
 * la lista: reusar el mismo vacio convierte "terminaste" en "no tenes nada", que
 * es exactamente lo contrario. La pantalla le pasa lo que ve, cuantos hechos hay
 * y que filtro esta activo; el criterio vive aca, en una funcion pura, para que
 * se pueda comprobar sin montar nada.
 *
 * `doneFilter` importa porque el mismo `visibleCount === 0` significa cosas
 * distintas segun lo que se este pidiendo: en `pending` es "terminaste", en
 * `done` es "todavia no marcaste ninguno" y en `all` es "no hay nada".
 */
export function bookmarksEmptyKind(
  visibleCount: number,
  hiddenDoneCount: number,
  doneFilter: BookmarkDoneFilter,
): "none" | "empty" | "all-done" | "none-done" {
  if (visibleCount > 0) return "none";
  if (doneFilter === "done") return "none-done";
  if (doneFilter === "pending" && hiddenDoneCount > 0) return "all-done";
  return "empty";
}

export function useBookmarks(filters: BookmarkFilters = {}) {
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  // Los filtros como clave y no como dependencia: este objeto se reconstruye en
  // cada render, y depender de el releeria la cache cada vez que una pantalla
  // que lo posee escribe en un campo de busqueda.
  const filterKey = JSON.stringify(filters);

  const load = useCallback(async () => {
    const store = await getLocalStoreReady();
    const rows = await store.listCached("bookmark");
    const read = rows.map(readBookmarkFromRow).filter((bookmark) => bookmark.deletedAt === null);
    setBookmarks(sortBookmarks(applyBookmarkFilters(read, JSON.parse(filterKey) as BookmarkFilters)));
    setIsLoading(false);
  }, [filterKey]);

  useEffect(() => {
    void load();
    return subscribeToLocalStore(() => {
      void load();
    });
  }, [load]);

  return useMemo(
    () => ({
      bookmarks,
      isLoading,
      reload: load,
    }),
    [bookmarks, isLoading, load],
  );
}

/** Un bookmark, o null. Misma regla: de la cache, nunca de la red. */
export function useBookmark(bookmarkId: string | null) {
  const [bookmark, setBookmark] = useState<Bookmark | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const load = useCallback(async () => {
    if (!bookmarkId) {
      setBookmark(null);
      setIsLoading(false);
      return;
    }
    const store = await getLocalStoreReady();
    const row = await store.getCached("bookmark", bookmarkId);
    // Una fila con tombstone se lee como que no hay bookmark: es lo que quiso
    // quien lo borro y lo que necesita un aparato que se perdio el borrado.
    setBookmark(!row || row.deletedAt ? null : readBookmarkFromRow(row));
    setIsLoading(false);
  }, [bookmarkId]);

  useEffect(() => {
    setIsLoading(true);
    void load();
    return subscribeToLocalStore(() => {
      void load();
    });
  }, [load]);

  return { bookmark, isLoading, reload: load };
}

/**
 * Los sin-clasificar de un espacio: vivos, sin coleccion y **sin leer**.
 *
 * Un enlace ya leido no necesita triage: el inbox es una bandeja de lo que falta
 * decidir, y dejar ahi lo hecho convierte la bandeja en un archivo que se mira
 * cada vez. La vista puede ensenarlos igual —el filtro "Todo" de la pantalla—,
 * pero el numero del badge cuenta lo que queda por clasificar. **El subtitulo de
 * la seccion no**: cuenta las filas que la vista pinta, sea cual sea el filtro, y
 * por eso son dos numeros distintos a proposito.
 *
 * Funcion pura y no un metodo del hook, porque un hook no se prueba sin
 * React y esta regla si se puede comprobar sin el. El hook la usa para el
 * badge del drawer y el test la prueba directamente.
 */
export function selectUnclassifiedBookmarks(
  bookmarks: Bookmark[],
  workspaceId?: string,
): Bookmark[] {
  return bookmarks.filter((bookmark) => {
    if (workspaceId !== undefined && bookmark.workspaceId !== workspaceId) {
      return false;
    }
    // eslint-disable-next-line eqeqeq
    if (bookmark.collectionId != null) return false;
    if (bookmark.deletedAt !== null) return false;
    // Lo hecho no es una tarea pendiente de clasificar.
    if (bookmark.completed) return false;
    return true;
  });
}

/**
 * Cuantos sin-clasificar **pendientes** tiene un espacio, para el badge del drawer.
 *
 * Una lectura cacheada, sin red, con live-update. Sin endpoint de conteo en
 * servidor a proposito: un round-trip por render del drawer se queda rancio
 * offline, que es justo cuando el badge mas importa.
 *
 * Cuenta lo mismo que `selectUnclassifiedBookmarks`, que es de donde sale: un
 * enlace ya marcado como leido sigue existiendo, pero no es trabajo pendiente y
 * no debe sostener un badge que pide atencion.
 *
 * **No es el numero del subtitulo del inbox.** Ese cuenta las filas visibles con
 * el filtro actual (`visible.length`), porque en "Todo" o en "Hechos" tiene que
 * coincidir con lo que se pinta; este contesta cuanto triage queda.
 */
export function useUnclassifiedCount(workspaceId?: string): number {
  const [count, setCount] = useState(0);

  const load = useCallback(async () => {
    const store = await getLocalStoreReady();
    const rows = await store.listCached("bookmark");
    setCount(selectUnclassifiedBookmarks(rows.map(readBookmarkFromRow), workspaceId).length);
  }, [workspaceId]);

  useEffect(() => {
    void load();
    return subscribeToLocalStore(() => {
      void load();
    });
  }, [load]);

  return count;
}
