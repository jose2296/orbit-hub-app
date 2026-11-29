import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { LinkType } from "@orbit-hub/contracts";
import { describe, expect, it, vi } from "vitest";

import { dictionaries } from "@/lib/i18n/dictionaries";
import { linkBadgesFrom } from "@/lib/links/badges";
import { endKey } from "@/lib/links/panel";
import type { CachedLink } from "@/lib/links/record";
import type { LinkRecord } from "@/lib/links/records";

// `lib/links/badges` importa el almacen para su lector; aqui solo se prueba la
// regla pura y se miran los fuentes, asi que el almacen no hace falta. Sin este
// mock, importar el modulo arrastra Expo y su global `__DEV__`.
vi.mock("@/lib/offline", () => ({
  getLocalStoreReady: vi.fn(),
  subscribeToLocalStore: vi.fn(() => () => undefined),
}));

/**
 * Los tres remates del feature de vinculos, sin navegador.
 *
 * El selector se mira por su estructura —que el cromo sea el de la hoja de
 * guardar un enlace y que la variante en linea siga ahi—, la hoja de la tarea
 * por el modal que ya no monta, y el chip de la fila por el mapa compartido que
 * lo alimenta. Lo que no se puede probar aqui —un toque que atraviesa una capa,
 * un alto real— se comprobo en el navegador y se cuenta en el informe.
 */

const RAIZ = join(import.meta.dirname, "..");
const src = (ruta: string) => readFileSync(join(RAIZ, ruta), "utf8");
const sinComentarios = (texto: string): string =>
  texto.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

const TAREA = "item-1";

function record(
  type: LinkType,
  id: string,
  name: string,
): LinkRecord {
  return {
    type,
    id,
    name,
    emoji: null,
    icon: null,
    workspaceId: null,
    folderId: null,
    kind: null,
    listId: null,
    colour: null,
    route: "/",
  };
}

function link(
  id: string,
  other: { type: LinkType; id: string },
  over: Partial<CachedLink> = {},
): CachedLink {
  return {
    id,
    version: 1,
    deletedAt: null,
    fromType: "list_item",
    fromId: TAREA,
    toType: other.type,
    toId: other.id,
    origin: "manual",
    ...over,
  };
}

describe("el selector se viste como las demas hojas", () => {
  const hoja = sinComentarios(src("src/components/links/link-picker-sheet.tsx"));

  it("la cabecera lleva subtitulo, vuelta y la accion al pie", () => {
    // El cromo es el de `share-save-sheet`: el sitio actual bajo el titulo, la
    // vuelta en la cabecera y lo que confirma en el pie. Antes las tres cosas
    // vivian dentro de una fila del cuerpo, y la hoja parecia otra pantalla.
    expect(hoja).toContain("subtitle={picker.subtitle}");
    expect(hoja).toContain("onBack={picker.hasPath ? picker.back : undefined}");
    expect(hoja).toContain("onSave={picker.pickCurrent}");
    expect(hoja).toContain('saveLabel={t("links.pickThis")}');
    // La ilustracion de la cabecera, con el cuadro de 40 y el acento.
    expect(hoja).toContain("<PickerArtwork here={picker.here} />");
    expect(hoja).toContain("backgroundColor: theme.colors.accentSoft");
  });

  it("la pagina suma el mismo margen que la hoja de guardar un enlace", () => {
    expect(hoja).toContain(
      "gap: theme.spacing.md,\n          paddingHorizontal: theme.spacing.lg,",
    );
    expect(src("src/components/bookmarks/share-save-sheet.tsx")).toContain(
      "gap: theme.spacing.md, paddingHorizontal: theme.spacing.lg",
    );
  });

  it("el subtitulo es la ruta actual, y en la raiz lo dice", () => {
    expect(hoja).toContain('t("links.pickerRoot")');
    expect(hoja).toContain("linkPickerTrailIndex(records)");
    // El indice se construye una vez por lectura, no por tecla ni por fila.
    expect(hoja).not.toContain("linkPickerTrail(records");
    for (const idioma of [dictionaries.es, dictionaries.en]) {
      expect(idioma["links.pickerRoot"]).toBeTruthy();
    }
  });

  it("la variante en linea conserva su vuelta de nivel y su pastilla", () => {
    // Dentro de la hoja de una tarea no hay `Sheet` que ponga la vuelta, y esa
    // vuelta no es "cerrar el selector": es subir un nivel del arbol. La
    // pastilla de enlazar sigue ahi por el mismo motivo.
    expect(hoja).toContain('hasPath={chrome === "inline" && !picker.searching && picker.hasPath}');
    expect(hoja).toContain(
      'onPickCurrent={chrome === "inline" ? picker.pickCurrent : undefined}',
    );
    expect(hoja).toContain("<LinkPickerBodyOwned {...props} />");
  });

  it("no cambio lo que ofrece: niveles, busqueda, tipos y excluidos", () => {
    expect(hoja).toContain("linkPickerLevelRows(records, level, options)");
    expect(hoja).toContain("linkPickerSearchRows(records, options)");
    expect(hoja).toContain("types, exclude, query, linked");
    expect(hoja).toContain('testID="link-picker-search"');
  });
});

