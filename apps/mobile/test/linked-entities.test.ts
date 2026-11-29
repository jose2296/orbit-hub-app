import type { Link, LinkOrigin, LinkType } from "@orbit-hub/contracts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import type { CachedEntity } from "../src/lib/offline/local-store";
import { sinComentarios } from "./menus-test-helpers";
import { canUnlink, chipActions, linkedRowsFor } from "../src/lib/links/panel";
import { linkFromRow } from "../src/lib/links/record";
import { linkPickerRows } from "../src/lib/links/picker";
import type { LinkRecord } from "../src/lib/links/records";

/**
 * El panel de vinculos, por la parte que se puede probar sin montar nada.
 *
 * La seccion es una vista: chips, un selector y una confirmacion. Lo que decide
 * que se ve y que se puede hacer con ello son funciones puras, y es donde estan
 * los fallos que importan: un vinculo que se pierde porque su otro extremo
 * todavia no llego a la cache, un vinculo que se dibuja dos veces, y el limite
 * mas importante del trabajo — un vinculo que viene de una mencion no se
 * desenlaza desde aqui, porque el chip sigue escrito en la nota y el proximo
 * guardado lo resucita.
 *
 * El resto son guards de fuente: el repo no tiene renderer, y lo que hay que
 * fijar de la seccion es que las cuatro pantallas la monten y que el desenlazar
 * pase por la regla y no por un `origin === "manual"` copiado en el JSX.
 */

const NOTA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const LISTA = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ITEM = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const COLECCION = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const BOOKMARK = "ffffffff-ffff-4fff-8fff-ffffffffffff";

function fila(over: Partial<Link>): Link {
  return {
    id: "e1000000-0000-4000-8000-000000000000",
    version: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    deletedAt: null,
    workspaceId: "f0000000-0000-4000-8000-000000000000",
    ownerId: null,
    fromType: "note",
    fromId: NOTA,
    toType: "list",
    toId: LISTA,
    origin: "manual",
    role: "editor",
    shared: false,
    ...over,
  };
}

function cached(payload: Record<string, unknown>, over: Partial<CachedEntity> = {}): CachedEntity {
  return {
    entity: "link",
    entityId: "e2000000-0000-4000-8000-000000000000",
    version: 1,
    updatedAt: "2026-01-01T00:00:00.000Z",
    deletedAt: null,
    payload: JSON.stringify(payload),
    pending: null,
    ...over,
  };
}

