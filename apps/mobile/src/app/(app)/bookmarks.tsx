import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { View } from "react-native";

import type { Bookmark } from "@orbit-hub/contracts";

import { LinkRow } from "@/components/bookmarks/link-row";
import {
  BookmarkFilterButton,
  BookmarkHiddenStrip,
  BookmarkViewSheet,
} from "@/components/bookmarks/bookmark-view-sheet";
import { EntityMenuSheet } from "@/components/menus/entity-menu-sheet";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { useHeaderAction } from "@/components/ui/header-action";
import { Screen } from "@/components/ui/screen";
import { useBookmarkView } from "@/hooks/use-bookmark-view";
import { bookmarksEmptyKind, useBookmarks } from "@/hooks/use-bookmarks";
import { useScreenTitle } from "@/hooks/use-screen-title";
import { toggleBookmarkDone } from "@/lib/bookmarks/actions";
import { hayHechosOcultos } from "@/lib/bookmarks/preferences";
import { puedeEscribir } from "@/lib/bookmarks/writability";
import { useTranslation } from "@/lib/i18n";
import { entidadViva, handlersDeBookmark, menuCtxDeBookmark } from "@/lib/menus/bookmark";
import { useTheme } from "@/theme";

/**
 * Los enlaces guardados: "leer despues".
 *
 * El molde es `notes.tsx`: la pantalla lee de la cache y de nada mas, asi que
 * sirve igual en un tunel que en una mesa. Lo que la distingue de la de notas
 * es el punto de cada fila: el estado de extraccion de la fase 2, que es lo
 * unico que dice si un enlace ya se puede leer o todavia se esta trayendo.
 *
 * Sin accion de crear a proposito: un enlace no se crea aqui dentro (llega por
 * compartir desde otra app), asi que un `+` seria un boton sin destino. La
 * cabecera lleva el embudo de la vista —que se ve y en que orden—, que es lo
 * unico que esta lista puede preguntar de si misma.
 * Y sin pull-to-refresh, igual que el molde: no inventar patrones.
 */
