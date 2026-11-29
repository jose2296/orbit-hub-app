import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { View } from "react-native";

import type { Bookmark, Collection } from "@orbit-hub/contracts";

import {
  BookmarkFilterButton,
  BookmarkHiddenStrip,
  BookmarkViewSheet,
} from "@/components/bookmarks/bookmark-view-sheet";
import { LinkRow } from "@/components/bookmarks/link-row";
import { LinkedEntitiesSection } from "@/components/links/linked-entities-section";
import { EntityMenuSheet } from "@/components/menus/entity-menu-sheet";
import {
  handlersDeColeccion,
  menuCtxDeColeccion,
} from "@/components/menus/coleccion";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { useHeaderAction } from "@/components/ui/header-action";
import { ReorderSheet } from "@/components/ui/reorder-sheet";
import { Screen } from "@/components/ui/screen";
import { useBookmarkView } from "@/hooks/use-bookmark-view";
import { bookmarksEmptyKind, useBookmarks } from "@/hooks/use-bookmarks";
import { useCollections } from "@/hooks/use-collections";
import { useScreenSpace } from "@/hooks/use-screen-space";
import { useScreenTitle } from "@/hooks/use-screen-title";
import { useWorkspaces } from "@/hooks/use-workspaces";
import { toggleBookmarkDone } from "@/lib/bookmarks/actions";
import { hayHechosOcultos } from "@/lib/bookmarks/preferences";
import { puedeEscribir } from "@/lib/bookmarks/writability";
import type { ContentRow } from "@/lib/content-order";
import { toRow } from "@/lib/content-order";
import { saveContentOrder } from "@/lib/content-order-save";
import { useTranslation } from "@/lib/i18n";
import { entidadViva, handlersDeBookmark, menuCtxDeBookmark, tituloDeBookmark } from "@/lib/menus/bookmark";
import { useTheme } from "@/theme";

/**
 * Una coleccion, como pantalla y no como filtro.
 *
 * ------------------------------------------------------------------
 * POR QUE DEJO DE SER UN PARAMETRO DE `bookmarks.tsx`
 * ------------------------------------------------------------------
 *
 * Porque `bookmarks.tsx` con `collectionId` en la ruta era una lista de enlaces
 * con el nombre de la coleccion pegado encima, y de ahi salia lo que no podia
 * tener: **ningun menu propio**. Las acciones de la coleccion estaban en su fila,
 * dentro del espacio o de la carpeta, o sea en un sitio al que no se llega desde
 * la coleccion que se esta mirando —y al que se vuelve caminando hacia atras cada
 * vez que hace falta—. Y mientras la coleccion no habia llegado de la cache, la
 * cabecera decia "Bookmarks", que es el nombre de la lista y no el de lo que estas
 * mirando.
 *
 * El esqueleto es el de `folder/[folderId].tsx` y el de `list/[listId].tsx`, y no
 * uno nuevo: `Screen`, el nombre en la cabecera con `useScreenTitle`, y los tres
 * puntitos de la cabecera publicados con `useHeaderAction` —que es la unica via
 * que funciona, y el motivo esta escrito en `header-action.tsx`—. El boton es el
 * `Button` de las demas cabeceras y no el de las filas, porque aqui es una
 * cabecera.
 */

/**
 * Un id de coleccion que no puede existir, para cuando la ruta llega sin el.
 *
 * `applyBookmarkFilters` trata `collectionId: undefined` como "sin opinion sobre
 * la coleccion", que es **la lista entera**: una pantalla titulada "Coleccion" con
 * los enlaces de todos los espacios no es un caso raro de ver, es lo que aparece
 * con un enlace mal escrito. Y el vacio no puede ser un id —`withBookmarkDefaults`
 * deja `collectionId` en `null` cuando el payload no lo trae, nunca en `""`—, asi
 * que filtrar por el deja la pantalla vacia, que es lo que un enlace roto tiene
 * que pintar.
 */
const NINGUNA_COLECCION = "";