describe("linkedRowsFor", () => {
  const disponible = (...ends: Array<[LinkType, string]>) =>
    new Set(ends.map(([type, id]) => `${type}:${id.toLowerCase()}`));

  it("devuelve el otro extremo desde las dos puntas del vinculo", () => {
    const enlace = fila({
      fromType: "note",
      fromId: NOTA,
      toType: "list",
      toId: LISTA,
    });
    const conAmbas = disponible(["note", NOTA], ["list", LISTA]);

    expect(linkedRowsFor([enlace], { type: "note", id: NOTA }, conAmbas)).toEqual([
      {
        type: "list",
        rows: [
          {
            linkId: enlace.id,
            origin: "manual",
            target: { type: "list", id: LISTA },
            available: true,
          },
        ],
      },
    ]);

    expect(linkedRowsFor([enlace], { type: "list", id: LISTA }, conAmbas)).toEqual([
      {
        type: "note",
        rows: [
          {
            linkId: enlace.id,
            origin: "manual",
            target: { type: "note", id: NOTA },
            available: true,
          },
        ],
      },
    ]);
  });

  it("agrupa por tipo en el orden del contrato, no en el de llegada", () => {
    const aLista = fila({ id: "e1000000-0000-4000-8000-000000000001", toType: "list", toId: LISTA });
    const aBookmark = fila({
      id: "e1000000-0000-4000-8000-000000000002",
      toType: "bookmark",
      toId: BOOKMARK,
    });
    const aColeccion = fila({
      id: "e1000000-0000-4000-8000-000000000003",
      toType: "collection",
      toId: COLECCION,
    });
    const conocidos = disponible(
      ["note", NOTA],
      ["list", LISTA],
      ["bookmark", BOOKMARK],
      ["collection", COLECCION],
    );

    const grupos = linkedRowsFor(
      [aBookmark, aColeccion, aLista],
      { type: "note", id: NOTA },
      conocidos,
    );

    // `list` (2) va antes que `collection` (5) y que `bookmark` (6) en `LINK_TYPES`.
    expect(grupos.map((grupo) => grupo.type)).toEqual(["list", "collection", "bookmark"]);
  });

  it("descarta el vinculo que apunta a si mismo, escrito en mayusculas o no", () => {
    const propio = fila({
      fromType: "note",
      fromId: NOTA,
      toType: "note",
      toId: NOTA.toUpperCase(),
    });

    expect(
      linkedRowsFor([propio], { type: "note", id: NOTA }, disponible(["note", NOTA])),
    ).toEqual([]);
  });

  it("marca no disponible el otro extremo que la cache no tiene, y no lo esconde", () => {
    const enlace = fila({ toType: "collection", toId: COLECCION });

    const grupos = linkedRowsFor(
      [enlace],
      { type: "note", id: NOTA },
      disponible(["note", NOTA]),
    );

    expect(grupos).toEqual([
      {
        type: "collection",
        rows: [
          {
            linkId: enlace.id,
            origin: "manual",
            target: { type: "collection", id: COLECCION },
            available: false,
          },
        ],
      },
    ]);
  });

  it("deja caer la fila con lapida: un vinculo desenlazado no se pinta", () => {
    const borrado = fila({ deletedAt: "2026-01-02T00:00:00.000Z" });

    expect(
      linkedRowsFor([borrado], { type: "note", id: NOTA }, disponible(["list", LISTA])),
    ).toEqual([]);
  });

  it("no repite el mismo par cuando la cache trae dos filas del mismo vinculo", () => {
    const uno = fila({ id: "e1000000-0000-4000-8000-000000000011" });
    const otro = fila({ id: "e1000000-0000-4000-8000-000000000012" });

    const grupos = linkedRowsFor([uno, otro], { type: "note", id: NOTA }, disponible(["list", LISTA]));

    expect(grupos[0]?.rows).toHaveLength(1);
  });

  it("acumula varios destinos del mismo tipo en un solo grupo", () => {
    const aLista = fila({ id: "e1000000-0000-4000-8000-000000000021" });
    const aItem = fila({
      id: "e1000000-0000-4000-8000-000000000022",
      toType: "list_item",
      toId: ITEM,
    });

    const grupos = linkedRowsFor(
      [aLista, aItem],
      { type: "note", id: NOTA },
      disponible(["list", LISTA], ["list_item", ITEM]),
    );

    expect(grupos.map((grupo) => [grupo.type, grupo.rows.length])).toEqual([
      ["list", 1],
      ["list_item", 1],
    ]);
  });
});

describe("canUnlink", () => {
  it("solo un vinculo manual se puede desenlazar desde el panel", () => {
    expect(canUnlink("manual")).toBe(true);
    expect(canUnlink("mention")).toBe(false);
  });
});

describe("chipActions", () => {
  it("ofrece desenlazar solo cuando la fila se puede desenlazar", () => {
    // La pulsacion larga no existe para quien usa un lector de pantalla: sin una
    // accion en el arbol, ese chip no se puede desenlazar de ninguna manera. La
    // accion se ofrece exactamente donde `canUnlink` dice que se puede.
    expect(chipActions("manual", "Desenlazar")).toEqual([
      { name: "unlink", label: "Desenlazar" },
    ]);
    expect(chipActions("mention", "Desenlazar")).toEqual([]);
  });
});

