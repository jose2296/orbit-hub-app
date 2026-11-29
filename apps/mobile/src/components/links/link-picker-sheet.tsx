import { Ionicons } from "@expo/vector-icons";
import type { LinkType } from "@orbit-hub/contracts";
import { useEffect, useMemo, useState } from "react";
import { View } from "react-native";

import { PickerLevelList } from "@/components/pickers/picker-level-list";
import { AppIcon } from "@/components/ui/app-icon";
import { Sheet } from "@/components/ui/sheet";
import { AppText } from "@/components/ui/text";
import { TextField } from "@/components/ui/text-field";
import { useTranslation } from "@/lib/i18n";
import { LINK_TYPE_KEY } from "@/lib/links/labels";
import type { LinkEnd } from "@/lib/links/panel";
import {
  linkPickerLevelRows,
  linkPickerOffers,
  linkPickerSearchRows,
  linkPickerTrailIndex,
} from "@/lib/links/picker";
import { readLinkRecords, type LinkRecord } from "@/lib/links/records";
import { subscribeToLocalStore } from "@/lib/offline";
import {
  levelOf,
  nodeAt,
  pickerHasPath,
  pickerIconText,
  type PickerLevel,
  type PickerNode,
  type PickerRow,
} from "@/lib/pickers/entity-levels";
import { useTheme } from "@/theme";

/**
 * El selector del panel: la cuenta entera, un nivel a la vez.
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
 * Asi que esta hoja lee **los mismos registros** y anade los dos que faltan. El
 * recorrido —espacios, carpetas, contenidos y tareas— si es el mismo, y vive en
 * `lib/pickers/entity-levels` y en `PickerLevelList`, compartido con el `@`.
 *
 * ------------------------------------------------------------------
 * LA BUSQUEDA SALE DEL NIVEL, A PROPOSITO
 * ------------------------------------------------------------------
 *
 * Escribir un nombre es decir "se como se llama, no donde esta". Filtrar solo el
 * nivel abierto contestaria "no hay nada" sobre algo que existe, y obligaria a
 * recorrer carpetas para comprobar una suposicion. Por eso, mientras hay texto,
 * los resultados salen de toda la cuenta y cada uno lleva su ruta debajo; al
 * borrarlo se vuelve al nivel donde se estaba.
 *
 * ------------------------------------------------------------------
 * DOS PIEZAS Y NO UNA: EL MODAL Y EL CUERPO
 * ------------------------------------------------------------------
 *
 * Este archivo se usa en dos sitios que no son el mismo: las pantallas que no
 * son hojas —nota, lista, coleccion, bookmark— y el panel de una tarea, que ya
 * vive dentro de una hoja. Un `Modal` dentro de otro `Modal` no funciona: en la
 * web el toque atraviesa el de arriba y navega la pantalla de atras, y en un
 * movil la ventana de encima se queda sin responder. Por eso lo que se comparte
 * es el **cuerpo** y no el modal: `LinkPickerSheet` lo envuelve para las
 * pantallas, y `LinkPickerBody` se pinta en linea donde ya hay una hoja.
 *
 * ------------------------------------------------------------------
 * EL CROMO ES EL DE LAS DEMAS HOJAS
 * ------------------------------------------------------------------
 *
 * La hoja del selector tenia su propia cabecera dentro del cuerpo —la flecha de
 * volver, el nombre del nivel y una pastilla "Enlazar esto"— mientras el resto
 * de las hojas de la app ponen esas tres cosas donde van: la vuelta a la
 * izquierda de la cabecera (`Sheet.onBack`), el sitio donde se esta debajo del
 * titulo (`Sheet.subtitle`) y la accion que confirma al pie (`Sheet.onSave`).
 * La referencia es `share-save-sheet`: mismo titulo con subtitulo, misma
 * ilustracion de 40 puntos, mismo pie. Comparar dos hojas y que una tenga el
 * boton de confirmar flotando entre las filas es lo que hacia que "enlazar"
 * pareciera otra pantalla.
 *
 * El cuerpo en linea conserva su cabecera de nivel: ahi no hay `Sheet` que la
 * ponga, y la vuelta que necesita no es "cerrar el selector" sino "subir un
 * nivel del arbol".
 */
