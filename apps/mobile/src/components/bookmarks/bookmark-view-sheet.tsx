import { Ionicons } from "@expo/vector-icons";
import { Pressable, View } from "react-native";

import { Button } from "@/components/ui/button";
import { Sheet, SheetOptions } from "@/components/ui/sheet";
import { AppText } from "@/components/ui/text";
import type { BookmarkDoneFilter, BookmarkSortMode } from "@/lib/bookmarks/preferences";
import { hayHechosOcultos } from "@/lib/bookmarks/preferences";
import type { Translate } from "@/lib/i18n";
import { pluralKey, useTranslation } from "@/lib/i18n";
import { useTheme } from "@/theme";

/**
 * La vista de los enlaces —que se ve y en que orden—, en un solo sitio.
 *
 * ------------------------------------------------------------------
 * POR QUE ESTE ARCHIVO EXISTE
 * ------------------------------------------------------------------
 *
 * Porque la coleccion y el inbox son la **misma** vista de enlaces: el mismo
 * filtro —pendientes, hechos o todo—, los mismos tres criterios y la misma
 * preferencia del aparato (`useBookmarkView`). La hoja se escribio primero en la
 * coleccion, y copiarla al
 * inbox habria dejado dos listas de opciones con las mismas palabras: el dia que
 * una aprenda una cuarta —o cambie el orden en que se leen— la otra se queda, y
 * nada lo canta porque las dos abren y las dos filtran.
 *
 * Y el embudo, la franja del conteo y la hoja viven juntos porque son **el mismo
 * control**: uno abre lo otro, el otro dice lo que el primero esconde, y el
 * tercero es donde se enciende. Repartidos en dos pantallas, el numero y la hoja
 * que lo explica se pueden desincronizar sin que nada falle.
 *
 * ------------------------------------------------------------------
 * POR QUE EL CONTEO NO VA EN LA ETIQUETA DE LA CABECERA
 * ------------------------------------------------------------------
 *
 * Porque la cabecera no tiene donde ponerlo. `AppHeader` reserva **96 puntos
 * fijos** para su lado derecho, y ahi conviven el boton de atras y el de menu; un
 * embudo con la etiqueta "Filtros · N ocultos" mide unos 169, se recorta y deja
 * el menu de la coleccion inalcanzable, a 430 y a 1280 de ancho. Un control que
 * se come al que tiene al lado no es un control.
 *
 * Asi que el embudo va **solo con icono**, con el conteo en su nombre accesible
 * —lo que anuncia el lector de pantalla—, y el numero **visible** vive en una
 * franja sobre la lista, que abre la misma hoja. Es la misma informacion en un
 * sitio que no le quita ancho a nada.
 *
 * ------------------------------------------------------------------
 * LO QUE NO ES IGUAL EN LAS DOS
 * ------------------------------------------------------------------
 *
 * "Reordenar" es opcional. El orden a mano es una propiedad de una coleccion
 * —`saveContentOrder` renumera `position` de **sus** filas— y el inbox cruza
 * espacios y colecciones: ahi no hay un orden que reescribir, y ofrecer la fila
 * seria ofrecer una hoja que renumera enlaces de colecciones ajenas entre si.
 */

/** La etiqueta del embudo: nombra la hoja, y cuenta lo que la vista esconde. */
export function bookmarkFilterLabel(
  t: Translate,
  doneFilter: BookmarkDoneFilter,
  ocultos: number,
): string {
  return hayHechosOcultos(doneFilter, ocultos)
    ? t(pluralKey("bookmarks.filtersHidden", ocultos), { count: ocultos })
    : t("bookmarks.filters");
}

export interface BookmarkFilterButtonProps {
  doneFilter: BookmarkDoneFilter;
  hiddenDone: number;
  onPress: () => void;
  testID: string;
}

/**
 * El embudo de la cabecera: **icono solo**, con el conteo en el nombre.
 *
 * `iconOnly` y no la etiqueta a la vista: el lado derecho de la cabecera mide 96
 * puntos y un boton con texto se come al que tiene al lado (ver el bloque de
 * arriba). `Button` usa la misma frase como nombre accesible, asi que el conteo
 * se sigue oyendo; lo que se gana no es informacion, es el ancho que el menu
 * necesita.
 */
export function BookmarkFilterButton({
  doneFilter,
  hiddenDone,
  onPress,
  testID,
}: BookmarkFilterButtonProps) {
  const t = useTranslation();

  return (
    <Button
      testID={testID}
      label={bookmarkFilterLabel(t, doneFilter, hiddenDone)}
      variant="ghost"
      size="sm"
      icon="funnel-outline"
      iconOnly
      fullWidth={false}
      onPress={onPress}
    />
  );
}

export interface BookmarkHiddenStripProps {
  hiddenDone: number;
  onPress: () => void;
  testID: string;
}

