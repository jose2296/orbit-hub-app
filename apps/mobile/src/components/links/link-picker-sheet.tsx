import type { LinkType } from "@orbit-hub/contracts";
import { useEffect, useMemo, useState } from "react";
import { FlatList, View } from "react-native";

import { AppIcon } from "@/components/ui/app-icon";
import { ListRow } from "@/components/ui/list-row";
import { Sheet } from "@/components/ui/sheet";
import { AppText } from "@/components/ui/text";
import { TextField } from "@/components/ui/text-field";
import { useTranslation } from "@/lib/i18n";
import { LINK_TYPE_KEY } from "@/lib/links/labels";
import type { LinkEnd } from "@/lib/links/panel";
import { linkPickerRows } from "@/lib/links/picker";
import {
  LINK_TYPE_EMOJI,
  readLinkRecords,
  type LinkRecord,
} from "@/lib/links/records";
import { subscribeToLocalStore } from "@/lib/offline";
import { useTheme } from "@/theme";

/**
 * El selector del panel: los siete tipos, buscables.
 *
 * ------------------------------------------------------------------
 * POR QUE NO ES LA HOJA DE MENCIONES
 * ------------------------------------------------------------------
 *
 * Porque una mencion y un vinculo no son lo mismo en los dos sentidos que
 * importan. La hoja del `@` devuelve un `MentionPick` con `type: MentionType`
 * —cinco tipos, los que el documento puede citar— y quien la usa escribe un chip
 * en la nota: ofrecer `list_item` o `collection` desde ahi insertaria un chip
 * que el parser rechaza, y la nota entera se volveria invalida.
 *
 * Asi que esta hoja lee **los mismos registros** y anade los dos que faltan. La
 * diferencia no es un segundo buscador con otro criterio: es el mismo arbol de
 * cosas de la app con dos tipos mas, y por eso las dos hojas no pueden dar
 * respuestas que se contradigan.
 */
export function LinkPickerSheet({
  visible,
  onClose,
  onPick,
  types,
  exclude,
  linked,
}: {
  visible: boolean;
  onClose: () => void;
  /** Lo que se eligio, listo para enlazar. */
  onPick: (end: LinkEnd) => void;
  /** Los tipos que esta pantalla ofrece. Sin valor, todos. */
  types?: readonly LinkType[];
  /** La entidad abierta, que no se ofrece a si misma. */
  exclude: LinkEnd;
  /** Las puntas que ya estan enlazadas y no se vuelven a ofrecer. */
  linked?: ReadonlySet<string>;
}) {
  const theme = useTheme();
  const t = useTranslation();
  const [records, setRecords] = useState<LinkRecord[]>([]);
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (!visible) {
      setQuery("");
      return;
    }
    let active = true;
    const load = async () => {
      const next = await readLinkRecords();
      if (active) setRecords(next);
    };
    void load();
    return () => {
      active = false;
    };
  }, [visible]);

  // La hoja sigue abierta mientras se escribe, y la cache puede cambiar debajo
  // (un nombre recien renombrado en otra pestana): se vuelve a leer.
  useEffect(() => {
    if (!visible) return;
    const unsubscribe = subscribeToLocalStore(() => {
      void readLinkRecords().then(setRecords);
    });
    return unsubscribe;
  }, [visible]);

  const rows = useMemo(
    () => linkPickerRows(records, { types, exclude, query, linked }),
    [records, types, exclude, query, linked],
  );

  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title={t("links.pickerTitle")}
      scrollable={false}
    >
      <View style={{ gap: theme.spacing.sm, paddingBottom: theme.spacing.md }}>
        <TextField
          testID="link-picker-search"
          value={query}
          onChangeText={setQuery}
          placeholder={t("links.searchPlaceholder")}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
        />

        <FlatList
          data={rows}
          keyExtractor={(item: LinkRecord) => `${item.type}:${item.id}`}
          initialNumToRender={20}
          ListEmptyComponent={
            <AppText variant="caption" tone="subtle">
              {t("links.pickerEmpty")}
            </AppText>
          }
          renderItem={({ item }: { item: LinkRecord }) => (
            <ListRow
              title={item.name}
              subtitle={t(LINK_TYPE_KEY[item.type])}
              onPress={() => onPick({ type: item.type, id: item.id })}
              leading={
                item.icon && item.icon.type === "vector" ? (
                  <AppIcon icon={item.icon} size={20} />
                ) : (
                  <AppText variant="body">
                    {item.emoji ?? LINK_TYPE_EMOJI[item.type]}
                  </AppText>
                )
              }
            />
          )}
        />
      </View>
    </Sheet>
  );
}
