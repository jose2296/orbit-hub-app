import type { Bookmark } from "@orbit-hub/contracts";
import { useMemo, useState } from "react";

import type { BookmarkSortMode } from "@/lib/bookmarks/preferences";
import {
  readShowDonePreference,
  readSortPreference,
  saveShowDonePreference,
  saveSortPreference,
} from "@/lib/bookmarks/preferences";

import { applyBookmarkFilters, sortBookmarks } from "./use-bookmarks";

/**
 * La vista de una lista de bookmarks: que se ve y en que orden.
 *
 * Existe para que la coleccion y el inbox no tengan dos copias del mismo
 * cableado. La composicion la hacen las funciones puras de `use-bookmarks`;
 * aqui solo se les pone estado y se persiste la preferencia.
 *
 * `setShowDone` y `setSort` escriben la preferencia y ademas mueven el estado,
 * para que el gesto se vea al instante y siga ahi al volver a la pantalla. Si
 * solo escribieran el almacen, un cambio de pantalla perderia el gesto hasta el
 * siguiente montaje; si solo movieran el estado, la eleccion no sobreviviria a
 * cerrar la app.
 */
export function useBookmarkView(bookmarks: Bookmark[]) {
  const [showDone, setShowDoneState] = useState(readShowDonePreference);
  const [sort, setSortState] = useState<BookmarkSortMode>(readSortPreference);

  const visible = useMemo(
    () =>
      sortBookmarks(
        applyBookmarkFilters(bookmarks, { completed: showDone ? undefined : false }),
        sort,
      ),
    [bookmarks, showDone, sort],
  );
  // Cuantos hechos se estan escondiendo: el numero del boton de la cabecera y el
  // de la hoja de filtros. Sale de la lista entera y no de `visible`, que ya los
  // dejo afuera.
  const hiddenDone = useMemo(() => bookmarks.filter((b) => b.completed).length, [bookmarks]);

  /*
    Todo, hechos incluidos, en `position` ascendente: es lo que la hoja de orden
    ensena. Vive aca y no en la pantalla para que el orden siga siendo una regla
    del hook —la que decide la vista y la que decide la hoja de orden— y no una
    copia mas en cada consumidor: un `.sort` en una pantalla es el segundo
    criterio que esta abstraccion existe para evitar.
  */
  const manual = useMemo(() => sortBookmarks(bookmarks, "manual"), [bookmarks]);

  const setShowDone = (value: boolean) => {
    saveShowDonePreference(value);
    setShowDoneState(value);
  };
  const setSort = (value: BookmarkSortMode) => {
    saveSortPreference(value);
    setSortState(value);
  };

  return { visible, hiddenDone, manual, showDone, setShowDone, sort, setSort };
}