describe("linkFromRow", () => {
  it("lee un create recien encolado, que no tiene espacio ni dueno todavia", () => {
    const enlace = linkFromRow(
      cached({
        id: "e2000000-0000-4000-8000-000000000000",
        fromType: "list_item",
        fromId: ITEM,
        toType: "collection",
        toId: COLECCION,
        origin: "manual",
      }),
    );

    expect(enlace).toMatchObject({
      fromType: "list_item",
      fromId: ITEM,
      toType: "collection",
      toId: COLECCION,
      origin: "manual",
      deletedAt: null,
    });
  });

  it("un origen ausente se lee manual, que es el default del contrato", () => {
    const enlace = linkFromRow(
      cached({ fromType: "note", fromId: NOTA, toType: "list", toId: LISTA }),
    );

    expect(enlace?.origin).toBe<LinkOrigin>("manual");
  });

  it("un payload con una punta que no es del contrato no es un vinculo", () => {
    expect(
      linkFromRow(cached({ fromType: "secret", fromId: NOTA, toType: "list", toId: LISTA })),
    ).toBeNull();
  });
});

describe("linkPickerRows", () => {
  function record(over: Partial<LinkRecord> & Pick<LinkRecord, "type" | "id">): LinkRecord {
    return {
      name: "Algo",
      emoji: null,
      icon: null,
      workspaceId: null,
      kind: null,
      listId: null,
      route: "/",
      ...over,
    };
  }

  const registros: LinkRecord[] = [
    record({ type: "note", id: NOTA, name: "Nota de viaje", route: `/note/${NOTA}` }),
    record({ type: "list", id: LISTA, name: "Compra", route: `/list/${LISTA}` }),
    record({ type: "list_item", id: ITEM, name: "Leche", route: `/list/${LISTA}` }),
    record({ type: "collection", id: COLECCION, name: "Recetas", route: `/collection/${COLECCION}` }),
    record({ type: "bookmark", id: BOOKMARK, name: "Un enlace", route: `/bookmark/${BOOKMARK}` }),
  ];

  it("solo ofrece los tipos pedidos", () => {
    const filas = linkPickerRows(registros, {
      types: ["collection", "bookmark"],
      exclude: { type: "note", id: NOTA },
      query: "",
    });

    expect(filas.map((fila) => fila.type)).toEqual(["collection", "bookmark"]);
  });

  it("no se ofrece a si mismo, ni siquiera con otro tipo", () => {
    const filas = linkPickerRows(registros, {
      types: undefined,
      exclude: { type: "list", id: LISTA },
      query: "",
    });
    // El contrato compara las dos puntas por el id y no por el tipo: la misma
    // cosa elegida como documento sigue siendo un vinculo que apunta a su origen.
    const mismoIdOtroTipo = linkPickerRows(
      [{ ...registros[1]!, type: "note", name: "Otra nota" }, ...registros],
      { types: undefined, exclude: { type: "note", id: LISTA }, query: "" },
    );

    expect(filas.some((fila) => fila.id === LISTA)).toBe(false);
    expect(mismoIdOtroTipo.some((fila) => fila.id === LISTA)).toBe(false);
  });

  it("no ofrece lo que ya esta enlazado", () => {
    const filas = linkPickerRows(registros, {
      types: undefined,
      exclude: null,
      query: "",
      linked: new Set([`list:${LISTA}`]),
    });

    expect(filas.some((fila) => fila.id === LISTA)).toBe(false);
  });

  it("busca por nombre sin importar mayusculas", () => {
    const filas = linkPickerRows(registros, {
      types: undefined,
      exclude: null,
      query: "LECHE",
    });

    expect(filas.map((fila) => fila.name)).toEqual(["Leche"]);
  });
});

