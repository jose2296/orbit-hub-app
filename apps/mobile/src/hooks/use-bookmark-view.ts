import type { Bookmark } from "@orbit-hub/contracts";
import { useMemo, useState } from "react";

import type { BookmarkDoneFilter, BookmarkSortMode } from "@/lib/bookmarks/preferences";
import {
  readDoneFilter,
  readSortPreference,
  saveDoneFilter,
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
 * `setDoneFilter` y `setSort` escriben la preferencia y ademas mueven el estado,
 * para que el gesto se vea al instante y siga ahi al volver a la pantalla. Si
 * solo escribieran el almacen, un cambio de pantalla perderia el gesto hasta el
 * siguiente montaje; si solo movieran el estado, la eleccion no sobreviviria a
 * cerrar la app.
 */
export function useBookmarkView(bookmarks: Bookmark[]) {
  const [doneFilter, setDoneFilterState] = useState<BookmarkDoneFilter>(readDoneFilter);
  const [sort, setSortState] = useState<BookmarkSortMode>(readSortPreference);

  /*
    Los tres modos en el unico parametro que `applyBookmarkFilters` entiende:
    `false` pide pendientes, `true` pide hechos y `undefined` no tiene opinion.
    La traduccion vive aqui y no en cada pantalla porque es la misma para las dos,
    y `undefined` no puede confundirse con `false`: confundirlos es justo lo que
    hacia que "todo" se viera como "pendientes".
  */
  const visible = useMemo(
    () =>
      sortBookmarks(
        applyBookmarkFilters(bookmarks, {
          completed: doneFilter === "pending" ? false : doneFilter === "done" ? true : undefined,
        }),
        sort,
      ),
    [bookmarks, doneFilter, sort],
  );
  // Cuantos hechos hay: el numero del boton de la cabecera y el de la hoja de
  // filtros. Sale de la lista entera y no de `visible`, que ya los dejo afuera.
  const hiddenDone = useMemo(() => bookmarks.filter((b) => b.completed).length, [bookmarks]);

  /*
    Todo, hechos incluidos, en `position` ascendente: es lo que la hoja de orden
    ensena. Vive aca y no en la pantalla para que el orden siga siendo una regla
    del hook —la que decide la vista y la que decide la hoja de orden— y no una
    copia mas en cada consumidor: un `.sort` en una pantalla es el segundo
    criterio que esta abstraccion existe para evitar.
  */
  const manual = useMemo(() => sortBookmarks(bookmarks, "manual"), [bookmarks]);

  const setDoneFilter = (value: BookmarkDoneFilter) => {
    saveDoneFilter(value);
    setDoneFilterState(value);
  };
  const setSort = (value: BookmarkSortMode) => {
    saveSortPreference(value);
    setSortState(value);
  };

  return { visible, hiddenDone, manual, doneFilter, setDoneFilter, sort, setSort };
}