describe("borrar una tarea no abre un modal dentro de la hoja", () => {
  const hoja = sinComentarios(src("src/components/lists/item-edit-sheet.tsx"));

  it("la hoja ya no monta `ConfirmDialog`", () => {
    // Ni para la tarea ni para la etiqueta: un `Modal` dentro de otro no recibe
    // el toque, y es el mismo defecto que se arreglo en el panel de vinculos.
    expect(hoja).not.toContain("ConfirmDialog");
  });

  it("la pregunta es una pagina de la hoja, con su vuelta y su boton", () => {
    // La pagina, y no un cuadro al final de la pagina de editar: alli la
    // confirmacion nacia debajo del pie de la hoja y sus botones quedaban fuera
    // de la pantalla.
    expect(hoja).toContain('page === "delete"');
    expect(hoja).toContain('testID="item-delete-prompt"');
    expect(hoja).toContain('t("itemOptions.deleteTitle"');
    expect(hoja).toContain('t("itemOptions.deleteBody")');
    // El pie de Guardar no existe en la pagina de borrar: no hay nada que guardar.
    expect(hoja).toContain('onSave={page === "delete" ? undefined : confirmar}');
    // La vuelta de la cabecera ya lleva cualquier pagina que no sea "edit" a "edit".
    expect(hoja).toMatch(
      /onBack=\{page === "edit" \? undefined : \(\) => setPage\(page === "etiquetas" \? "tags" : "edit"\)\}/,
    );
  });

  it("sigue haciendo dos pasos y la misma accion", () => {
    const borrado = hoja.slice(hoja.indexOf('testID="item-delete"'));
    // El boton rojo abre la pagina; solo el confirmar de esa pagina borra.
    expect(borrado).toContain('onPress={() => setPage("delete")}');
    expect(borrado).toContain("void removeItem(item!)");
    expect(borrado).toContain("onDeleted?.()");
    // Y sigue cerrando la hoja, como antes.
    expect(borrado).toContain("onClose();");
  });

  it("la etiqueta tambien pregunta dentro de la hoja", () => {
    // Y la pregunta **sustituye al editor**: sumarla debajo dejaba los botones
    // bajo el pie, porque el editor entero —campos, color, borrar— es alto.
    const pagina = hoja.slice(
      hoja.indexOf('page === "etiquetas"'),
      hoja.indexOf("La pagina de borrar"),
    );
    expect(pagina).toContain("aBorrarTag === tag ? (");
    expect(pagina).toContain('testID="tag-delete-prompt"');
    expect(pagina).toContain("usosDe(tag)");
    expect(pagina).toContain("borrarEtiqueta(tag)");
  });
});

describe("el chip de la fila es uno y sale del mapa compartido", () => {
  it("elige el primero en el orden del panel", () => {
    // Una nota va antes que un enlace en `LINK_TYPES`, y el panel ordena por
    // ese orden: la fila tiene que ensenar el mismo primero que el panel.
    const enlaces = [
      link("l-enlace", { type: "bookmark", id: "b-1" }),
      link("l-nota", { type: "note", id: "n-1" }),
    ];
    const registros = new Map([
      [endKey({ type: "note", id: "n-1" }), record("note", "n-1", "Apuntes")],
      [endKey({ type: "bookmark", id: "b-1" }), record("bookmark", "b-1", "Un enlace")],
    ]);

    const badges = linkBadgesFrom(enlaces, registros);

    expect(badges.get(endKey({ type: "list_item", id: TAREA }))).toMatchObject({
      linkId: "l-nota",
      target: { type: "note", id: "n-1" },
      name: "Apuntes",
      emoji: "📝",
    });
  });

  it("una punta disponible gana a una que no esta en la cache", () => {
    const enlaces = [
      link("l-a", { type: "note", id: "a" }),
      link("l-b", { type: "note", id: "b" }),
    ];
    const registros = new Map([
      [endKey({ type: "note", id: "b" }), record("note", "b", "Si esta")],
    ]);

    const badge = linkBadgesFrom(enlaces, registros).get(
      endKey({ type: "list_item", id: TAREA }),
    );

    expect(badge?.linkId).toBe("l-b");
    expect(badge?.name).toBe("Si esta");
  });

  it("sin vinculos no hay chip que pintar", () => {
    expect(linkBadgesFrom([], new Map()).size).toBe(0);
    // Y una fila con lapida no es un vinculo.
    const borrado = link("l-borrado", { type: "note", id: "n" }, { deletedAt: "2026-01-01" });
    expect(linkBadgesFrom([borrado], new Map()).size).toBe(0);
  });

  it("el mapa se lee una vez por aviso y no una vez por fila", () => {
    const mapa = sinComentarios(src("src/lib/links/badges.ts"));

    expect((mapa.match(/listCached\('link'\)/g) ?? []).length).toBe(1);
    // La lectura completa de los siete tipos no se usa aqui.
    expect(mapa).not.toMatch(/readLinkRecords\(/);
    // Una sola suscripcion, la del modulo, no una por fila.
    expect((mapa.match(/subscribeToLocalStore\(/g) ?? []).length).toBe(1);
  });

  it("la fila pregunta por su id y no recorre la cache", () => {
    const fila = sinComentarios(src("src/components/lists/task-row.tsx"));

    expect(fila).toContain("useLinkBadge(item.id)");
    expect(fila).toContain("{link !== null ? (");
    expect(fila).not.toContain("listCached");
    expect(fila).not.toContain("readLinkRecords");
    const enlace = sinComentarios(src("src/hooks/use-link-badge.ts"));
    expect(enlace).toContain("useSyncExternalStore");
    expect(enlace).toContain("linkBadgesSnapshot");
  });

  it("un solo chip, y solo cuando hay algo que enlazar", () => {
    const fila = sinComentarios(src("src/components/lists/task-row.tsx"));
    const chip = fila.slice(fila.indexOf('testID={`item-link-'));
    // Un destino, no una lista de destinos.
    expect((chip.match(/item-link-/g) ?? []).length).toBe(1);
    expect(chip).toContain("link.emoji");
    expect(chip).toContain("link.name ?? t(\"mention.unavailable\")");
  });
});
