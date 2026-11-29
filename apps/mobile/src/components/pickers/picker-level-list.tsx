import { Ionicons } from "@expo/vector-icons";
import type { ReactNode } from "react";
import { FlatList, Pressable, View } from "react-native";

import { AppIcon } from "@/components/ui/app-icon";
import { ListRow } from "@/components/ui/list-row";
import { AppText } from "@/components/ui/text";
import type { PickerNode, PickerRow, PickerType } from "@/lib/pickers/entity-levels";
import { colorOf } from "@/lib/workspace/color";
import { useTheme } from "@/theme";

export interface PickerLevelListProps<T extends PickerType = PickerType> {
  /** Las filas del nivel, o los resultados de la busqueda. */
  rows: PickerRow<T>[];
  /**
   * Lo que el nivel tiene abierto. `null` en la lista de espacios y tambien
   * cuando la cosa abierta ya no esta en la cache: el camino lo dice `hasPath`.
   */
  current: PickerNode<T> | null;
  /**
   * Si hay un nivel encima al que volver.
   *
   * Va aparte de `current` a proposito: un contenedor borrado o movido desde
   * otra pestana desaparece de la cache, y sin esto la hoja se quedaba sin
   * cabecera y sin flecha de vuelta.
   */
  hasPath: boolean;
  /** Volver un nivel. */
  onBack: () => void;
  /** Entrar en una fila. */
  onEnter: (row: PickerRow<T>) => void;
  /** Elegir una fila que no se abre. */
  onPick: (row: PickerRow<T>) => void;
  /**
   * Elegir el contenedor abierto, que es como se enlaza una carpeta o una lista
   * sin tener que subir a buscarla.
   */
  onPickCurrent?: () => void;
  backLabel: string;
  pickLabel: string;
  emptyLabel: string;
  /** Lo que va debajo del nombre: la ruta de un resultado o el tipo de la fila. */
  subtitleOf?: (row: PickerRow<T>) => string | undefined;
  /** Lo que va encima del camino: el buscador, cuando la hoja tiene uno. */
  above?: ReactNode;
  /** Un aviso entre el camino y la lista. */
  note?: ReactNode;
  /**
   * Si las filas se pintan en una lista con su propio scroll.
   *
   * Sin valor, si: la hoja es el unico que scrollea. Dentro de otra hoja, no:
   * alli el que scrollea es el panel que lo contiene, y dos listas verticales
   * anidadas se quedan con el mismo gesto y avisan en consola. Las filas son las
   * mismas en las dos ramas; lo unico que cambia es quien las desplaza.
   */
  scroll?: boolean;
}

/**
 * Un nivel de un selector: el camino de vuelta, lo que hay dentro y nada mas.
 *
 * Es la mitad que compartian la hoja de menciones y la del panel de vinculos: la
 * fila que se abre o se elige, el icono que se dibuja y el boton de volver. La
 * regla de que hay en cada nivel vive en `lib/pickers/entity-levels`; esto solo
 * la pinta, para que las dos hojas se lean igual sin ser la misma hoja.
 */
export function PickerLevelList<T extends PickerType>({
  rows,
  current,
  hasPath,
  onBack,
  onEnter,
  onPick,
  onPickCurrent,
  backLabel,
  pickLabel,
  emptyLabel,
  subtitleOf,
  above,
  note,
  scroll = true,
}: PickerLevelListProps<T>) {
  const theme = useTheme();

  const renderRow = (item: PickerRow<T>) => (
    <ListRow
      title={item.iconRef ? item.name : `${item.icon} ${item.name}`}
      subtitle={subtitleOf?.(item)}
      chevron={item.enters}
      onPress={() => (item.enters ? onEnter(item) : onPick(item))}
      leading={
        item.iconRef || item.colour ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: theme.spacing.sm }}>
            {item.iconRef ? <AppIcon icon={item.iconRef} size={20} /> : null}
            {item.colour ? (
              <View
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 4,
                  backgroundColor: colorOf(item.colour),
                }}
              />
            ) : null}
          </View>
        ) : undefined
      }
    />
  );

  return (
    <View style={{ gap: theme.spacing.sm, paddingBottom: theme.spacing.md }}>
      {above}

      {hasPath ? (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: theme.spacing.xs,
            minHeight: 44,
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={backLabel}
            onPress={() => onBack()}
            hitSlop={8}
            style={{ width: 36, height: 36, alignItems: "center", justifyContent: "center" }}
          >
            <Ionicons name="chevron-back" size={20} color={theme.colors.textMuted} />
          </Pressable>
          <AppText variant="bodyStrong" numberOfLines={1} style={{ flex: 1 }}>
            {current?.name ?? ""}
          </AppText>
          {onPickCurrent && current ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={pickLabel}
              onPress={onPickCurrent}
              style={{
                paddingHorizontal: theme.spacing.sm,
                height: 32,
                borderRadius: theme.radius.pill,
                justifyContent: "center",
                backgroundColor: theme.colors.accentSoft,
              }}
            >
              <AppText variant="caption" style={{ color: theme.colors.accentSoftText }}>
                {pickLabel}
              </AppText>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {note}

      {scroll ? (
        <FlatList
          data={rows}
          keyExtractor={(item: PickerRow<T>) => item.key}
          initialNumToRender={20}
          ListEmptyComponent={
            <AppText variant="caption" tone="subtle">
              {emptyLabel}
            </AppText>
          }
          renderItem={({ item }: { item: PickerRow<T> }) => renderRow(item)}
        />
      ) : rows.length === 0 ? (
        <AppText variant="caption" tone="subtle">
          {emptyLabel}
        </AppText>
      ) : (
        // Sin virtualizacion, y a proposito: dentro de otra hoja el scroll es
        // del panel que la contiene. Son pocas filas por nivel, y las que hay
        // se pintan todas en el mismo hueco que ocuparia la lista.
        <View style={{ gap: theme.spacing.xxs }}>
          {rows.map((item) => (
            <View key={item.key}>{renderRow(item)}</View>
          ))}
        </View>
      )}
    </View>
  );
}