export interface LinkPickerBodyProps {
  /**
   * Si el selector esta en uso. Sin esto, la busqueda y el camino se guardan de
   * una apertura para la siguiente, y el que vuelve a abrir no arranca en la
   * raiz.
   */
  active?: boolean;
  /** Lo que se eligio, listo para enlazar. */
  onPick: (end: LinkEnd) => void;
  /** Los tipos que esta pantalla ofrece. Sin valor, todos. */
  types?: readonly LinkType[];
  /** La entidad abierta, que no se ofrece a si misma. */
  exclude: LinkEnd;
  /** Las puntas que ya estan enlazadas y no se vuelven a ofrecer. */
  linked?: ReadonlySet<string>;
  /**
   * Si las filas llevan su propio scroll.
   *
   * En la hoja, si: el cuerpo del panel es el que scrollea. Dentro de la hoja de
   * una tarea, no: esa hoja ya tiene su `ScrollView`, y una lista que scrollea
   * dentro de otra deja dos gestos peleando por el mismo dedo.
   */
  scroll?: boolean;
  /**
   * Lo que la hoja ya leyo, para que el cuerpo no vuelva a leerlo.
   *
   * Solo lo pasa `LinkPickerSheet`: la cabecera del panel necesita el camino y
   * la cosa abierta para el subtitulo, y leer la cache dos veces para pintar una
   * sola hoja seria el doble de trabajo por el mismo resultado. Sin esto, el
   * cuerpo se lee su propio estado, que es lo que hace la variante en linea.
   */
  picker?: LinkPickerReads;
}

/** Lo que el selector tiene en las manos: la cache, el texto, el camino y las filas. */
interface LinkPickerReads {
  records: LinkRecord[];
  query: string;
  setQuery: (next: string) => void;
  path: PickerLevel[];
  searching: boolean;
  rows: PickerRow[];
  trails: ReadonlyMap<string, string>;
  /** El contenedor abierto, o `null` en la lista de espacios. */
  here: PickerNode | null;
  hasPath: boolean;
  back: () => void;
  enter: (row: PickerRow) => void;
  pick: (row: PickerRow) => void;
  /** Enlazar el contenedor abierto, cuando se puede. */
  pickCurrent: (() => void) | undefined;
  /** La ruta de donde se esta, para el subtitulo de la hoja. */
  subtitle: string;
}

