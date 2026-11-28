import type { Bookmark } from "@orbit-hub/contracts";

/**
 * El nombre de un enlace, y la regla de cuando no hay.
 *
 * ------------------------------------------------------------------
 * POR QUE VIVE ACA Y NO EN `lib/menus/bookmark.ts`
 * ------------------------------------------------------------------
 *
 * Porque el nombre de un enlace no es una regla del menu: lo piden la fila de la
 * lista, la del inbox, la cabecera de la hoja y, desde que un enlace se reordena
 * a mano, la fila de `lib/content-order.ts`. Ese archivo es una funcion pura, y
 * el modulo del menu importa `@/lib/bookmarks/actions` y `react-native`: dejarlo
 * ahi obligaba a mockear el motor offline para probar una fila de orden.
 *
 * Asi que la regla vive en un modulo que solo importa el contrato, y el menu la
 * reexporta para que los llamadores sigan leyendola en el mismo sitio de siempre.
 * Es el mismo movimiento que saco `cambiosDeBookmark` a `lib/bookmarks/changes.ts`.
 *
 * El host primero porque dice mas que una fila muda y menos que la URL entera; la
 * URL cruda al final porque es lo unico que queda y sigue siendo mejor que un
 * vacio. Es la misma regla que las filas ya usaban para pintarse, y por eso ahora
 * la comparten con el menu en vez de repetirla.
 */
export function tituloDeBookmark(bookmark: Bookmark): string {
  if (bookmark.title.length > 0) return bookmark.title;

  return hostDe(bookmark.url) || bookmark.url;
}

/** El host de una URL, o vacio si no hay nada que ensenar. */
export function hostDe(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}