export default function CollectionScreen() {
  const theme = useTheme();
  const t = useTranslation();
  const router = useRouter();
  const { collectionId } = useLocalSearchParams<{ collectionId: string }>();

  /*
    ------------------------------------------------------------------
    LOS DOS MENUS, Y LOS DOS GUARDAN LA ENTIDAD
    ------------------------------------------------------------------

    Son dos porque son **dos entidades**: la coleccion que estas mirando y cada
    enlace que hay debajo. El estado es la entidad y no un `true`, con la misma
    razon que en `bookmarks.tsx` y que en las dos pantallas que ya abren el menu
    de una coleccion: la hoja congela lo que recibe con `useLastValue` para
    seguir pintando mientras baja, y lo que espera del llamador al cerrarse es
    `null`. Con un `true` seria la hoja la que tiene que decidir de que entidad se
    trata, que es el `switch` que esta pantalla no tiene.

    Y el enlace entero, no su id: el menu necesita el titulo, el rol y la version
    para armar el ctx y los handlers, y volver a buscarlo en la lista seria una
    segunda fuente de verdad para el mismo enlace.
  */
  const [coleccionConMenu, setColeccionConMenu] = useState<Collection | null>(null);
  const [enlaceConMenu, setEnlaceConMenu] = useState<Bookmark | null>(null);
  /*
    Los dos estados de la vista: la hoja de filtros y orden, y la hoja que reordena
    a mano. Son dos y no uno porque son dos hojas distintas —una lista de opciones y
    una lista con asa por fila— y la segunda necesita la primera cerrada para
    pintarse encima; el registro de este par es el de `list/[listId].tsx`.
  */
  const [filtrosAbiertos, setFiltrosAbiertos] = useState(false);
  const [reordenAbierto, setReordenAbierto] = useState(false);

  /*
    `undefined` y no el `workspaceId` de la ruta: **la ruta no lleva espacio**, y
    el espacio de una coleccion es un dato de la coleccion. Un id de coleccion es
    unico en la cache entera, asi que leerlas todas para hallar una no es una
    pregunta mas amplia de lo necesario: es la unica que se puede hacer antes de
    saber que la coleccion existe. `bookmarks.tsx` recibe el `workspaceId` de la
    ruta porque su ruta la lleva; esta no.
  */
  const { collections } = useCollections(undefined);
  const coleccion = useMemo(
    () => collections.find((item) => item.id === collectionId) ?? null,
    [collections, collectionId],
  );

  const { workspaces } = useWorkspaces();
  const espacio = useMemo(
    () => workspaces.find((item) => item.id === coleccion?.workspaceId) ?? null,
    [workspaces, coleccion?.workspaceId],
  );

  /*
    El nombre de la cabecera es `Collection.name` y no una regla escrita aca: es
    el mismo nombre que va a la cabecera de la hoja y al campo de renombrar, y tres
    copias de la regla "como se llama esto" son tres reglas que pueden diferir sin
    que nada falle. La normalizacion —`name` a `title`— vive en
    `components/menus/coleccion.ts`; lo unico que se reusa aca es el dato.

    El icono **no** se pasa, y es a proposito: el campo de icono de una coleccion
    es `emoji`, que es texto plano, y no un `IconRef` —es la misma regla que
    `CON_ICON_REF` escribe en el registro—. Ponerle un icono de vector seria
    oferecerle algo que el contrato no puede guardar.
  */
  useScreenTitle(coleccion?.name ?? t("collections.kind"));

  /*
    El lavado del espacio, y por que esta pantalla tambien lo lleva: una
    coleccion vive en un espacio, y `list/[listId].tsx` y `folder/[folderId].tsx`
    —las dos pantallas que son su modelo— lo ponen. Sin el, esta seria la unica
    pantalla de dentro de un espacio con la cabecera en el gris del tema, que es
    justo lo que la cabecera unificada vino a evitar.
  */
  useScreenSpace(espacio);

  /*
    Los enlaces, por el id de la ruta y no por el de la coleccion: la cache todavia
    no ha dicho que la coleccion exista, y filtrar por ella seria filtrar por
    `undefined`, que es la lista entera —el `NINGUNA_COLECCION` de arriba—.

    Y **sin el `workspaceId`**, que no se sabe todavia. No hace falta: el filtro es
    por id de coleccion, que es unico en la cache, asi que anadir el espacio solo
    pondria una segunda condicion que todavia no se puede cumplir.

    ------------------------------------------------------------------
    POR QUE NO HAY ESTADO "NO ENCONTRADA"
    ------------------------------------------------------------------

    Porque `bookmarks.tsx` —el molde de esta pantalla— tampoco lo tiene: sin
    coleccion, el titulo cae a `collections.kind` y el cuerpo dice que no hay
    enlaces. Inventar una pantalla de error para un id que no existe es un estado
    que nadie llega a ver, y el caso de verdad —borrar la coleccion que se esta
    mirando— no pasa por aqui, porque el efecto de mas abajo saca de la pantalla.
  */
  const { bookmarks: todos, isLoading } = useBookmarks({
    collectionId: collectionId ?? NINGUNA_COLECCION,
  });

  /*
    Que se ve y en que orden, por el hook compartido con el inbox: el filtro de
    hechos, los tres criterios y la preferencia del aparato son **el mismo
    cableado** en las dos pantallas, y repetirlo aca seria una segunda copia que
    puede diferir sin que nada falle.
  */
  const {
    visible: bookmarks,
    hiddenDone: ocultos,
    manual: ordenManual,
    doneFilter,
    setDoneFilter,
    sort,
    setSort,
  } = useBookmarkView(todos);

  // El enlace que el menu pinta, **del estado vivo**: el que se guardo al abrir es
  // una foto, y la pagina de prioridad escribe sin cerrar el menu. El por que esta
  // en `entidadViva`, que es el unico sitio donde se explica.
  const enlaceEnElMenu = entidadViva(todos, enlaceConMenu);

  /*
    El menu de la coleccion, en la cabecera. El `null` cuando no hay coleccion es
    lo que hacen las dos pantallas del modelo: tres puntitos que abren el menu de
    nada son un boton sin destino.

    ------------------------------------------------------------------
    Y POR QUE LA ETIQUETA ES `collections.menu`
    ------------------------------------------------------------------

    Porque es la frase que nombra **este** control para **esta** entidad, al
    estilo de `lists.menu` y `folders.menu`. Las otras dos salidas se descartaron y
    conviene tenerlas contadas, porque cualquier tarea que monte otro tres puntitos
    de cabecera las va a encontrar:

    - Pedir la de otra entidad seria **mentir en voz alta**: "Menu de la lista" en la
      cabecera de una coleccion.
    - Reusar la frase que compone el boton de la fila —"Acciones de {name}"— es la
      que mas encaja, y no se puede: `icon-page.test.ts` afirma que esa frase vive
      **solo** dentro de `menu-button.tsx`, que es el componente que la compone y el
      que se la pide como `label`. Un boton de cabecera y un boton de fila son dos
      controles distintos, y por eso tienen dos frases.

    ------------------------------------------------------------------
    Y POR QUE HAY UN SEGUNDO BOTON AL LADO
    ------------------------------------------------------------------

    Porque la vista tiene dos preguntas —que se ve y en que orden— y las dos viven
    en la misma hoja: el embudo las nombra y las abre.

    ------------------------------------------------------------------
    Y EL CONTADOR, FUERA DE LA CABECERA
    ------------------------------------------------------------------

    Cuantos enlaces esconde la vista es parte de la respuesta a "que se ve", y
    **no cabe en un boton de esta cabecera**: el lado derecho de `AppHeader` mide 96
    puntos fijos, y una etiqueta con el numero lo desborda y deja el menu de la
    coleccion inalcanzable. Un control que se come al que tiene al lado no es un
    control.

    Los dos iconos y la separacion suman 76, que es exactamente lo que queda de
    esos 96 despues del relleno: **no sobra ni un punto para un tercer control**.

    Asi que el conteo viaja en dos mitades, y una sola de ellas se ve:

    - El embudo de la cabecera es **icono solo**, con el numero en el nombre
      accesible; `Button` usa esa misma frase para el lector de pantalla, asi que el
      conteo se oye.
    - El numero visible es la **franja sobre la lista** (`BookmarkHiddenStrip`), que
      abre esta misma hoja y solo aparece en pendientes, con hechos ocultos.

    Sigue habiendo **un solo numero**: la franja y el nombre del embudo salen del
    mismo `ocultos`. Lo que cambio es donde se puede dibujar.

    Y el embudo, la franja y la hoja son **el mismo control que el del inbox**, en
    `components/bookmarks/bookmark-view-sheet`: dos copias de "que se ve y en que
    orden" son dos listas de opciones que pueden diferir sin que nada falle.

    ------------------------------------------------------------------
    Y POR QUE LAS DEPENDENCIAS TIENEN CUATRO COSAS
    ------------------------------------------------------------------

    Porque el header se redibuja cuando cambian, y no en cada render de la
    pantalla: una lista que solo llevara `coleccion` dejaria el nombre accesible del
    embudo con el numero de la vez anterior —el enlace que se acaba de marcar como
    leido seguiria contando—. La regla es simple: **todo lo que este bloque pinta va
    en la lista**, y el numero que ya no se ve sigue pintandose ahi, porque es lo que
    el lector de pantalla anuncia.

    Y el reordenar **no** es un tercer icono: vive dentro de la hoja, donde hay
    sitio para nombrarlo.
  */
  useHeaderAction(
    () =>
      coleccion ? (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: theme.spacing.xs,
          }}
        >
          <BookmarkFilterButton
            testID="collection-filter-button"
            doneFilter={doneFilter}
            hiddenDone={ocultos}
            onPress={() => setFiltrosAbiertos(true)}
          />
          <Button
            testID="collection-menu-button"
            label={t("collections.menu")}
            variant="ghost"
            size="sm"
            icon="ellipsis-horizontal"
            iconOnly
            fullWidth={false}
            onPress={() => setColeccionConMenu(coleccion)}
          />
        </View>
      ) : null,
    [coleccion, t, ocultos, doneFilter],
  );

  /*
    ------------------------------------------------------------------
    EL ORDEN YA NO LO IMPONE ESTA PANTALLA
    ------------------------------------------------------------------

    Antes lo ponia el hook —`updatedAt desc`, lo ultimo guardado arriba— y esta
    pantalla no reordenaba a proposito: un `.sort` aca habria sido un segundo
    criterio compitiendo con el primero.

    Ahora el criterio es **una eleccion de quien mira**, y la aplica la funcion
    pura: `recent` sigue siendo el default —el mismo orden de siempre, asi que
    abrir la coleccion se ve igual que antes— y `manual` y `priority` estan a un
    toque. Esta pantalla no ordena por su cuenta; solo le pasa a `useBookmarkView`
    la lista que la cache trajo.

    Y no arma una lista de "items": lo que cada fila sabe de si misma lo decide
    `LinkRow`, que es **la misma fila** que pintan la lista y el inbox.
  */

  /*
    Mover una fila de la hoja, **como desplazamiento y no como destino**: la hoja
    ya sabe donde se solto y donde estaba, y aca se renumera el orden que resulta.

    Las posiciones nuevas son `indice + 1` sobre el orden de la hoja, y solo se
    escriben las filas que cambian de numero: `saveContentOrder` guarda la fila
    que ya estaba en la cache con el numero nuevo, y mandarle las que no cambiaron
    seria una operacion por fila para escribir lo mismo.

    ------------------------------------------------------------------
    Y POR QUE LA BASE SALE DE UN REF Y NO DE `todos`
    ------------------------------------------------------------------

    Porque la hoja repite la arrastrada de a un paso, **esperando cada uno**, y la
    cache tarda un render en reflejar lo que se acaba de escribir: `todos` sigue
    teniendo los numeros de antes. Si el segundo paso mandara esos numeros como
    base, el servidor veria que el valor que tiene no coincide con el que el
    cliente creia, lo leeria como un cambio ajeno y devolveria un conflicto por
    cada fila —un conflicto por paso, por una sola arrastrada—. Asi que la base es
    lo ultimo que esta hoja escribio, que es exactamente lo que hay en el servidor
    cuando ese paso llega. Es la misma cuenta que `list/[listId].tsx` lleva en
    `posiciones`.
  */
  const posicionesDeLaHoja = useRef<Map<string, number> | null>(null);
  useEffect(() => {
    // Una apertura nueva empieza sin nada escrito: el mapa es de esta hoja.
    if (reordenAbierto) posicionesDeLaHoja.current = null;
  }, [reordenAbierto]);

  const moverDesdeLaHoja = useCallback(
    async (id: string, delta: number, ordenActual: string[]) => {
      const desde = ordenActual.indexOf(id);
      const hasta = desde + delta;
      if (desde < 0 || delta === 0 || hasta < 0 || hasta >= ordenActual.length) return;

      const ordenNuevo = [...ordenActual];
      ordenNuevo.splice(desde, 1);
      ordenNuevo.splice(hasta, 0, id);

      const antes =
        posicionesDeLaHoja.current ??
        new Map(todos.map((bookmark) => [bookmark.id, bookmark.position]));
      const filas: ContentRow[] = [];
      ordenNuevo.forEach((idFila, indice) => {
        const bookmark = todos.find((item) => item.id === idFila);
        if (!bookmark) return;
        filas.push({ ...toRow.bookmark(bookmark), position: indice + 1 });
      });

      const cambiadas = filas.filter((fila) => antes.get(fila.id) !== fila.position);
      if (cambiadas.length === 0) return;
      await saveContentOrder(cambiadas, antes);
      posicionesDeLaHoja.current = new Map(filas.map((fila) => [fila.id, fila.position]));
    },
    [todos],
  );

  /*
    Borrar la coleccion desde su propio menu deja la pantalla sin lo que estaba
    mirando, y **quien navega es el call site**: `DeletePage` corre
    `handlers.borrar` y no sabe de donde se abrio el menu. Es lo mismo que hace
    `list/[listId].tsx` con su `onDeleted`.

    Y se comprueba con un flag y no con `!coleccion`, porque mientras la cache
    carga no hay coleccion **todavia**: sin el flag, entrar en la pantalla por un
    id que no existe —o abrirla en frio— sacaria de ella al instante.
  */
  const existio = useRef(false);
  useEffect(() => {
    if (coleccion) {
      existio.current = true;
      return;
    }
    if (existio.current) router.back();
  }, [coleccion, router]);

  if (isLoading) return <View style={{ flex: 1 }} />;

  /*
    Que vacio toca: el de siempre cuando la coleccion no tiene nada, uno propio
    cuando lo que hay esta todo hecho y escondido, y otro cuando el filtro pide
    hechos y no hay ninguno. Comparten pantalla pero no significado —"no tenes
    nada", "terminaste" y "el filtro de hechos no encuentra nada" son tres cosas—
    y por eso la decision esta en `bookmarksEmptyKind` y no en un ternario aca.
  */
  const vacio = bookmarksEmptyKind(bookmarks.length, ocultos, doneFilter);

  return (
    <Screen
      /*
        La mitad de abajo del lavado del espacio: la de arriba la pinta la
        cabecera. Es el mismo par de colores y se juntan sin costura, que es el
        motivo de que el alto de la barra no cambie entre pantallas.
      */
      wash={
        espacio
          ? { color: espacio.color, colorTo: espacio.colorTo, wash: espacio.wash }
          : null
      }
    >
      {vacio === "empty" ? (
        /*
          El vacio dice lo mismo que la lista de la que esta pantalla viene: es la
          misma lista de enlaces, con las mismas palabras. `collections.empty` —"Sin
          enlaces todavia"— es la linea de una **fila** de coleccion, y aqui lo que
          falta son los enlaces, no la coleccion.
        */
        <EmptyState
          icon="bookmark-outline"
          title={t("bookmarks.empty.title")}
          description={t("bookmarks.empty.body")}
        />
      ) : vacio === "all-done" ? (
        /*
          El segundo vacio, y el que no se puede reusar: aca hay enlaces, lo que
          pasa es que estan hechos y la vista los esconde. Decir "no hay nada" en
          este estado borra el trabajo de haberlos leido.

          Y **no solo lo dice: lo ofrece**. Quien llega aca quiere ver lo que
          termino, y el boton que lo hace es el mismo verbo de la hoja de filtros;
          mandarlo a abrir la hoja para elegir lo mismo que el texto acaba de
          nombrar es un paso de mas en el unico momento en que se sabe que quiere.
          "Hechos" y no "Todo": los pendientes son lo que esta viendo como vacio.
        */
        <EmptyState
          icon="checkmark-done-outline"
          title={t("bookmarks.allDone.title")}
          description={t("bookmarks.allDone.body")}
          action={
            <Button
              testID="collection-show-done-button"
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
          El tercero: el filtro pide hechos y la coleccion no tiene ninguno. Decir
          "sin enlaces todavia" seria mentir sobre los pendientes que si existen y
          que el filtro esconde a proposito.
        */
        <EmptyState
          icon="checkmark-circle-outline"
          title={t("bookmarks.noDone.title")}
          description={t("bookmarks.noDone.body")}
        />
      ) : (
        <View style={{ gap: theme.spacing.xs }}>
          {/*
            El conteo visible, **sobre la primera fila** y no en la cabecera: es el
            sitio que queda cuando el boton de arriba se queda en icono. Se monta
            solo en pendientes y con hechos ocultos —cuando la lista esta vacia el
            vacio de arriba ya lo dice y ofrece lo mismo— y abre la hoja de filtros,
            que es donde se elige que se ve.
          */}
          {hayHechosOcultos(doneFilter, ocultos) ? (
            <BookmarkHiddenStrip
              testID="collection-hidden-strip"
              hiddenDone={ocultos}
              onPress={() => setFiltrosAbiertos(true)}
            />
          ) : null}
          {bookmarks.map((bookmark) => (
            <LinkRow
              key={bookmark.id}
              bookmark={bookmark}
              testID={`collection-menu-${bookmark.id}`}
              onPress={() =>
                router.push({
                  pathname: "/bookmark/[bookmarkId]",
                  params: { bookmarkId: bookmark.id },
                })
              }
              onMenu={() => setEnlaceConMenu(bookmark)}
              /*
                Marcar escribe en la cache y encola, y la fila no toca el almacen:
                lo unico que hace es decir que se pulso. Con la vista en pendientes,
                el enlace sale de la lista en el siguiente render, que es lo que dice
                "esto ya esta leido".

                La misma guarda que la prioridad y que `move`: un viewer no recibe
                el control, porque la escritura se rechazaria en el servidor y el
                fallo no se veria hasta sincronizar. Un enlace personal si lo
                recibe: sin espacio su rol no es un permiso, y el servidor lo acepta
                porque solo llega a su dueno.
              */
              onToggleDone={
                puedeEscribir(bookmark) ? () => void toggleBookmarkDone(bookmark) : undefined
              }
            />
          ))}
        </View>
      )}

      {/*
        Lo enlazado con esta coleccion, al final del contenido.

        Una coleccion es un destino que una nota puede citar con `@`, y hasta
        ahora ese vinculo no tenia donde verse: el chip se pintaba en la nota y
        la coleccion no sabia que existia. La seccion es la misma de las otras
        tres pantallas.
      */}
      {coleccion ? (
        <LinkedEntitiesSection entity={{ type: "collection", id: coleccion.id }} />
      ) : null}

      {/*
        ------------------------------------------------------------------
        LA VISTA, EN UNA HOJA
        ------------------------------------------------------------------

        El embudo abre las dos preguntas de la vista y las deja juntas: que se ve
        —pendientes, hechos o todo— y en que orden. La hoja es la
        misma del inbox; aca se le suma "Reordenar", que el inbox no ofrece porque el
        orden a mano es una propiedad de esta coleccion y no de una lista que cruza
        espacios.

        Y "Reordenar" vive aca y no en la cabecera: la cabecera de esta pantalla ya
        lleva el embudo de la vista y el menu de la coleccion, y una tercera entrada
        sin sitio no se distingue de las otras dos. Aca tiene nombre y una linea que
        dice que se arrastra.
      */}
      <BookmarkViewSheet
        visible={filtrosAbiertos}
        onClose={() => setFiltrosAbiertos(false)}
        doneFilter={doneFilter}
        setDoneFilter={setDoneFilter}
        sort={sort}
        setSort={setSort}
        hiddenDone={ocultos}
        onReorder={() => {
          setFiltrosAbiertos(false);
          setReordenAbierto(true);
        }}
      />

      {/*
        El orden a mano, en su hoja con un asa por fila, y **sobre toda la
        coleccion**: los hechos van en la lista aunque la lista los esconda, porque
        el orden manual es una propiedad de la coleccion y no de la mitad visible.
      */}
      <ReorderSheet
        open={reordenAbierto}
        onClose={() => setReordenAbierto(false)}
        title={t("order.reorder")}
        hint={t("order.reorderHint")}
        rows={ordenManual.map((bookmark) => ({
          id: bookmark.id,
          title: tituloDeBookmark(bookmark),
        }))}
        onMove={moverDesdeLaHoja}
      />

      {/*
        ------------------------------------------------------------------
        DOS HOJAS, UNA IMPLEMENTACION
        ------------------------------------------------------------------

        Una para la coleccion y una para los enlaces, y **no** una sola con un
        estado que diga de que tipo es: cada estado ya **es** la entidad, asi que
        cada hoja recibe su `ctx` y sus handlers tal cual, sin un `switch` en el
        medio que elija. Las dos son `EntityMenuSheet` —la misma clase, la misma
        lista de filas, que sale del registro—, y la de los enlaces es
        exactamente la que abre `bookmarks.tsx`: la fila de un enlace no puede
        ofrecer una cosa distinta aqui y alla.

        Y la de la coleccion no declara ni una opcion: la normalizacion sale de
        `components/menus/coleccion.ts` y las filas las decide el registro.
      */}
      <EntityMenuSheet
        ctx={menuCtxDeColeccion(coleccionConMenu)}
        handlers={handlersDeColeccion(coleccionConMenu)}
        onClose={() => setColeccionConMenu(null)}
      />
      <EntityMenuSheet
        ctx={menuCtxDeBookmark(enlaceEnElMenu)}
        handlers={handlersDeBookmark(enlaceEnElMenu)}
        onClose={() => setEnlaceConMenu(null)}
      />
    </Screen>
  );
}