/** Lee la cuenta, el texto y el camino. Compartido por la hoja y por el cuerpo. */
function useLinkPicker({
  active = true,
  onPick,
  types,
  exclude,
  linked,
}: LinkPickerBodyProps): LinkPickerReads {
  const t = useTranslation();
  const [records, setRecords] = useState<LinkRecord[]>([]);
  const [query, setQuery] = useState("");
  // El camino por el arbol. Vacio es la lista de espacios.
  const [path, setPath] = useState<PickerLevel[]>([]);

  useEffect(() => {
    if (!active) {
      setQuery("");
      setPath([]);
      return;
    }
    let activeRead = true;
    const load = async () => {
      const next = await readLinkRecords();
      if (activeRead) setRecords(next);
    };
    void load();
    return () => {
      activeRead = false;
    };
  }, [active]);

  // La hoja sigue abierta mientras se escribe, y la cache puede cambiar debajo
  // (un nombre recien renombrado en otra pestana): se vuelve a leer.
  useEffect(() => {
    if (!active) return;
    const unsubscribe = subscribeToLocalStore(() => {
      void readLinkRecords().then(setRecords);
    });
    return unsubscribe;
  }, [active]);

  const level: PickerLevel =
    path.length === 0 ? null : (path[path.length - 1] ?? null);
  const searching = query.trim().length > 0;
  const options = useMemo(
    () => ({ types, exclude, query, linked }),
    [types, exclude, query, linked],
  );

  // La busqueda se indexa una vez por consulta y cada fila trae ya su ruta: pedirla
  // al pintar recorria la cuenta entera por fila y por cada tecla.
  const searchRows = useMemo(
    () => (searching ? linkPickerSearchRows(records, options) : []),
    [records, options, searching],
  );
  const levelRows = useMemo(
    () => (searching ? [] : linkPickerLevelRows(records, level, options)),
    [records, level, options, searching],
  );
  const rows: PickerRow[] = searching ? searchRows : levelRows;
  const trails = useMemo(
    () => new Map(searchRows.map((row) => [row.key, row.trail])),
    [searchRows],
  );

  const here = useMemo(() => nodeAt(records, level), [records, level]);
  // Lo abierto se puede enlazar desde el pie, salvo que ya este enlazado o sea
  // la propia entidad: entonces el pie no existe.
  const pickableHere =
    here !== null && linkPickerOffers(here, options) ? here : null;
  const pickCurrent =
    pickableHere === null
      ? undefined
      : () => onPick({ type: pickableHere.type, id: pickableHere.id });

  // Donde se esta, en nombres. En la raiz no hay camino: se dice que se esta en
  // la cuenta y no una ruta vacia. El indice se construye una vez por lectura y
  // no una vez por tecla ni por fila.
  const trailOf = useMemo(() => linkPickerTrailIndex(records), [records]);
  const subtitle = useMemo(() => {
    if (here === null) return t("links.pickerRoot");
    const trail = trailOf(here);
    return [trail, here.name].filter((parte) => parte.length > 0).join(" › ");
  }, [here, t, trailOf]);

  return {
    records,
    query,
    setQuery,
    path,
    searching,
    rows,
    trails,
    here,
    hasPath: pickerHasPath(path),
    back: () => setPath((current) => current.slice(0, -1)),
    enter: (row) => {
      const next = levelOf(row);
      if (next !== null) setPath((current) => [...current, next]);
    },
    pick: (row) => onPick({ type: row.type, id: row.id }),
    pickCurrent,
    subtitle,
  };
}

/**
 * Lo que se ve del selector: buscador y filas.
 *
 * No dibuja fondo ni cabecera de hoja, porque quien lo monta ya tiene los suyos:
 * la hoja pone el titulo, el subtitulo, la vuelta y el pie. La variante en linea
 * pinta su propia vuelta de nivel, que es otra cosa. Ver la nota del principio.
 */
export function LinkPickerBody(props: LinkPickerBodyProps) {
  if (props.picker !== undefined) {
    return (
      <PickerRows
        picker={props.picker}
        scroll={props.scroll ?? true}
        chrome="sheet"
      />
    );
  }
  return <LinkPickerBodyOwned {...props} />;
}

/** El cuerpo con su propio estado, para la seccion que ya vive dentro de una hoja. */
function LinkPickerBodyOwned(props: LinkPickerBodyProps) {
  const picker = useLinkPicker(props);
  return (
    <PickerRows picker={picker} scroll={props.scroll ?? true} chrome="inline" />
  );
}

