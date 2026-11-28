import { View } from "react-native";

import { Button } from "@/components/ui/button";
import { Sheet, SheetOptions } from "@/components/ui/sheet";
import { AppText } from "@/components/ui/text";
import type { BookmarkSortMode } from "@/lib/bookmarks/preferences";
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
 * filtro de hechos, los mismos tres criterios y la misma preferencia del aparato
 * (`useBookmarkView`). La hoja se escribio primero en la coleccion, y copiarla al
 * inbox habria dejado dos listas de opciones con las mismas palabras: el dia que
 * una aprenda una cuarta —o cambie el orden en que se leen— la otra se queda, y
 * nada lo canta porque las dos abren y las dos filtran.
 *
 * Y la etiqueta del embudo vive aca por lo mismo que la hoja: el numero de
 * ocultos se pinta **en el boton** que abre esta hoja, y un boton y su hoja en
 * dos archivos distintos son dos formas de decir el mismo numero.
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
  showDone: boolean,
  ocultos: number,
): string {
  return !showDone && ocultos > 0
    ? t(pluralKey("bookmarks.filtersHidden", ocultos), { count: ocultos })
    : t("bookmarks.filters");
}

export interface BookmarkFilterButtonProps {
  showDone: boolean;
  hiddenDone: number;
  onPress: () => void;
  testID: string;
}

/**
 * El embudo de la cabecera, con el contador en la etiqueta.
 *
 * `iconOnly` **no**: la etiqueta es la que lleva el numero y `Button` la usa
 * tambien como nombre accesible, asi que el contador tambien se oye. Un icono
 * mudo dejaria el numero solo en la hoja, que es donde no se ve hasta abrirla.
 */
export function BookmarkFilterButton({
  showDone,
  hiddenDone,
  onPress,
  testID,
}: BookmarkFilterButtonProps) {
  const t = useTranslation();

  return (
    <Button
      testID={testID}
      label={bookmarkFilterLabel(t, showDone, hiddenDone)}
      variant="ghost"
      size="sm"
      icon="funnel-outline"
      fullWidth={false}
      onPress={onPress}
    />
  );
}

export interface BookmarkViewSheetProps {
  visible: boolean;
  onClose: () => void;
  showDone: boolean;
  setShowDone: (value: boolean) => void;
  sort: BookmarkSortMode;
  setSort: (value: BookmarkSortMode) => void;
  /** Cuantos hechos esconde la vista: el numero de la fila y el de la etiqueta. */
  hiddenDone: number;
  /** Solo la coleccion: abre la hoja que reordena a mano. */
  onReorder?: () => void;
}

/**
 * La hoja con las dos preguntas de la vista: que se ve y en que orden.
 *
 * El criterio de orden va como encabezado de una seccion y no como un tercer
 * modo de un boton de la cabecera: tres criterios en un icono no caben, y el
 * orden es una eleccion, no un estado que se alterna.
 */
export function BookmarkViewSheet({
  visible,
  onClose,
  showDone,
  setShowDone,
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
            key: "hechos",
            label: t("bookmarks.showDone"),
            icon: "eye-outline",
            selected: showDone,
            description:
              !showDone && hiddenDone > 0
                ? t(pluralKey("bookmarks.hiddenDone", hiddenDone), { count: hiddenDone })
                : undefined,
            onPress: () => setShowDone(!showDone),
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