/**
 * La franja que dice cuantos enlaces esconde la vista, sobre la primera fila.
 *
 * Es el conteo **visible** que la cabecera ya no puede llevar, y hace lo que haria
 * el embudo: abre la hoja de filtros, que es donde se elige que se ve.
 *
 * Dice las mismas palabras que la descripcion de la hoja —`bookmarks.hiddenDone`,
 * "2 hechos ocultos"— y no un "2 ocultos" pelado: lo que se esconde es un hecho, y
 * el numero sin el sustantivo obliga a abrir la hoja para saber de que habla.
 *
 * ------------------------------------------------------------------
 * Y POR QUE LLEVA UN ALTO MINIMO
 * ------------------------------------------------------------------
 *
 * Porque su contenido no llega al suelo de toque: una `caption` mide 18 de linea y
 * dos `xs` de relleno son 26, que es menos que el boton mas chico de la app (36,
 * `size="sm"`) y bastante menos que los 44 que necesita un dedo. El alto sale del
 * token mas cercano **por arriba** —`xxxl` es 48— y no de un numero suelto: el
 * texto no crece, crece la caja que se puede pulsar.
 *
 * La condicion —hay ocultos y no se estan mostrando— la pone quien la monta: esta
 * franja no sabe si la vista muestra hechos o no, y preguntarlo aqui seria una
 * segunda copia de esa decision.
 */
export function BookmarkHiddenStrip({
  hiddenDone,
  onPress,
  testID,
}: BookmarkHiddenStripProps) {
  const theme = useTheme();
  const t = useTranslation();
  const texto = t(pluralKey("bookmarks.hiddenDone", hiddenDone), { count: hiddenDone });

  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={texto}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: theme.spacing.xs,
        minHeight: theme.spacing.xxxl,
        paddingVertical: theme.spacing.xs,
        paddingHorizontal: theme.spacing.sm,
        borderRadius: theme.radius.sm,
        backgroundColor: theme.colors.surface,
        opacity: pressed ? 0.6 : 1,
      })}
    >
      <Ionicons name="eye-off-outline" size={16} color={theme.colors.textMuted} />
      <AppText variant="caption" tone="muted">
        {texto}
      </AppText>
    </Pressable>
  );
}

export interface BookmarkViewSheetProps {
  visible: boolean;
  onClose: () => void;
  doneFilter: BookmarkDoneFilter;
  setDoneFilter: (value: BookmarkDoneFilter) => void;
  sort: BookmarkSortMode;
  setSort: (value: BookmarkSortMode) => void;
  /** Cuantos hechos hay: el numero de la fila y el de la etiqueta. */
  hiddenDone: number;
  /** Solo la coleccion: abre la hoja que reordena a mano. */
  onReorder?: () => void;
}

/**
 * La hoja con las dos preguntas de la vista: que se ve y en que orden.
 *
 * Que se ve son **tres opciones excluyentes** —pendientes, hechos o todo— y no un
 * interruptor: el interruptor solo sabia contestar "con hechos" o "sin hechos", y
 * "solo hechos" era una vista que existia en los datos y no se podia pedir. La
 * elegida se marca con `selected`, porque la hoja se queda abierta y sin la marca
 * el estado solo viviria en la cabeza de quien acaba de pulsar.
 *
 * El criterio de orden va como encabezado de una seccion y no como un tercer
 * modo de un boton de la cabecera: tres criterios en un icono no caben, y el
 * orden es una eleccion, no un estado que se alterna.
 */
export function BookmarkViewSheet({
  visible,
  onClose,
  doneFilter,
  setDoneFilter,
  sort,
  setSort,
  hiddenDone,
  onReorder,
}: BookmarkViewSheetProps) {
  const theme = useTheme();
  const t = useTranslation();

  return (
    <Sheet visible={visible} onClose={onClose} title={t("bookmarks.filters")}>
      <SheetOptions
        options={[
          {
            key: "pending",
            label: t("bookmarks.filterPending"),
            icon: "ellipse-outline",
            selected: doneFilter === "pending",
            /*
              El conteo de lo que la vista esconde solo dice algo en pendientes: en
              hechos y en todo no hay nada escondido que contar. Va en la opcion y
              no en una franja suelta porque aqui es donde se puede dejar de
              esconder.
            */
            description:
              hayHechosOcultos(doneFilter, hiddenDone)
                ? t(pluralKey("bookmarks.hiddenDone", hiddenDone), { count: hiddenDone })
                : undefined,
            onPress: () => setDoneFilter("pending"),
          },
          {
            key: "done",
            label: t("bookmarks.filterDone"),
            icon: "checkmark-circle-outline",
            selected: doneFilter === "done",
            onPress: () => setDoneFilter("done"),
          },
          {
            key: "all",
            label: t("bookmarks.filterAll"),
            icon: "albums-outline",
            selected: doneFilter === "all",
            onPress: () => setDoneFilter("all"),
          },
        ]}
      />

      <View style={{ marginTop: theme.spacing.md, gap: theme.spacing.xs }}>
        <AppText variant="caption" tone="subtle">
          {t("content.sort.title")}
        </AppText>
        <SheetOptions
          options={[
            {
              key: "recent",
              label: t("order.updated_desc"),
              selected: sort === "recent",
              onPress: () => setSort("recent"),
            },
            {
              key: "manual",
              label: t("order.manual"),
              selected: sort === "manual",
              onPress: () => setSort("manual"),
            },
            {
              key: "priority",
              label: t("order.priority"),
              selected: sort === "priority",
              onPress: () => setSort("priority"),
            },
          ]}
        />
      </View>

      {onReorder ? (
        <View style={{ marginTop: theme.spacing.md, gap: theme.spacing.xs }}>
          <AppText variant="caption" tone="subtle">
            {t("order.manual")}
          </AppText>
          <SheetOptions
            options={[
              {
                key: "reordenar",
                label: t("order.reorder"),
                description: t("order.reorderHint"),
                icon: "reorder-two-outline",
                onPress: onReorder,
              },
            ]}
          />
        </View>
      ) : null}
    </Sheet>
  );
}
