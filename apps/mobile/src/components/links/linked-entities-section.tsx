import type { LinkType } from "@orbit-hub/contracts";
import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { useMemo, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import type { AccessibilityActionEvent } from "react-native";

import { AppIcon } from "@/components/ui/app-icon";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { AppText } from "@/components/ui/text";
import { useLinks } from "@/hooks/use-links";
import { useTranslation } from "@/lib/i18n";
import { CHIP_HINT_KEY, LINK_TYPE_KEY } from "@/lib/links/labels";
import {
  canUnlink,
  chipActions,
  chipHint,
  endKey,
  type LinkedRow,
  type LinkEnd,
} from "@/lib/links/panel";
import { LINK_TYPE_EMOJI, type LinkRecord } from "@/lib/links/records";
import { useTheme } from "@/theme";

import { LinkPickerBody, LinkPickerSheet } from "./link-picker-sheet";

/**
 * Lo que esta enlazado con una cosa, y lo que se puede hacer con ello.
 *
 * Una sola seccion para todas las superficies —nota, tarea, lista, tablero,
 * coleccion, bookmark—: cuatro copias del mismo panel son cuatro sitios donde
 * arreglar el mismo chip, y el primero que cambia es el que nadie mira.
 *
 * Tres reglas que no son de estilo:
 *
 * 1. **La seccion no desaparece.** Sin vinculos dice que no hay y ofrece el
 *    boton. Una seccion que solo existe cuando tiene algo es una seccion que
 *    nadie descubre.
 * 2. **Un vinculo a algo que no esta en la cache se pinta apagado y sigue
 *    estando.** Puede ser que el otro extremo todavia no haya llegado o que ya
 *    no exista; esconderlo convierte "espera" en "perdi el vinculo".
 * 3. **Lo que el texto reclama no se desenlaza.** Un vinculo de mencion tiene su
 *    fuente en el documento, y uno manual cuyo par tambien esta escrito ahi es el
 *    mismo par: borrar cualquiera de los dos desde aca deja la nota citando algo
 *    que el panel dice que no existe, y el proximo guardado lo resucita. El chip
 *    lo dice —con la clave de cada caso— y el camino es quitar el `@` del
 *    documento. La regla vive en `canUnlink`, y `unlinkLink` la vuelve a
 *    comprobar antes de escribir.
 *
 * ------------------------------------------------------------------
 * LA VARIANTE PLEGADA, Y POR QUE EXISTE
 * ------------------------------------------------------------------
 *
 * En una pagina que scrollea (nota, coleccion, bookmark, lista) el panel es
 * contenido y va entero. Pero una nota es un editor `flex: 1` con su propio
 * `ScrollView` y sin un hueco al final del texto, y un tablero o una lista de
 * cine ocupan la ventana entera con `scroll={false}`: en esas tres, un panel
 * siempre abierto es una fila que no se puede quitar de delante y que con el
 * teclado abierto cuesta alto. Con `collapsible` la seccion descansa en **una
 * sola linea** —"Vinculos · N" con su chevron— y se abre al tocarla.
 *
 * ------------------------------------------------------------------
 * DENTRO DE UNA HOJA NO SE ABRE NADA ENCIMA
 * ------------------------------------------------------------------
 *
 * El panel de una tarea vive dentro de `ItemEditSheet`, que ya es un `Sheet` y
 * por tanto un `Modal`. Un `Modal` dentro de otro no funciona: en la web el
 * toque atraviesa el de arriba y navega la pantalla de atras —se abria el
 * selector, se tocaba una fila y la pantalla cambiaba de sitio sin enlazar
 * nada—, y en un movil dos ventanas nativas apiladas dejan la de arriba sin
 * responder, que es lo que se ve como un cierre de la app. Lo mismo con la
 * confirmacion de desenlazar, que nunca llegaba a verse.
 *
 * Por eso `insideSheet`: cuando el panel vive dentro de una hoja, el selector
 * **sustituye el contenido de la seccion** con su vuelta y su titulo, y la
 * pregunta de desenlazar se contesta en una fila de la propia seccion. Fuera de
 * una hoja no cambia nada: sigue siendo la hoja del selector y el dialogo.
 */
export function LinkedEntitiesSection({
  entity,
  types,
  collapsible = false,
  insideSheet = false,
}: {
  entity: LinkEnd;
  /** Los tipos que el selector ofrece. Sin valor, los siete. */
  types?: readonly LinkType[];
  /** Descansa en una linea y se abre al tocarla. Ver la nota de arriba. */
  collapsible?: boolean;
  /**
   * La seccion ya vive dentro de un `Sheet`: el selector y la confirmacion se
   * pintan en linea en vez de abrir otro `Modal`. Ver la nota de arriba.
   */
  insideSheet?: boolean;
}) {
  const theme = useTheme();
  const t = useTranslation();
  const router = useRouter();
  const { groups, records, isLoading, link, unlink } = useLinks(entity);

  const [pickerOpen, setPickerOpen] = useState(false);
  const [aDesenlazar, setADesenlazar] = useState<{ linkId: string; name: string } | null>(
    null,
  );
  const [abierto, setAbierto] = useState(false);

  const total = groups.reduce((suma, grupo) => suma + grupo.rows.length, 0);
  // Lo que ya esta enlazado no se vuelve a ofrecer: el toque no escribiria nada.
  const enlazadas = useMemo(
    () =>
      new Set(groups.flatMap((grupo) => grupo.rows.map((fila) => endKey(fila.target)))),
    [groups],
  );

  const abrirSelector = () => setPickerOpen(true);
  const titulo = collapsible ? t("links.titleCount", { count: total }) : t("links.title");
  const cuerpoVisible = !collapsible || abierto;

  /*
    Dentro de una hoja, el selector **ocupa el sitio de la seccion** en lugar de
    abrirse encima. Ver la nota del principio: un modal dentro de otro modal no
    recibe el toque, y la fila que se toca acaba navegando la pantalla de atras.

    La vuelta se pinta aqui y no en `PickerLevelList` porque no es "subir un
    nivel del arbol": es cerrar el selector y volver a los chips. Confundir las
    dos flechas dejaria una cabecera con dos vueltas al mismo sitio.
  */
  if (insideSheet && pickerOpen) {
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
            gap: theme.spacing.xs,
          }}
        >
          <Pressable
            testID="links-picker-back"
            accessibilityRole="button"
            accessibilityLabel={t("common.back")}
            hitSlop={8}
            onPress={() => setPickerOpen(false)}
            style={{ paddingHorizontal: theme.spacing.xs }}
          >
            <Ionicons
              name="chevron-back"
              size={theme.iconSize.callout}
              color={theme.colors.textMuted}
            />
          </Pressable>
          <AppText variant="bodyStrong" accessibilityRole="header">
            {t("links.pickerTitle")}
          </AppText>
        </View>

        <LinkPickerBody
          /*
            Sin scroll propio: el que scrollea es la hoja que contiene la
            seccion, y dos listas verticales anidadas se pelean por el gesto.
          */
          scroll={false}
          exclude={entity}
          linked={enlazadas}
          types={types}
          onPick={(target) => {
            setPickerOpen(false);
            void link(target);
          }}
        />
      </View>
    );
  }

  const anadir = (
    <Button
      testID="links-add"
      label={total === 0 ? t("links.add") : t("links.addWithCount", { count: total })}
      variant="ghost"
      size="sm"
      icon="add"
      fullWidth={false}
      onPress={abrirSelector}
    />
  );

  const grupos = groups.map((grupo) => (
    <View key={grupo.type} style={{ gap: theme.spacing.xxs }}>
      <AppText variant="caption" tone="subtle">
        {t(LINK_TYPE_KEY[grupo.type])}
      </AppText>
      {/*
        Una linea por tipo y no un bloque que crece: el panel vive tambien
        debajo del editor de una nota, y una seccion que empuja el texto fuera
        de la pantalla es una seccion que se cierra. Los chips se recorren en
        horizontal.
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
          const desenlazable = canUnlink(fila);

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
  ));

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
        {collapsible ? (
          /*
            Plegada, el control es un **boton de divulgacion y no un encabezado**.

            El `accessibilityRole="header"` que lleva el titulo en la variante
            abierta aqui no se anuncia: React Native aplana los hijos de un
            `Pressable` en el nombre del boton, asi que un encabezado dentro de un
            boton es un rol que nadie oye. Lo que si se oye es el nombre —cuantos
            vinculos hay— y `accessibilityState.expanded`, que dice si esta
            abierto. El encabezado de verdad se queda donde si es un titulo de
            seccion: en la variante sin plegar.
          */
          <Pressable
            testID={`links-toggle-${entity.type}`}
            accessibilityRole="button"
            accessibilityLabel={t("links.titleA11y", { count: total })}
            accessibilityState={{ expanded: abierto }}
            onPress={() => setAbierto((valor) => !valor)}
            hitSlop={8}
            style={{
              flex: 1,
              flexDirection: "row",
              alignItems: "center",
              gap: theme.spacing.xs,
            }}
          >
            <AppText variant="bodyStrong">{titulo}</AppText>
            <Ionicons
              name={abierto ? "chevron-up" : "chevron-down"}
              size={theme.iconSize.callout}
              color={theme.colors.textMuted}
            />
          </Pressable>
        ) : (
          <>
            {/* Sin plegar si es un titulo de seccion, y se anuncia como tal. */}
            <AppText variant="bodyStrong" accessibilityRole="header">
              {t("links.title")}
            </AppText>
            {/*
              El contador va en el nombre accesible de este boton y no en un
              icono mudo: es la unica forma de que quien usa un lector de
              pantalla sepa cuantos vinculos hay sin recorrer los chips uno por
              uno.
            */}
            {total === 0 ? null : anadir}
          </>
        )}
      </View>

      {cuerpoVisible ? (
        <View style={{ gap: theme.spacing.sm }}>
          {collapsible && total > 0 ? (
            <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
              {anadir}
            </View>
          ) : null}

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
          ) : collapsible ? (
            /*
              Plegada y abierta sobre una pantalla que no scrollea (un tablero,
              un carrusel), la lista de grupos se lleva su propio scroll y un
              alto maximo: siete tipos abiertos empujarian las columnas o el
              carrusel fuera de la ventana, que es exactamente lo que la
              variante plegada viene a evitar.
            */
            <ScrollView
              style={{ maxHeight: EXPANDED_MAX_HEIGHT }}
              showsVerticalScrollIndicator={false}
            >
              {grupos}
            </ScrollView>
          ) : (
            grupos
          )}
        </View>
      ) : null}

      {/*
        El selector del panel, con sus siete tipos. No es la hoja de menciones:
        esa devuelve `MentionType` y escribe un chip, y ofrecerle una tarea o una
        coleccion insertaria en la nota un chip que el parser rechaza.

        **Y no se monta dentro de una hoja**: ahi el selector ya se pinto en
        linea, mas arriba, y un `Modal` apagado sigue siendo una ventana.
      */}
      {insideSheet ? null : (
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
      )}

      {/*
        Desenlazar pregunta, y solo borra la fila del vinculo. El texto dice las
        dos cosas que la persona necesita saber: que no borra nada de lo enlazado
        y que es reversible volviendo a enlazar.

        Dentro de una hoja la pregunta **no es un dialogo**: se contesta en una
        fila de la propia seccion. Un `ConfirmDialog` es otro `Modal`, y encima
        de la hoja no aparece —era una de las dos cosas que no se podian hacer
        desde el panel de una tarea—. Fuera de una hoja sigue siendo el dialogo
        de siempre.
      */}
      {insideSheet ? (
        aDesenlazar !== null ? (
          <View
            testID="link-unlink-prompt"
            style={{
              gap: theme.spacing.sm,
              padding: theme.spacing.md,
              borderWidth: 1,
              borderColor: theme.colors.border,
              borderRadius: theme.radius.md,
              backgroundColor: theme.colors.surfaceMuted,
            }}
          >
            <AppText variant="bodyStrong">
              {t("links.unlinkTitle", { name: aDesenlazar.name })}
            </AppText>
            <AppText variant="caption" tone="muted">
              {t("links.unlinkBody")}
            </AppText>
            <View style={{ flexDirection: "row", gap: theme.spacing.sm }}>
              <Button
                testID="link-unlink-cancel"
                label={t("common.cancel")}
                variant="secondary"
                size="sm"
                fullWidth={false}
                style={{ flex: 1 }}
                onPress={() => setADesenlazar(null)}
              />
              <Button
                testID="link-unlink-confirm"
                label={t("links.unlink")}
                variant="danger"
                size="sm"
                fullWidth={false}
                style={{ flex: 1 }}
                onPress={() => {
                  const pendiente = aDesenlazar;
                  setADesenlazar(null);
                  if (pendiente !== null) void unlink(pendiente.linkId);
                }}
              />
            </View>
          </View>
        ) : null
      ) : (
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
      )}
    </View>
  );
}

