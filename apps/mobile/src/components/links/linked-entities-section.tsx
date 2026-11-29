import type { LinkType } from "@orbit-hub/contracts";
import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { useMemo, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { AppIcon } from "@/components/ui/app-icon";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { AppText } from "@/components/ui/text";
import { useLinks } from "@/hooks/use-links";
import { useTranslation } from "@/lib/i18n";
import { LINK_TYPE_KEY } from "@/lib/links/labels";
import { canUnlink, endKey, type LinkedRow, type LinkEnd } from "@/lib/links/panel";
import { LINK_TYPE_EMOJI, type LinkRecord } from "@/lib/links/records";
import { useTheme } from "@/theme";

import { LinkPickerSheet } from "./link-picker-sheet";

/**
 * Lo que esta enlazado con una cosa, y lo que se puede hacer con ello.
 *
 * Una sola seccion para las cuatro superficies —nota, tarea, coleccion y
 * bookmark—: cuatro copias del mismo panel son cuatro sitios donde arreglar el
 * mismo chip, y el primero que cambia es el que nadie mira.
 *
 * Tres reglas que no son de estilo:
 *
 * 1. **La seccion no desaparece.** Sin vinculos dice que no hay y ofrece el
 *    boton. Una seccion que solo existe cuando tiene algo es una seccion que
 *    nadie descubre.
 * 2. **Un vinculo a algo que no esta en la cache se pinta apagado y sigue
 *    estando.** Puede ser que el otro extremo todavia no haya llegado o que ya
 *    no exista; esconderlo convierte "espera" en "perdi el vinculo".
 * 3. **Lo que viene de una mencion no se desenlaza.** Su fuente es el texto de
 *    la nota; borrar la fila aca la resucita en el proximo guardado. El chip lo
 *    dice, y el camino es quitar el `@` del documento. La regla vive en
 *    `canUnlink`, y `unlinkLink` la vuelve a comprobar antes de escribir.
 */
export function LinkedEntitiesSection({
  entity,
  types,
}: {
  entity: LinkEnd;
  /** Los tipos que el selector ofrece. Sin valor, los siete. */
  types?: readonly LinkType[];
}) {
  const theme = useTheme();
  const t = useTranslation();
  const router = useRouter();
  const { groups, records, isLoading, link, unlink } = useLinks(entity);

  const [pickerOpen, setPickerOpen] = useState(false);
  const [aDesenlazar, setADesenlazar] = useState<{ linkId: string; name: string } | null>(
    null,
  );

  const total = groups.reduce((suma, grupo) => suma + grupo.rows.length, 0);
  // Lo que ya esta enlazado no se vuelve a ofrecer: el toque no escribiria nada.
  const enlazadas = useMemo(
    () =>
      new Set(groups.flatMap((grupo) => grupo.rows.map((fila) => endKey(fila.target)))),
    [groups],
  );

  const abrirSelector = () => setPickerOpen(true);

  return (
    <View
      testID={`links-section-${entity.type}`}
      style={{
        gap: theme.spacing.sm,
        paddingTop: theme.spacing.md,
        paddingBottom: theme.spacing.sm,
      }}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: theme.spacing.sm,
        }}
      >
        <AppText variant="bodyStrong">{t("links.title")}</AppText>
        {/*
          El contador va en el nombre accesible de este boton y no en un icono
          mudo: es la unica forma de que quien usa un lector de pantalla sepa
          cuantos vinculos hay sin recorrer los chips uno por uno.
        */}
        <Button
          testID="links-add"
          label={
            total === 0 ? t("links.add") : t("links.addWithCount", { count: total })
          }
          variant="ghost"
          size="sm"
          icon="add"
          fullWidth={false}
          onPress={abrirSelector}
        />
      </View>

      {isLoading ? null : total === 0 ? (
        <View style={{ gap: theme.spacing.xs }}>
          <AppText variant="caption" tone="subtle">
            {t("links.empty")}
          </AppText>
          <Button
            testID="links-add-empty"
            label={t("links.add")}
            variant="secondary"
            size="sm"
            icon="add"
            fullWidth={false}
            onPress={abrirSelector}
          />
        </View>
      ) : (
        groups.map((grupo) => (
          <View key={grupo.type} style={{ gap: theme.spacing.xxs }}>
            <AppText variant="caption" tone="subtle">
              {t(LINK_TYPE_KEY[grupo.type])}
            </AppText>
            {/*
              Una linea por tipo y no un bloque que crece: el panel vive tambien
              debajo del editor de una nota, y una seccion que empuja el texto
              fuera de la pantalla es una seccion que se cierra. Los chips se
              recorren en horizontal.
            */}
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{
                gap: theme.spacing.xs,
                paddingRight: theme.spacing.md,
              }}
            >
              {grupo.rows.map((fila) => {
                const record = records.get(endKey(fila.target)) ?? null;
                const name = record?.name ?? null;
                const desenlazable = canUnlink(fila.origin);

                return (
                  <LinkChip
                    key={fila.linkId}
                    row={fila}
                    record={record}
                    name={name}
                    onPress={() => {
                      if (record !== null) router.push(record.route);
                    }}
                    onUnlink={
                      desenlazable
                        ? () =>
                            setADesenlazar({
                              linkId: fila.linkId,
                              name: name ?? t("mention.unavailable"),
                            })
                        : undefined
                    }
                  />
                );
              })}
            </ScrollView>
          </View>
        ))
      )}

      {/*
        El selector del panel, con sus siete tipos. No es la hoja de menciones:
        esa devuelve `MentionType` y escribe un chip, y ofrecerle una tarea o una
        coleccion insertaria en la nota un chip que el parser rechaza.
      */}
      <LinkPickerSheet
        visible={pickerOpen}
        onClose={() => setPickerOpen(false)}
        exclude={entity}
        linked={enlazadas}
        types={types}
        onPick={(target) => {
          setPickerOpen(false);
          void link(target);
        }}
      />

      {/*
        Desenlazar pregunta, y solo borra la fila del vinculo. El texto dice las
        dos cosas que la persona necesita saber: que no borra nada de lo enlazado
        y que es reversible volviendo a enlazar.
      */}
      <ConfirmDialog
        visible={aDesenlazar !== null}
        title={t("links.unlinkTitle", { name: aDesenlazar?.name ?? "" })}
        body={t("links.unlinkBody")}
        confirmLabel={t("links.unlink")}
        cancelLabel={t("common.cancel")}
        destructive
        onConfirm={() => {
          const pendiente = aDesenlazar;
          setADesenlazar(null);
          if (pendiente !== null) void unlink(pendiente.linkId);
        }}
        onCancel={() => setADesenlazar(null)}
      />
    </View>
  );
}