describe("la seccion en las pantallas y la regla del desenlazar", () => {
  const raiz = join(__dirname, "..", "src");
  const leer = (ruta: string) => readFileSync(join(raiz, ruta), "utf8");

  /*
    Las seis superficies donde algo se enlaza. El tablero y la lista de cine
    entran: son pantallas propias (`/board/:id` redirige fuera de la lista, y el
    carrusel no es `list/[listId].tsx`), y sin ellas un vinculo a un tablero o a
    una lista de peliculas solo se veria desde el otro extremo.
  */
  const pantallas = [
    "app/(app)/note/[noteId].tsx",
    "app/(app)/list/[listId].tsx",
    "app/(app)/collection/[collectionId].tsx",
    "app/(app)/bookmark/[bookmarkId].tsx",
    "components/lists/item-edit-sheet.tsx",
    "app/(app)/board/[listId].tsx",
    "components/media/media-list-screen.tsx",
  ];

  /**
   * El montaje de la seccion en un fuente, **sin comentarios**, o `null`.
   *
   * Dos cosas que un `includes` no distingue: un montaje comentado no es un
   * montaje —el archivo puede explicar en prosa que ahi vivia la seccion— y el
   * `import` tampoco. Se corta el elemento desde su etiqueta hasta el `/>` para
   * poder preguntarle por sus props.
   */
  function montaje(ruta: string): string | null {
    const limpio = sinComentarios(leer(ruta));
    const desde = limpio.search(/<LinkedEntitiesSection\b/);
    if (desde < 0) return null;
    const hasta = limpio.indexOf("/>", desde);
    return hasta < 0 ? null : limpio.slice(desde, hasta + 2);
  }

  it("todas las superficies montan la seccion, no solo la importan", () => {
    const faltan = pantallas.filter((ruta) => !(montaje(ruta) ?? "").includes("entity="));

    expect(faltan).toEqual([]);
  });

  it("la nota, el tablero y la lista de cine la despliegan plegada", () => {
    // Son las tres pantallas que no scrollean: un panel abierto les quita el
    // sitio. Si alguien quita el `collapsible`, el panel vuelve a ser un pie
    // permanente y nada falla; esto lo hace fallar.
    const plegadas = [
      "app/(app)/note/[noteId].tsx",
      "app/(app)/board/[listId].tsx",
      "components/media/media-list-screen.tsx",
    ];

    const faltan = plegadas.filter((ruta) => !(montaje(ruta) ?? "").includes("collapsible"));

    expect(faltan).toEqual([]);
  });

  it("la seccion y las acciones pasan el desenlazar por `canUnlink`", () => {
    // La llamada y no la mencion: la seccion y las acciones tienen que
    // **invocarla**, no solo nombrarla en un comentario.
    expect(leer("components/links/linked-entities-section.tsx")).toContain("canUnlink(");
    expect(leer("lib/links/actions.ts")).toContain("canUnlink(");
  });

  it("la seccion marca lo que viene de una mencion", () => {
    expect(leer("components/links/linked-entities-section.tsx")).toContain("links.fromMention");
  });

  it("el chip cablea la accion de desenlazar en el arbol de accesibilidad", () => {
    // La decision pura (`chipActions`) no basta: si el chip no la pasa al
    // `Pressable` ni atiende la accion, es una funcion que nadie llama y el
    // lector de pantalla sigue sin poder desenlazar.
    //
    // Y se mira **el elemento del chip** y no el archivo entero: con el archivo,
    // un segundo chip sin cablear pasaba el guard porque las dos cadenas ya
    // estaban en otro sitio. Se corta desde el calculo de las acciones hasta el
    // cierre del `Pressable` que las usa.
    const fuente = sinComentarios(leer("components/links/linked-entities-section.tsx"));
    const desde = fuente.indexOf("const acciones = chipActions(");
    expect(desde, "el chip no calcula sus acciones").toBeGreaterThanOrEqual(0);

    const abre = fuente.indexOf("<Pressable", desde);
    const cierra = fuente.indexOf("</Pressable>", abre);
    expect(cierra, "el chip no cierra su Pressable").toBeGreaterThan(abre);

    const chip = fuente.slice(abre, cierra);
    // Que el bloque sea de verdad el chip y no otro `Pressable` cualquiera.
    expect(chip).toContain("link-chip-");
    expect(chip).toContain("accessibilityActions={acciones}");
    expect(chip).toContain('actionName === "unlink"');
  });
});
