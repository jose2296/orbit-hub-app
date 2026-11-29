import type { LinkType } from "@orbit-hub/contracts";
import { useEffect, useMemo, useState } from "react";

import { PickerLevelList } from "@/components/pickers/picker-level-list";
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
} from "@/lib/links/picker";
import { readLinkRecords, type LinkRecord } from "@/lib/links/records";
import { subscribeToLocalStore } from "@/lib/offline";
import { levelOf, nodeAt, pickerHasPath, type PickerLevel, type PickerRow } from "@/lib/pickers/entity-levels";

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
}

/**
 * Lo que se ve del selector: buscador, camino, niveles y filas.
 *
 * No dibuja cabecera ni fondo, porque quien lo monta ya tiene los suyos: la
 * hoja pone el titulo y el boton de cerrar, y la seccion en linea pone la vuelta.
 */
export function LinkPickerBody({
  active = true,
  onPick,
  types,
  exclude,
  linked,
  scroll = true,
}: LinkPickerBodyProps) {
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

  const level: PickerLevel = path.length === 0 ? null : (path[path.length - 1] ?? null);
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
  // Lo abierto se puede enlazar desde la cabecera, salvo que ya este enlazado o
  // sea la propia entidad: entonces la cabecera solo lleva el nombre.
  const pickableHere =
    here !== null && linkPickerOffers(here, options) ? here : null;
  const pickCurrent =
    pickableHere === null
      ? undefined
      : () => onPick({ type: pickableHere.type, id: pickableHere.id });

  const enter = (row: PickerRow) => {
    const next = levelOf(row);
    if (next !== null) setPath((current) => [...current, next]);
  };
  const up = () => setPath((current) => current.slice(0, -1));
  const pick = (row: PickerRow) => onPick({ type: row.type, id: row.id });

  return (
    <PickerLevelList
      scroll={scroll}
      rows={rows}
      // Buscando, los resultados son de toda la cuenta y el nivel abierto no
      // dice donde estan: se manda la ruta en cada fila y no se pinta el camino.
      current={searching ? null : here}
      hasPath={!searching && pickerHasPath(path)}
      onBack={up}
      onEnter={enter}
      onPick={pick}
      onPickCurrent={pickCurrent}
      backLabel={t("common.back")}
      pickLabel={t("links.pickThis")}
      emptyLabel={searching ? t("links.pickerEmpty") : t("links.pickerNothingHere")}
      // Debajo del nombre: la ruta de un resultado o el tipo de la fila. El emoji
      // solo no le dice "Carpeta" a quien usa un lector de pantalla.
      subtitleOf={(row) =>
        searching ? (trails.get(row.key) ?? "") : t(LINK_TYPE_KEY[row.type])
      }
      above={
        <TextField
          testID="link-picker-search"
          value={query}
          onChangeText={setQuery}
          placeholder={t("links.searchPlaceholder")}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
        />
      }
      note={
        searching ? (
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
  const t = useTranslation();

  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title={t("links.pickerTitle")}
      scrollable={false}
    >
      <LinkPickerBody
        // El cuerpo vive montado mientras la hoja se va: si se desmontara con
        // `visible`, el panel se quedaria vacio en mitad de la salida.
        active={visible}
        onPick={onPick}
        types={types}
        exclude={exclude}
        linked={linked}
      />
    </Sheet>
  );
}