export default function BookmarksListScreen() {
  const { workspaceId, folderId, collectionId } = useLocalSearchParams<{
    workspaceId?: string;
    folderId?: string;
    collectionId?: string;
  }>();
  const router = useRouter();
  const theme = useTheme();
  const t = useTranslation();

  /*
    El enlace cuyo menu esta abierto, y no el menu en si: la hoja congela lo
    que recibe con `useLastValue` para seguir pintando mientras baja, y lo que
    espera del llamador al cerrarse es `null`. Es el mismo reloj que usan las
    colecciones, y el que hace que un toque que llega tarde no caiga en un
    handler que ya no esta.

    Guardo el `Bookmark` entero y no su id porque el menu necesita el titulo, el
    rol y la version para montar el ctx y los handlers, y volver a buscarlo en
    `bookmarks` seria una segunda fuente de verdad para el mismo enlace.
  */
  const [menuAbierto, setMenuAbierto] = useState<Bookmark | null>(null);

  /*
    ------------------------------------------------------------------
    EL TITULO ES SIEMPRE "BOOKMARKS", Y POR QUE
    ------------------------------------------------------------------

    Antes decia `coleccion?.name ?? t("bookmarks.title")`, resolviendo la
    coleccion del `collectionId` de la ruta para poner su nombre en la cabecera.
    **Esa rama se fue**, y por dos razones que la dejaron muerta y ademas mala:

    - **Muerta**: desde que `content-list.tsx:186` empuja a
      `/(app)/collection/[collectionId]`, el unico `push` a esta pantalla es el del
      drawer (`drawer.tsx:99`), y va sin parametros. Escribiendo la URL a mano se
      llegaba, y lo que se veia era la lista de una coleccion **sin menu de
      coleccion** —justo lo que la T5 vino a arreglar, reachable por el unico
      camino que la T5 cerro—.
    - **Mala ademas de muerta**: era la **segunda copia de "como se llama una
      coleccion"**, y ninguna de las dos la cubria un guard. La primera es
      `menuCtxDeColeccion` (`components/menus/coleccion.ts`), que la normaliza a
      `MenuEntity.title`. Leyendo `collection.name` aca, el nombre de una
      coleccion tenia dos reglas y ningun guard las comparaba, que es la forma
      exacta de que difieran: el dia que una aprenda a algo —un prefijo, un
      recorte— la otra se queda.

    La coleccion tiene pantalla propia, y ahi el titulo sale de `coleccion.name`
    que es lo que dice el contrato. Si mañana la lista de enlaces necesita el
    nombre de una coleccion, lo que tiene que existir es un helper junto a la
    normalizacion, no una segunda lectura del campo.
  */
  useScreenTitle(t("bookmarks.title"));

  const { bookmarks: todos, isLoading } = useBookmarks({
    workspaceId,
    // Igual que en notas: `undefined` es "sin opinion sobre la carpeta" y
    // `null` es "en ninguna". Juntarlos esconderia los sueltos, que al
    // principio son casi todos.
    ...(folderId === undefined ? {} : { folderId: folderId || null }),
    /*
      El filtro por coleccion **se queda**, y no por lo mismo: `unclassified` lo
      sigue usando el drawer para el inbox, y `undefined` es "no filtrar", que es
      lo que hace el boton "Bookmarks" del menu lateral —esta lista es la vista de
      todos los enlaces guardados, que no es lo mismo que la de una coleccion—.

      Lo que **no** puede volver es la rama del titulo: que el filtro exista no
      significa que esta pantalla sepa que coleccion esta mirando.
    */
    ...(collectionId === undefined
      ? {}
      : {
          collectionId:
            collectionId === "unclassified" ? "unclassified" : collectionId || null,
        }),
  });

  /*
    Que se ve y en que orden, por el **mismo** cableado que la coleccion: es la
    misma vista de enlaces, sobre las mismas filas, y la preferencia es la del
    aparato. Repetir aca el filtro de hechos o los tres criterios serian dos
    copias que pueden diferir sin que nada falle.

    Y esconder los hechos en el inbox no es un capricho de simetria: marcar un
    enlace leido le toca `updatedAt`, asi que con el orden de siempre la fila
    saltaria a la cabeza bajo el dedo que acaba de pulsarla. Sacarla de la lista
    es el recibo honesto de lo que se hizo.
  */
  const {
    visible: bookmarks,
    hiddenDone: ocultos,
    doneFilter,
    setDoneFilter,
    sort,
    setSort,
  } = useBookmarkView(todos);

  /** La hoja de filtros y orden, cerrada hasta que el embudo la abre. */
  const [filtrosAbiertos, setFiltrosAbiertos] = useState(false);

  // El enlace que el menu pinta, **del estado vivo**: el que se guardo al abrir es
  // una foto, y la pagina de prioridad escribe sin cerrar el menu. El por que esta
  // en `entidadViva`, que es el unico sitio donde se explica.
  const enlaceEnElMenu = entidadViva(todos, menuAbierto);

  /*
    La cabecera lleva el embudo y su contador, como la coleccion.

    **Solo con icono**, porque el lado derecho de la cabecera mide 96 puntos fijos:
    un embudo con la etiqueta "Filtros · N ocultos" mide unos 169 y se recorta. El
    conteo no se pierde: va en el nombre accesible del boton y, a la vista, en la
    franja sobre la lista.

    Y las dependencias son las que el boton pinta —`doneFilter` decide si el
    numero se dice, `ocultos` es el numero, y `t` lo escribe—: una lista corta
    dejaria el header con el conteo de la vez anterior, justo despues de marcar un
    enlace. El numero ya no se ve en la cabecera, pero sigue pintandose ahi: es lo
    que anuncia el lector de pantalla, y eso tambien se queda viejo.
  */
  useHeaderAction(
    () => (
      <BookmarkFilterButton
        testID="bookmarks-filter-button"
        doneFilter={doneFilter}
        hiddenDone={ocultos}
        onPress={() => setFiltrosAbiertos(true)}
      />
    ),
    [t, ocultos, doneFilter],
  );

  /*
    El orden ya no lo impone la pantalla: es **una eleccion de quien mira**, y la
    aplica `useBookmarkView`. `recent` sigue siendo el default —lo ultimo guardado
    arriba, el mismo orden de siempre— y `manual` y `priority` estan a un toque en
    la hoja. Un `.sort` aqui seria un segundo criterio compitiendo con el primero,
    y por eso no hay ninguno.

    Y no arma una lista de "items": lo que cada fila sabe de si misma —el nombre
    que cae al host, el subtitulo que junta host y estado, el punto del estado, el
    sitio— lo decide `LinkRow`, que es **la misma fila** que pintan el inbox y la
    coleccion. La pantalla queda con lo que de verdad es suyo: a donde lleva el
    toque, quien tiene el menu abierto y que se escribe al marcar.
  */

  if (isLoading) return <View style={{ flex: 1 }} />;

  /*
    Que vacio toca: el de siempre cuando no hay nada guardado, uno propio cuando
    lo que hay esta todo hecho y escondido, y otro cuando el filtro pide hechos y
    todavia no hay ninguno. La decision es la misma funcion pura de la coleccion
    —los tres estados no son el mismo— y por eso no hay un ternario escrito dos
    veces.
  */
  const vacio = bookmarksEmptyKind(bookmarks.length, ocultos, doneFilter);

  return (
    <Screen width="reading">
      {vacio === "empty" ? (
        <EmptyState
          icon="bookmark-outline"
          title={t("bookmarks.empty.title")}
          description={t("bookmarks.empty.body")}
        />
      ) : vacio === "all-done" ? (
        /*
          El segundo vacio, con el mismo verbo que la hoja: quien llega aca quiere
          ver lo que termino, y el boton se lo muestra sin abrir la hoja. "Hechos"
          y no "Todo": los pendientes son justo lo que esta viendo como vacio, y
          pedirlos cambiaria la vista a una lista que ya sabe que no tiene filas.
        */
        <EmptyState
          icon="checkmark-done-outline"
          title={t("bookmarks.allDone.title")}
          description={t("bookmarks.allDone.body")}
          action={
            <Button
              testID="bookmarks-show-done-button"
              label={t("bookmarks.filterDone")}
              variant="secondary"
              size="sm"
              icon="checkmark-circle-outline"
              fullWidth={false}
              onPress={() => setDoneFilter("done")}
            />
          }
        />
      ) : vacio === "none-done" ? (
        /*
          El tercero, y el que el interruptor viejo no podia dibujar: el filtro
          pide hechos y todavia no hay ninguno. Decir "no tenes nada" seria mentir
          sobre los pendientes que si existen, que es lo que el filtro esta
          escondiendo a proposito.
        */
        <EmptyState
          icon="checkmark-circle-outline"
          title={t("bookmarks.noDone.title")}
          description={t("bookmarks.noDone.body")}
        />
      ) : (
        <View style={{ gap: theme.spacing.xs }}>
          {/*
            El conteo visible, sobre la primera fila: la cabecera lo dejo de pintar
            cuando el embudo paso a icono solo. Solo en pendientes y con hechos
            escondidos —el vacio de "todo leido" ya lo dice y ofrece lo mismo— y
            abre la misma hoja de filtros que el embudo.
          */}
          {hayHechosOcultos(doneFilter, ocultos) ? (
            <BookmarkHiddenStrip
              testID="bookmarks-hidden-strip"
              hiddenDone={ocultos}
              onPress={() => setFiltrosAbiertos(true)}
            />
          ) : null}
          {bookmarks.map((bookmark) => (
            <LinkRow
              key={bookmark.id}
              bookmark={bookmark}
              testID={`list-menu-${bookmark.id}`}
              onPress={() =>
                router.push({
                  pathname: "/bookmark/[bookmarkId]",
                  params: { bookmarkId: bookmark.id },
                })
              }
              onMenu={() => setMenuAbierto(bookmark)}
              /*
                La fila no escribe: avisa que se pulso y la pantalla decide. Con la
                vista en pendientes, el enlace sale de la lista en el siguiente
                render, que es lo que dice "esto ya esta leido".

                Y solo se ofrece si el enlace se puede escribir: un viewer veria la
                casilla moverse y el servidor rechazaria la escritura en el proximo
                push, que es el fallo mudo que la prioridad ya no tiene. Un enlace
                personal si se ofrece: sin espacio su rol no es un permiso, y el
                servidor lo acepta porque solo llega a su dueno.
              */
              onToggleDone={
                puedeEscribir(bookmark) ? () => void toggleBookmarkDone(bookmark) : undefined
              }
            />
          ))}
        </View>
      )}

      {/*
        La misma hoja que la coleccion, sin "Reordenar": el orden a mano escribe
        `position` de las filas de una coleccion, y esta lista cruza espacios.
      */}
      <BookmarkViewSheet
        visible={filtrosAbiertos}
        onClose={() => setFiltrosAbiertos(false)}
        doneFilter={doneFilter}
        setDoneFilter={setDoneFilter}
        sort={sort}
        setSort={setSort}
        hiddenDone={ocultos}
      />
      {/*
        Una sola hoja para las dos pantallas y para las cinco entidades: el
        `ctx` sale de `lib/menus/bookmark` y las dos llamadas derivan, asi que
        no hay una lista de opciones escrita aca —esa vive en el registro— ni
        una confirmacion propia: `DeletePage` absorbio a `BookmarkDeleteSheet`.
      */}
      <EntityMenuSheet
        ctx={menuCtxDeBookmark(enlaceEnElMenu)}
        handlers={handlersDeBookmark(enlaceEnElMenu)}
        onClose={() => setMenuAbierto(null)}
      />
    </Screen>
  );
}

/*
  `CLAVE_ESTADO` y `COLOR_ESTADO` **se fueron** a `components/bookmarks/link-row.tsx`,
  que es donde se dibuja la fila. Cada estado que se pinte tiene su palabra y su
  color en un solo sitio, y una pantalla no puede tener una lista de estados que no
  es la que se pinta.
*/
