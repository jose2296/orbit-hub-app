import { keyValueStore } from "@/lib/storage/key-value";

/**
 * Preferencias de la vista de bookmarks.
 *
 * Son del aparato y no del espacio: si alguien oculta los hechos en el telefono,
 * esa decision no tiene por que viajar a otra cuenta ni a otro aparato. Van al
 * almacen key-value, que es sincronico y sobrevive a cerrar la app.
 *
 * `BookmarkSortMode` vive aqui y no en el hook porque es una preferencia, y el
 * modulo de preferencias es el que la guarda. El hook la importa de aqui; nunca
 * al reves.
 */

export type BookmarkSortMode = "recent" | "manual" | "priority";

const SHOW_DONE_KEY = "bookmarks.showDone";
const SORT_KEY = "bookmarks.sort";

/**
 * Si la vista muestra los bookmarks hechos. Sin nada guardado arranca en
 * `false`: una lista de "leer despues" que abre mostrando lo ya leido no es
 * una lista de pendientes.
 */
export function readShowDonePreference(): boolean {
  return keyValueStore.get(SHOW_DONE_KEY) === "true";
}

export function saveShowDonePreference(value: boolean): void {
  keyValueStore.set(SHOW_DONE_KEY, value ? "true" : "false");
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
