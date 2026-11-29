import { useMemo, useState } from "react";
import { useRouter } from "expo-router";

import { AssignSheet, type BookmarkAClasificar } from "@/components/bookmarks/assign-sheet";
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
import { SectionHeader } from "@/components/ui/list-row";
import { Screen } from "@/components/ui/screen";
import { AppText } from "@/components/ui/text";
import { useBookmarkView } from "@/hooks/use-bookmark-view";
import { bookmarksEmptyKind, useBookmarks } from "@/hooks/use-bookmarks";
import { useScreenTitle } from "@/hooks/use-screen-title";
import { useSpacesTree } from "@/hooks/use-spaces-tree";
import { toggleBookmarkDone } from "@/lib/bookmarks/actions";
import { hayHechosOcultos } from "@/lib/bookmarks/preferences";
import { puedeEscribir } from "@/lib/bookmarks/writability";
import { pluralKey, useTranslation } from "@/lib/i18n";
import { entidadViva, handlersDeBookmark, menuCtxDeBookmark } from "@/lib/menus/bookmark";
import { useTheme } from "@/theme";

export interface GrupoHuerfanos {
  /** `null` es el grupo de los enlaces sin asignar. */
  workspaceId: string | null;
  bookmarks: Bookmark[];
}

/**
 * Los sin-clasificar agrupados por espacio, en orden de primera aparicion.
 *
 * Pura y exportada para probarse sin React: es la Review Focus #4 en forma de
 * datos (50 huerfanos de dos espacios dan dos grupos que suman 50). El orden
 * dentro de cada grupo lo pone el hook (`updatedAt desc`) y aqui no se toca:
 * reagrupar ya ordena lo suficiente, y un `.sort` aqui seria un segundo
 * criterio compitiendo con el primero.
 */
export function agruparHuerfanos(bookmarks: Bookmark[]): GrupoHuerfanos[] {
  const grupos = new Map<string | null, Bookmark[]>();
  for (const bookmark of bookmarks) {
    const grupo = grupos.get(bookmark.workspaceId);
    if (grupo) grupo.push(bookmark);
    else grupos.set(bookmark.workspaceId, [bookmark]);
  }
  return [...grupos].map(([workspaceId, items]) => ({
    workspaceId,
    bookmarks: items,
  }));
}

/**
 * El inbox: una vista y no un lugar.
 *
 * `WHERE collection_id IS NULL` cruzando espacios, agrupado por workspace. Hay
 * **dos numeros** y contestan dos preguntas distintas:
 *
 * - El subtitulo de la seccion cuenta lo que la lista pinta (`visible.length`):
 *   en "Todo" o en "Hechos" tiene que coincidir con las filas de abajo.
 * - El badge del drawer cuenta lo que queda por clasificar
 *   (`useUnclassifiedCount`): solo pendientes, porque un enlace ya leido no
 *   espera triage. Por eso los dos pueden diferir sin que ninguno mienta.
 *
 * Tocar una fila lleva al lector; clasificar esta en el menu de la fila; la papelera pide
 * confirmacion. Al clasificar o borrar la fila desaparece sola: la suscripcion
 * del hook relee la cache, igual que absorbe los huerfanos que deja borrar
 * una coleccion.
 *
 * Que se ve es **la misma vista de enlaces** que la lista y la coleccion
 * (`useBookmarkView`): el filtro de pendientes/hechos/todo, el orden elegido y
 * la preferencia del aparato. Esta pantalla no tenia filtro, y por eso marcar un
 * enlace no lo sacaba de aqui; ahora la fila desaparece como en las otras dos.
 */
