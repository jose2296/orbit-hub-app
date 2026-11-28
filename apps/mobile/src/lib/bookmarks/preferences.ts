import { keyValueStore } from "@/lib/storage/key-value";

/**
 * Preferencias de la vista de bookmarks.
 *
 * Son del aparato y no del espacio: si alguien filtra los hechos en el telefono,
 * esa decision no tiene por que viajar a otra cuenta ni a otro aparato. Van al
 * almacen key-value, que es sincronico y sobrevive a cerrar la app.
 *
 * `BookmarkSortMode` y `BookmarkDoneFilter` viven aqui y no en el hook porque son
 * preferencias, y el modulo de preferencias es el que las guarda. El hook las
 * importa de aqui; nunca al reves.
 */

export type BookmarkSortMode = "recent" | "manual" | "priority";

/**
 * Que hace la vista con los enlaces hechos.
 *
 * `pending` los esconde —la lista de "leer despues" abre en lo que falta—,
 * `done` muestra solo esos y `all` muestra los dos. El booleano viejo no podia
 * contestar la pregunta del medio: "solo hechos" era un estado inalcanzable.
 */
export type BookmarkDoneFilter = "pending" | "done" | "all";

const DONE_FILTER_KEY = "bookmarks.doneFilter";
/**
 * La clave vieja, de solo lectura: se migra al leer y no se vuelve a escribir.
 *
 * Se queda escrita aqui para que un aparato que ya tenia la preferencia no la
 * pierda al actualizar. Escribirla otra vez no haria falta y dejaria dos fuentes
 * de la misma decision, que es peor que una migracion de una sola direccion.
 */
const SHOW_DONE_KEY = "bookmarks.showDone";
const SORT_KEY = "bookmarks.sort";

function esDoneFilter(value: string | null): value is BookmarkDoneFilter {
  return value === "pending" || value === "done" || value === "all";
}

/**
 * Que se ve. Sin nada guardado arranca en `pending`: una lista de "leer despues"
 * que abre mostrando lo ya leido no es una lista de pendientes.
 *
 * La clave vieja era `showDone`, un booleano: `true` —"mostrar hechos"— era ver
 * lo hecho **y lo pendiente**, o sea `all`, y `false` era `pending`. Leerla como
 * `done` escondería los pendientes que esa persona ya estaba viendo.
 */
export function readDoneFilter(): BookmarkDoneFilter {
  const stored = keyValueStore.get(DONE_FILTER_KEY);
  if (esDoneFilter(stored)) return stored;
  return keyValueStore.get(SHOW_DONE_KEY) === "true" ? "all" : "pending";
}

export function saveDoneFilter(value: BookmarkDoneFilter): void {
  keyValueStore.set(DONE_FILTER_KEY, value);
}

/**
 * El orden elegido. Un valor guardado que no esta en la escala se lee como
 * `recent` en vez de romper la lista: una preferencia vieja es una preferencia
 * que se puede ignorar.
 */
export function readSortPreference(): BookmarkSortMode {
  const stored = keyValueStore.get(SORT_KEY);
  return stored === "manual" || stored === "priority" ? stored : "recent";
}

export function saveSortPreference(mode: BookmarkSortMode): void {
  keyValueStore.set(SORT_KEY, mode);
}
