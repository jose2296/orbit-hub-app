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
  // Cuantos hechos se estan escondiendo, para el aviso de "N hechos ocultos".
  const hiddenDone = useMemo(() => bookmarks.filter((b) => b.completed).length, [bookmarks]);

  const setShowDone = (value: boolean) => {
    saveShowDonePreference(value);
    setShowDoneState(value);
  };
  const setSort = (value: BookmarkSortMode) => {
    saveSortPreference(value);
    setSortState(value);
  };

  return { visible, hiddenDone, showDone, setShowDone, sort, setSort };
}