export default function UnclassifiedScreen() {
  const router = useRouter();

  const [aClasificar, setAClasificar] = useState<BookmarkAClasificar | null>(null);
  const theme = useTheme();
  const t = useTranslation();
  const arbol = useSpacesTree();
  // Como el resto de pantallas: el titulo en la cabecera. Era la unica con la barra vacia.
  useScreenTitle(t("place.unclassified"));

  const { bookmarks: todos, isLoading } = useBookmarks({ collectionId: "unclassified" });

  /*
    La misma vista que la lista y la coleccion. `visible` es lo que se pinta y
    `ocultos` cuenta los hechos de toda la bandeja, no solo de lo visible: es el
    numero que el embudo anuncia y el que la franja muestra cuando la vista los
    esconde. El menu de la fila sigue leyendo `todos` para no perder la entidad
    en el render en que su fila desaparece.
  */
  const {
    visible,
    hiddenDone: ocultos,
    doneFilter,
    setDoneFilter,
    sort,
    setSort,
  } = useBookmarkView(todos);

  /** La hoja de filtros y orden, cerrada hasta que el embudo la abre. */
  const [filtrosAbiertos, setFiltrosAbiertos] = useState(false);

  // El enlace cuyo menu esta abierto. Mismo reloj que la lista y que las
  // colecciones: lo que se guarda es la entidad y lo que se pasa es `null` al
  // cerrar, porque la hoja congela lo que recibe para seguir pintando mientras
  // baja.
  const [menuAbierto, setMenuAbierto] = useState<Bookmark | null>(null);

  const nombres = useMemo(() => {
    const mapa = new Map<string, string>();
    for (const espacio of arbol.spaces()) mapa.set(espacio.id, espacio.name);
    return mapa;
  }, [arbol]);

  const grupos = useMemo(() => agruparHuerfanos(visible), [visible]);

  // El enlace que el menu pinta, **del estado vivo**: el que se guardo al abrir es
  // una foto, y la pagina de prioridad escribe sin cerrar el menu. El por que esta
  // en `entidadViva`, que es el unico sitio donde se explica.
  const enlaceEnElMenu = entidadViva(todos, menuAbierto);

  /*
    El embudo de la cabecera, igual que en la lista: icono solo, con el conteo de
    lo que la vista esconde en el nombre accesible. Las dependencias son todo lo
    que pinta —`doneFilter` decide si el numero se dice, `ocultos` es el numero y
    `t` lo escribe—, o el header se queda con el conteo anterior.
  */
  useHeaderAction(
    () => (
      <BookmarkFilterButton
        testID="unclassified-filter-button"
        doneFilter={doneFilter}
        hiddenDone={ocultos}
        onPress={() => setFiltrosAbiertos(true)}
      />
    ),
    [t, ocultos, doneFilter],
  );

  /*
    `filas` **se fue**: el nombre que cae al host, el subtitulo que junta host y
    estado y el punto del estado los decide `LinkRow`, que es la misma fila que
    pintan la lista y la coleccion. Este mapa era la fila otra vez, con dos de sus
    tres partes —le faltaba el punto y el ancho— y por eso podia divergir de la
    lista sin que nada lo notara: el inbox ya decia el host donde la lista decia
    otra cosa cuando el titulo venia vacio.
  */

  if (isLoading) return <View style={{ flex: 1 }} />;

  /*
    Que vacio toca, con la misma funcion pura que la lista y la coleccion: "no
    hay nada sin clasificar", "terminaste de clasificar lo que habia" y "el
    filtro de hechos no encuentra nada" son tres estados distintos. Pintar el
    primero en los otros dos borraria trabajo que si existe.
  */
  const vacio = bookmarksEmptyKind(visible.length, ocultos, doneFilter);

  return (
    <Screen width="reading">
      {vacio === "empty" ? (
        <EmptyState
          icon="file-tray-outline"
          title={t("bookmarks.inbox.empty.title")}
          description={t("bookmarks.inbox.empty.body")}
        />
      ) : vacio === "all-done" ? (
        /*
          Aca hay enlaces; lo que pasa es que estan hechos y la vista los
          esconde. Decir "no hay nada sin clasificar" seria mentir sobre el
          trabajo que si existe, y el boton que lo muestra es el mismo verbo de
          la hoja de filtros.
        */
        <EmptyState
          icon="checkmark-done-outline"
          title={t("bookmarks.allDone.title")}
          description={t("bookmarks.allDone.body")}
          action={
            <Button
              testID="unclassified-show-done-button"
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
        <EmptyState
          icon="checkmark-circle-outline"
          title={t("bookmarks.noDone.title")}
          description={t("bookmarks.noDone.body")}
        />
      ) : (
        <View style={{ gap: theme.spacing.lg }}>
          <SectionHeader
            title={t("place.unclassified")}
            subtitle={t(pluralKey("bookmarks.unclassifiedCount", visible.length), {
              // Lo que la lista pinta, no lo que queda por clasificar: con el
              // filtro en "Todo" el subtitulo tiene que decir las tres filas que
              // se ven, no las pendientes. El badge del drawer es otra pregunta
              // y sigue contando solo pendientes.
              count: visible.length,
            })}
          />
          {/*
            El conteo visible, solo con la vista en pendientes y hechos ocultos:
            es lo que el embudo ya no puede llevar en la cabecera, y abre la
            misma hoja.
          */}
          {hayHechosOcultos(doneFilter, ocultos) ? (
            <BookmarkHiddenStrip
              testID="unclassified-hidden-strip"
              hiddenDone={ocultos}
              onPress={() => setFiltrosAbiertos(true)}
            />
          ) : null}
          {grupos.map((grupo) => (
            <View key={grupo.workspaceId ?? "sin-asignar"} style={{ gap: theme.spacing.xs }}>
              <AppText variant="caption" tone="subtle">
                {/* El espacio existe si el bookmark existe: los dos salen de la
                    misma cache. El id es red y no titulo, por si la cache de
                    espacios aun no llego en este arranque. */}
                {grupo.workspaceId === null
                  ? t("bookmarks.unassigned")
                  : (nombres.get(grupo.workspaceId) ?? grupo.workspaceId)}
              </AppText>
              {grupo.bookmarks.map((bookmark) => (
                <LinkRow
                  key={bookmark.id}
                  bookmark={bookmark}
                  testID={`inbox-menu-${bookmark.id}`}
                  lugar={[
                    bookmark.workspaceId === null
                      ? t("bookmarks.unassigned")
                      : (nombres.get(bookmark.workspaceId) ?? ""),
                    ...(bookmark.folderId ? arbol.pathOf(bookmark.folderId).map((c) => c.name) : []),
                  ]
                    .filter((parte) => parte.length > 0)
                    .join(" › ")}
                  /*
                    Al lector, y no al sheet de clasificar.

                    El pedido era literal: "que pueda entrar a dentro a verlos
                    porque si no se que es no puedo clasificarlos". Antes la fila
                    abria `AssignSheet` de una, y clasificar era a ciegas —no se
                    veia el titulo, ni el sitio, ni el texto—. Ahora se entra a ver
                    el enlace como en la lista, y clasificar esta en la cabecera
                    del lector, que es donde se puede hacer con algo de informacion.

                    Y **clasificar se mueve al menu de la fila**, que es donde
                    estaba la informacion suficiente: la fila dice el titulo y el
                    sitio. Clasificar desde el lector exigia montar ahi la hoja del
                    triage, y esa cadena rompe los dos tests que renderizan el lector
                    sin stubs de hoja — que es la senal de que no era su sitio.
                  */
                  onPress={() =>
                    router.push({
                      pathname: "/bookmark/[bookmarkId]",
                      params: { bookmarkId: bookmark.id },
                    })
                  }
                  onMenu={() => setMenuAbierto(bookmark)}
                  /*
                    Marcar, **tambien aqui**, y con la misma guarda que la lista y
                    la coleccion. Esta pantalla era la unica de las tres que
                    montaba la fila sin esta prop, y `LinkRow` solo dibuja la
                    casilla y el `leftAction` del swipe cuando la recibe: por eso
                    el control no aparecia en "sin clasificar", justo donde viven
                    los enlaces personales.

                    La fila no escribe: avisa que se pulso y la pantalla encola.
                    Con la vista en pendientes el enlace sale de la lista en el
                    siguiente render, igual que en las otras dos pantallas. Un
                    viewer sigue sin recibir el control, porque el servidor
                    rechazaria su escritura al sincronizar; un enlace sin espacio
                    si lo recibe, porque solo llega a su dueno.
                  */
                  onToggleDone={
                    puedeEscribir(bookmark) ? () => void toggleBookmarkDone(bookmark) : undefined
                  }
                />
              ))}
            </View>
          ))}
        </View>
      )}
      {/*
        La hoja de la vista, la misma que la lista y la coleccion y sin
        "Reordenar": el orden a mano reescribe `position` de las filas de una
        coleccion, y la bandeja cruza espacios. Lo que si comparte es el filtro y
        el criterio de orden, que son preferencias del aparato.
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
        La misma hoja que la lista, y sin confirmacion propia: la de borrar es
        una pagina de `EntityMenuSheet`, que es donde vivio `BookmarkDeleteSheet`.
        Las dos pantallas pasan por `lib/menus/bookmark`, asi que el menu del
        inbox y el de la lista no pueden empezar a diferir.
      */}
      <EntityMenuSheet
        ctx={menuCtxDeBookmark(enlaceEnElMenu)}
        handlers={handlersDeBookmark(
          enlaceEnElMenu,
          enlaceEnElMenu
            ? () =>
                setAClasificar({
                  id: enlaceEnElMenu.id,
                  version: enlaceEnElMenu.version,
                  workspaceId: enlaceEnElMenu.workspaceId,
                  folderId: enlaceEnElMenu.folderId,
                  collectionId: enlaceEnElMenu.collectionId,
                  title: enlaceEnElMenu.title,
                  url: enlaceEnElMenu.url,
                })
            : undefined,
        )}
        onClose={() => setMenuAbierto(null)}
      />
      <AssignSheet bookmark={aClasificar} onClose={() => setAClasificar(null)} />
    </Screen>
  );
}

/*
  `CLAVE_ESTADO` y `COLOR_ESTADO` **se fueron** a `components/bookmarks/link-row.tsx`.
  El comentario que vivia aqui decia "calcado de `bookmarks.tsx`, y vive aqui y no
  importado de alla porque alla es una ruta": era la regla correcta —una pantalla
  no importa de otra pantalla— aplicada al archivo equivocado. Los tres sitios que
  dibujaban la fila no son tres pantallas que se unknown entre si: son **la misma
  fila**, y por eso lo que la contiene no es una ruta sino un componente.
*/
