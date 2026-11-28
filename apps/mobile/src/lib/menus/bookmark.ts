import { Linking } from "react-native";

import type { Bookmark } from "@orbit-hub/contracts";

import { safeLinkTarget } from "@/lib/bookmarks/safe-link";
import { deleteBookmarkAction, updateBookmarkAction } from "@/lib/bookmarks/actions";
import { tituloDeBookmark } from "@/lib/bookmarks/title";
import type { MenuContext } from "@/lib/menus/registry";

import type { MenuHandlers } from "@/components/menus/entity-menu-sheet";

/**
 * El nombre de un enlace lo escribe `lib/bookmarks/title.ts`, y se **reexporta**
 * desde aca para que quien lo busca donde siempre lo encuentre.
 *
 * La casa se mudo porque este modulo importa `actions` y `react-native`, y el
 * nombre lo necesita `lib/content-order.ts`, que es puro y tiene que importarse en
 * un test sin mockear el motor offline.
 */
export { hostDe, tituloDeBookmark } from "@/lib/bookmarks/title";

/**
 * Lo que un enlace necesita para entrar al menu del registro, y **en un solo
 * archivo** porque lo necesitan dos pantallas.
 *
 * ------------------------------------------------------------------
 * POR QUE ESTA AFUERA Y NO EN `components/menus/`
 * ------------------------------------------------------------------
 *
 * Porque el archivo de la coleccion vive junto a la hoja (`coleccion.ts`) y este
 * no: el enlace no tiene hoja propia desde que `DeletePage` absorbio a
 * `BookmarkDeleteSheet`, asi que lo unico que queda de el son estas dos
 * funciones y no hay una hoja a la que estar al lado. Lo que decide donde vive
 * un archivo es a que pertenece, y estas dos pertenecen a `lib/menus`, que es
 * donde vive el registro al que sirven.
 *
 * ------------------------------------------------------------------
 * Y EL NOMBRE, QUE AHORA VIVE EN `lib/bookmarks/title.ts`
 * ------------------------------------------------------------------
 *
 * Porque el nombre no es una regla del menu: lo piden la fila de la lista, la del
 * inbox, la cabecera de la hoja y la fila de orden de un enlace. Este modulo
 * importa `react-native` y `actions` —o sea, el motor offline—, y `content-order.ts`
 * tiene que poder importar la regla sin arrastrarlo. Se reexporta desde aca para
 * que los llamadores sigan tomandola del mismo sitio, y sigue habiendo una sola
 * copia, que es lo que el guard del nombre afirma.
 */
export function menuCtxDeBookmark(bookmark: Bookmark | null): MenuContext | null {
  if (!bookmark) return null;

  return {
    kind: "bookmark",
    entity: {
      id: bookmark.id,
      // El titulo del contrato, o el host cuando el servidor todavia no extrajo
      // nada, o la URL cruda cuando tampoco hay host. La hoja muestra este
      // texto en la cabecera y en el campo de renombrar, y un `""` ahi deja el
      // menu sin nombre y apaga el boton de guardar sin explicar por que.
      title: tituloDeBookmark(bookmark),
      // Sin retocar: `role` y `shared` son los que decide que borrar salga
      // grisado con su motivo (la Review Focus #1), y traducirlos aca seria
      // una oportunidad mas de colar un `role: string`.
      role: bookmark.role,
      shared: bookmark.shared,
      // La urgencia viaja en el `ctx` porque la pagina `priority` la necesita
      // para marcar la que esta elegida, y `MenuEntity.priority` es opcional: la
      // llena el call site que conoce el contrato, que es este.
      priority: bookmark.priority,
    },
    // Sin `export`: no hay endpoint de exportar un enlace, y por eso la fila no
    // se ofrece en vez de ofrecerse y fallar al tocarla. `access` lo declara el
    // registro para este kind pero la hoja todavia no monta esa pagina, asi que
    // `puedeOfrecerse` la filtra; cuando llegue, no hay nada que cambiar aca.
    caps: { openOriginal: safeLinkTarget(bookmark.url) !== null },
  };
}

/**
 * Guardar y borrar, con las acciones que ya existen.
 *
 * Local-first como el resto: el tombstone se escribe en la cache y la operacion
 * se encola, asi que un fallo de red no es un fallo de borrar. Y borrar
 * **no** se unifica con el de las colecciones —cada superficie hace algo
 * distinto antes de escribir— ni con el de las notas, por el mismo motivo que
 * el comentario de `handlersDeColeccion` da.
 */
export function handlersDeBookmark(
  bookmark: Bookmark | null,
  clasificar?: () => void,
): MenuHandlers {
  if (!bookmark) return {};

  const destino = safeLinkTarget(bookmark.url);

  return {
    ...(destino
      ? { abrirOriginal: () => Linking.openURL(destino).then(() => undefined) }
      : {}),
    rename: (title) =>
      updateBookmarkAction({ id: bookmark.id, baseVersion: bookmark.version, title }),
    // La urgencia, por la misma accion que el renombrar: local-first y con la
    // version que habia cuando se abrio el menu, que `localUpdate` vuelve a leer.
    prioridad: (priority) =>
      updateBookmarkAction({ id: bookmark.id, baseVersion: bookmark.version, priority }),
    borrar: () => deleteBookmarkAction(bookmark.id),
    // Solo si la pantalla lo pasa: la fila de la lista no clasifica porque un
    // enlace de la lista ya esta clasificado, y una accion opcional que no llega
    // es una fila que no se ofrece, no un boton que falla.
    ...(clasificar ? { clasificar } : {}),
  };
}