function PickerRows({
  picker,
  scroll,
  chrome,
}: {
  picker: LinkPickerReads;
  scroll: boolean;
  chrome: "sheet" | "inline";
}) {
  const t = useTranslation();

  return (
    <PickerLevelList
      scroll={scroll}
      rows={picker.rows}
      // Buscando, los resultados son de toda la cuenta y el nivel abierto no
      // dice donde estan: se manda la ruta en cada fila y no se pinta el camino.
      current={picker.searching ? null : picker.here}
      // En la hoja el camino va en el subtitulo y la vuelta en la cabecera; en
      // linea, la fila del nivel es la unica cabecera que hay.
      hasPath={chrome === "inline" && !picker.searching && picker.hasPath}
      onBack={picker.back}
      onEnter={picker.enter}
      onPick={picker.pick}
      onPickCurrent={chrome === "inline" ? picker.pickCurrent : undefined}
      backLabel={t("common.back")}
      pickLabel={t("links.pickThis")}
      emptyLabel={
        picker.searching ? t("links.pickerEmpty") : t("links.pickerNothingHere")
      }
      // Debajo del nombre: la ruta de un resultado o el tipo de la fila. El emoji
      // solo no le dice "Carpeta" a quien usa un lector de pantalla.
      subtitleOf={(row) =>
        picker.searching
          ? (picker.trails.get(row.key) ?? "")
          : t(LINK_TYPE_KEY[row.type])
      }
      above={
        <TextField
          testID="link-picker-search"
          value={picker.query}
          onChangeText={picker.setQuery}
          placeholder={t("links.searchPlaceholder")}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
        />
      }
      note={
        picker.searching ? (
          <AppText variant="caption" tone="subtle">
            {t("links.searchEverywhere")}
          </AppText>
        ) : null
      }
    />
  );
}

/**
 * El selector como hoja, para las pantallas que no son hojas.
 *
 * Aqui y no en cada pantalla porque son cuatro —nota, lista, coleccion,
 * bookmark— y cuatro copias del mismo `Sheet` son cuatro sitios donde arreglar
 * el mismo boton de cerrar.
 *
 * La cabecera y el pie se los pone la hoja, con el mismo contrato que la hoja de
 * guardar un bookmark: subtitulo con el sitio actual, vuelta a la izquierda y la
 * accion de confirmar al pie. El cuerpo solo pone el buscador y las filas.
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
  const picker = useLinkPicker({
    active: visible,
    onPick,
    types,
    exclude,
    linked,
  });

  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title={t("links.pickerTitle")}
      subtitle={picker.subtitle}
      artwork={<PickerArtwork here={picker.here} />}
      onBack={picker.hasPath ? picker.back : undefined}
      backLabel={t("common.back")}
      scrollable={false}
      // El pie solo existe cuando lo abierto se puede enlazar: un boton gris en
      // una hoja que no tiene nada que confirmar es decoracion.
      onSave={picker.pickCurrent}
      saveLabel={t("links.pickThis")}
    >
      <View
        style={{
          // El mismo hueco que la pagina de `ShareSaveSheet`: el cuerpo de la
          // hoja pone 18 y la pagina suma 16, y asi todas las hojas de la casa
          // alinean su contenido en el mismo sitio.
          gap: theme.spacing.md,
          paddingHorizontal: theme.spacing.lg,
        }}
      >
        <LinkPickerBody
          /*
            El cuerpo vive montado mientras la hoja se va: si se desmontara con
            `visible`, el panel se quedaria vacio en mitad de la salida. Quien
            lleva ese estado es la lectura de arriba, que ya nacio con
            `active: visible`.
          */
          picker={picker}
          onPick={onPick}
          exclude={exclude}
        />
      </View>
    </Sheet>
  );
}

/**
 * La ilustracion de la cabecera, como la de la hoja de guardar un enlace: un
 * cuadro de acento con lo que se esta mirando dentro. En la raiz no hay nada que
 * mirar, asi que va el dibujo del propio selector.
 */
function PickerArtwork({ here }: { here: PickerNode | null }) {
  const theme = useTheme();

  return (
    <View
      style={{
        width: 40,
        height: 40,
        borderRadius: theme.radius.md,
        backgroundColor: theme.colors.accentSoft,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      {here === null ? (
        <Ionicons
          name="link-outline"
          size={theme.iconSize.callout}
          color={theme.colors.accent}
        />
      ) : here.icon !== null ? (
        <AppIcon icon={here.icon} size={theme.iconSize.callout} />
      ) : (
        <AppText variant="bodyStrong" style={{ color: theme.colors.accent }}>
          {pickerIconText(here)}
        </AppText>
      )}
    </View>
  );
}