/**
 * El alto maximo del cuerpo abierto de la variante plegada.
 *
 * Es el unico tamano literal del panel y vive aqui, en un solo sitio, porque no
 * es un token de la escala: la escala es de espaciado y de radios, y esto es
 * "cuanto puede crecer algo antes de comerse la pantalla que tiene detras". 240
 * son unos cuatro grupos visibles, que es mas de lo que se abre a mirar de una
 * vez; el resto se recorre con el dedo dentro de la lista.
 */
const EXPANDED_MAX_HEIGHT = 240;

/**
 * La geometria del chip, literal y en un solo sitio.
 *
 * El alto no sale de `spacing` porque un chip no es un hueco: 34 es el alto de
 * un control pequeno de la app. El ancho maximo evita que un titulo largo se
 * coma la linea entera. La opacidad es el apagado de "no disponible": el mismo
 * tono que usa una fila deshabilitada, aplicado al chip entero.
 */
const CHIP_HEIGHT = 34;
const CHIP_MAX_WIDTH = 220;
const CHIP_DIM_OPACITY = 0.55;

/**
 * Un chip: el icono o emoji del destino, su nombre de ahora, y de donde viene.
 *
 * Mantener pulsado solo hace algo cuando el vinculo se puede desenlazar; en uno
 * de mencion, y en uno manual que el texto tambien escribe, el gesto no abre
 * nada, porque el par se quita del documento. La marca del `@` esta para que se
 * sepa sin intentarlo.
 *
 * Un chip "no disponible" **no esta deshabilitado**: no navega —no hay a donde—
 * pero se puede mantener pulsado para quitar el vinculo, y un control que se
 * anuncia como deshabilitado y contesta a una pulsacion larga es una etiqueta
 * que miente. El aviso de lo que hace el toque cambia con el estado.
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
  /*
    Lo que el chip puede decir sale de `chipHint`, que es la misma decision pura
    que el panel usa para ofrecer el desenlazar. El mensaje dice lo que hace
    **el toque**, que es lo que se acaba de anunciar —navegar o nada—, y el par
    mencionado tiene su propio aviso: la fila es manual, la persona la creo a
    mano, y decirle que "viene de una mención" seria contarle otra cosa de la que
    hizo. Un chip reclamado por el texto no navega ni se desenlaza desde aca: su
    vinculo se quita del documento, quitando el `@` de la nota.
  */
  const aviso = chipHint(row, disponible);
  const textoAviso = aviso === null ? undefined : t(CHIP_HINT_KEY[aviso]);
  const desdeElTexto = aviso === "mention" || aviso === "mentioned";
  const etiqueta = `${t(LINK_TYPE_KEY[row.target.type])}: ${name ?? t("mention.unavailable")}`;

  /*
    Y ademas del gesto, una **accion en el arbol**: la pulsacion larga no existe
    para quien usa un lector de pantalla, y sin esto ese chip no se puede
    desenlazar de ninguna manera. Sale de `chipActions`, que la ofrece donde
    `canUnlink` dice que se puede, asi que el limite del vinculo mencionado vale
    por las dos puertas.
  */
  const acciones = chipActions(row, t("links.unlink"));

  return (
    <Pressable
      testID={`link-chip-${row.target.type}-${row.target.id}`}
      accessibilityRole="button"
      accessibilityLabel={
        desdeElTexto && textoAviso !== undefined ? `${etiqueta}. ${textoAviso}` : etiqueta
      }
      accessibilityHint={textoAviso}
      accessibilityActions={acciones}
      onAccessibilityAction={(event: AccessibilityActionEvent) => {
        if (event.nativeEvent.actionName === "unlink") onUnlink?.();
      }}
      onPress={onPress}
      onLongPress={onUnlink}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: theme.spacing.xs,
        maxWidth: CHIP_MAX_WIDTH,
        height: CHIP_HEIGHT,
        paddingHorizontal: theme.spacing.sm,
        borderRadius: theme.radius.pill,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surfaceMuted,
        opacity: disponible ? (pressed ? 0.7 : 1) : CHIP_DIM_OPACITY,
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
      {desdeElTexto ? (
        <Ionicons name="at" size={12} color={theme.colors.textSubtle} />
      ) : null}
    </Pressable>
  );
}