/**
 * Un chip: el icono o emoji del destino, su nombre de ahora, y de donde viene.
 *
 * Mantener pulsado solo hace algo cuando el vinculo es manual; en uno que viene
 * de una mencion el gesto no abre nada, porque no hay nada que abrir. La marca
 * del `@` esta para que se sepa sin intentarlo.
 */
function LinkChip({
  row,
  record,
  name,
  onPress,
  onUnlink,
}: {
  row: LinkedRow;
  record: LinkRecord | null;
  /** El nombre resuelto, o `null` cuando el otro extremo no esta en la cache. */
  name: string | null;
  onPress: () => void;
  onUnlink?: () => void;
}) {
  const theme = useTheme();
  const t = useTranslation();
  const disponible = row.available && name !== null;
  const deMencion = row.origin === "mention";
  const etiqueta = `${t(LINK_TYPE_KEY[row.target.type])}: ${name ?? t("mention.unavailable")}`;

  return (
    <Pressable
      testID={`link-chip-${row.target.type}-${row.target.id}`}
      accessibilityRole="button"
      accessibilityLabel={deMencion ? `${etiqueta}. ${t("links.fromMention")}` : etiqueta}
      accessibilityState={{ disabled: !disponible }}
      accessibilityHint={
        onUnlink !== undefined
          ? t("links.unlink")
          : deMencion
            ? t("links.fromMention")
            : undefined
      }
      onPress={onPress}
      onLongPress={onUnlink}
      // Un chip apagado no navega pero si se puede mantener pulsado: un vinculo
      // a algo que ya no esta sigue siendo un vinculo que se puede quitar.
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: theme.spacing.xs,
        maxWidth: 220,
        height: 34,
        paddingHorizontal: theme.spacing.sm,
        borderRadius: theme.radius.pill,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surfaceMuted,
        opacity: disponible ? (pressed ? 0.7 : 1) : 0.55,
      })}
    >
      {record !== null && record.icon !== null && record.icon.type === "vector" ? (
        <AppIcon icon={record.icon} size={16} />
      ) : (
        <AppText variant="caption">
          {record?.emoji ?? LINK_TYPE_EMOJI[row.target.type]}
        </AppText>
      )}
      <AppText
        variant="caption"
        tone={disponible ? "default" : "muted"}
        numberOfLines={1}
        style={{ flexShrink: 1 }}
      >
        {name ?? t("mention.unavailable")}
      </AppText>
      {deMencion ? (
        <Ionicons name="at" size={12} color={theme.colors.textSubtle} />
      ) : null}
    </Pressable>
  );
}
