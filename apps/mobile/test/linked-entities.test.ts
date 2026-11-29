import type { Link, LinkOrigin, LinkType } from "@orbit-hub/contracts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import type { CachedEntity } from "../src/lib/offline/local-store";
import { sinComentarios } from "./menus-test-helpers";
import {
  canUnlink,
  chipActions,
  chipHint,
  linkedRowsFor,
  mentionedTargets,
  endKey,
  type LinkedRow,
  type LinkEnd,
} from "../src/lib/links/panel";
import { linkFromRow } from "../src/lib/links/record";
import { linkPickerRows } from "../src/lib/links/picker";
import { CHIP_HINT_KEY } from "../src/lib/links/labels";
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

/** Las puntas que la cache tiene, en la forma en que las arma el panel. */
function disponible(...ends: Array<[LinkType, string]>): Set<string> {
  return new Set(ends.map(([type, id]) => `${type}:${id.toLowerCase()}`));
}

describe("linkedRowsFor", () => {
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
            mentioned: false,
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
            mentioned: false,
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
            mentioned: false,
          },
        ],
      },
    ]);
  });

  it("lleva en la fila si el texto tambien menciona el par", () => {
    const enlace = fila({});

    const grupos = linkedRowsFor(
      [enlace],
      { type: "note", id: NOTA },
      disponible(["list", LISTA]),
      new Set([endKey({ type: "list", id: LISTA })]),
    );

    expect(grupos[0]?.rows[0]?.mentioned).toBe(true);
  });

  it("deja caer la fila con lapida: un vinculo desenlazado no se pinta", () => {    const borrado = fila({ deletedAt: "2026-01-02T00:00:00.000Z" });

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

const NOTA2 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

/** Un chip de mencion, con la forma que valida `mentionsOf`. */
function mencion(type: string, id: string): string {
  return `<p><mention text="x" indicator="@" type="${type}" id="${id}">x</mention></p>`;
}

/**
 * Una fila del panel tal como la produce la lectura, no escrita a mano.
 *
 * `canUnlink` y `chipActions` leen `origin` y `mentioned`, y un objeto literal
 * con las dos claves le serviria igual a una version que hubiera vuelto a tomar
 * un origen suelto: hay que pasar por los mismos pasos que el panel —el
 * documento, sus menciones, y de ahi la fila— para que una regla revertida se
 * note. `document` es el texto de la nota que se esta mirando, o `null` cuando
 * esa nota no esta en la cache.
 */
function filaDelPanel(origin: LinkOrigin, document: string | null): LinkedRow {
  const lado: LinkEnd = { type: "note", id: NOTA };
  const enlace = fila({ origin });
  const mencionados =
    document === null
      ? new Set<string>()
      : mentionedTargets([enlace], lado, new Map([[endKey(lado), document]]));

  const row = linkedRowsFor(
    [enlace],
    lado,
    disponible(["note", NOTA], ["list", LISTA]),
    mencionados,
  )[0]?.rows[0];

  if (row === undefined) throw new Error("el fixture tenia que producir una fila del panel");
  return row;
}

const SIN_MENCION = "<p>Solo texto, sin chips</p>";

describe("canUnlink", () => {
  it("solo un vinculo manual se puede desenlazar desde el panel", () => {
    expect(canUnlink(filaDelPanel("manual", SIN_MENCION))).toBe(true);
    expect(canUnlink(filaDelPanel("mention", SIN_MENCION))).toBe(false);
  });

  it("tampoco se desenlaza un manual cuyo par esta escrito en el documento", () => {
    // El caso que se rompia: la nota enlaza la lista a mano y ademas la menciona
    // con un `@`. Desenlazar desde el panel apagaba el vinculo —la lapida del
    // manual gana en la reconciliacion— pero el chip seguia en el texto, asi que
    // el panel y la nota decian cosas distintas del mismo par.
    //
    // Las dos mitades cuentan: sin la de `false`, revertir la regla a "solo
    // manual" no se nota; sin la de `true`, una regla que nunca desenlaza pasa.
    expect(canUnlink(filaDelPanel("manual", mencion("list", LISTA)))).toBe(false);
    expect(canUnlink(filaDelPanel("manual", SIN_MENCION))).toBe(true);
  });

  it("vuelve a permitirlo cuando el `@` desaparece del documento", () => {
    // El mismo par, el mismo origen y la misma cache: lo unico que cambia es el
    // texto. Si la fila se armara a mano con `{ mentioned }`, esto no probaria
    // que la regla sigue al documento.
    expect(canUnlink(filaDelPanel("manual", mencion("list", LISTA)))).toBe(false);
    expect(canUnlink(filaDelPanel("manual", SIN_MENCION))).toBe(true);
    // Y una nota que no esta en la cache no reclama nada: falla cerrado.
    expect(canUnlink(filaDelPanel("manual", null))).toBe(true);
  });
});

describe("chipActions", () => {
  it("ofrece desenlazar solo cuando la fila se puede desenlazar", () => {
    // La pulsacion larga no existe para quien usa un lector de pantalla: sin una
    // accion en el arbol, ese chip no se puede desenlazar de ninguna manera. La
    // accion se ofrece exactamente donde `canUnlink` dice que se puede.
    expect(chipActions(filaDelPanel("manual", SIN_MENCION), "Desenlazar")).toEqual([
      { name: "unlink", label: "Desenlazar" },
    ]);
    expect(chipActions(filaDelPanel("mention", SIN_MENCION), "Desenlazar")).toEqual([]);
  });

  it("no ofrece desenlazar un manual que el texto tambien menciona", () => {
    // Sin esto, el lector de pantalla tenia una puerta que el gesto ya no abre:
    // la accion borraba un vinculo que el panel dice que es del texto. Y la otra
    // mitad fija que la accion existe donde tiene que existir: una version que
    // devolviera siempre `[]` pasaria solo la mitad.
    expect(chipActions(filaDelPanel("manual", mencion("list", LISTA)), "Desenlazar")).toEqual([]);
    expect(chipActions(filaDelPanel("manual", SIN_MENCION), "Desenlazar")).toEqual([
      { name: "unlink", label: "Desenlazar" },
    ]);
  });
});

describe("chipHint", () => {
  it("el manual mencionado usa su propio aviso y no el de la mencion", () => {
    expect(chipHint({ origin: "manual", mentioned: true }, true)).toBe("mentioned");
    expect(chipHint({ origin: "manual", mentioned: true }, false)).toBe("mentioned");
    expect(CHIP_HINT_KEY.mentioned).toBe("links.alsoMentioned");
    expect(CHIP_HINT_KEY.mentioned).not.toBe(CHIP_HINT_KEY.mention);
  });

  it("mantiene los avisos que ya habia", () => {
    expect(chipHint({ origin: "mention", mentioned: true }, true)).toBe("mention");
    expect(chipHint({ origin: "manual", mentioned: false }, true)).toBe("open");
    expect(chipHint({ origin: "manual", mentioned: false }, false)).toBe("unlink");
  });
});

describe("mentionedTargets", () => {
  it("marca el destino que el documento de la nota menciona", () => {
    const documentos = new Map([[endKey({ type: "note", id: NOTA }), mencion("list", LISTA)]]);

    expect(mentionedTargets([fila({})], { type: "note", id: NOTA }, documentos)).toEqual(
      new Set([endKey({ type: "list", id: LISTA })]),
    );
  });

  it("marca el par cuando lo menciona la otra nota y no la que se mira", () => {
    const enlace = fila({ fromType: "note", fromId: NOTA, toType: "note", toId: NOTA2 });
    const documentos = new Map([[endKey({ type: "note", id: NOTA2 }), mencion("note", NOTA)]]);

    expect(mentionedTargets([enlace], { type: "note", id: NOTA }, documentos)).toEqual(
      new Set([endKey({ type: "note", id: NOTA2 })]),
    );
  });

  it("no marca nada cuando el documento no esta en la cache", () => {
    // Leer un documento que no se tiene no puede inventar una mencion: sin nota
    // en la cache, el vínculo se comporta como antes.
    expect(mentionedTargets([fila({})], { type: "note", id: NOTA }, new Map())).toEqual(new Set());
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
      folderId: null,
      kind: null,
      listId: null,
      colour: null,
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

  it("la seccion distingue una mencion de un manual que el texto tambien escribe", () => {
    // El aviso del par mencionado tiene su propia clave: reusar la de la
    // mencion le contaria a la persona que el enlace "viene de una mención"
    // cuando lo creo a mano. La seccion lo resuelve con `chipHint`, y el mapa
    // de claves vive en `labels.ts` con el resto de las etiquetas del panel.
    const seccion = leer("components/links/linked-entities-section.tsx");
    expect(seccion).toContain("chipHint(");
    expect(seccion).toContain("CHIP_HINT_KEY[");
    expect(leer("lib/links/labels.ts")).toContain("links.alsoMentioned");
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

  /*
    Un `Modal` dentro de otro `Modal` no funciona: en la web el toque atraviesa
    el de arriba y navega la pantalla de atras —se elegia una fila y no se
    enlazaba nada—, y en un movil la ventana de encima se queda sin responder.
    El panel de una tarea vive dentro de `ItemEditSheet`, que ya es una hoja, y
    por eso la seccion tiene dos caminos: el modal para las pantallas, y el
    cuerpo en linea para dentro de una hoja.

    Los guards miran la estructura, no una palabra: si alguien desenvuelve la
    rama y deja los dos montajes seguidos, el selector vuelve a abrir un `Modal`
    sobre otro y nada falla hasta que una persona lo toca.
  */
  it("con `insideSheet` la seccion pinta el cuerpo en linea y no la hoja", () => {
    const seccion = sinComentarios(leer("components/links/linked-entities-section.tsx"));

    expect(seccion).toContain("insideSheet?: boolean");

    const rama = seccion.slice(
      seccion.indexOf("if (insideSheet && pickerOpen)"),
      seccion.indexOf("<LinkPickerSheet"),
    );
    expect(rama, "no hay rama en linea para dentro de una hoja").toContain(
      "<LinkPickerBody",
    );
    // Sin scroll propio: el que scrollea es la hoja que la contiene.
    expect(rama).toContain("scroll={false}");

    const hoja = seccion.indexOf("<LinkPickerSheet");
    expect(hoja).toBeGreaterThanOrEqual(0);
    const antesDeLaHoja = seccion.slice(Math.max(0, hoja - 400), hoja);
    expect(antesDeLaHoja, "la hoja se monta fuera de la rama negativa").toContain(
      "{insideSheet ? null : (",
    );
  });

  it("con `insideSheet` el desenlazar se confirma en la seccion y no en un dialogo", () => {
    const seccion = sinComentarios(leer("components/links/linked-entities-section.tsx"));

    expect(seccion).toContain('testID="link-unlink-prompt"');
    expect(seccion).toContain('testID="link-unlink-confirm"');
    expect(seccion).toContain('testID="link-unlink-cancel"');

    const dialogo = seccion.indexOf("<ConfirmDialog");
    expect(dialogo, "la seccion ya no monta la pregunta del dialogo").toBeGreaterThanOrEqual(0);
    // La rama se abre antes del dialogo y su `else` tambien: asi el dialogo
    // queda del lado de "no hay hoja", y desmontar la rama lo deja suelto.
    const abreRama = seccion.lastIndexOf("insideSheet ? (", dialogo);
    expect(abreRama, "el dialogo no cuelga de la rama de `insideSheet`").toBeGreaterThanOrEqual(0);
    expect(seccion.slice(abreRama, dialogo)).toContain(") : (");
  });

  it("el panel de la tarea le dice a la seccion que vive dentro de una hoja", () => {
    expect(montaje("components/lists/item-edit-sheet.tsx")).toContain("insideSheet");
  });

  it("el selector separa el cuerpo del modal", () => {
    // Lo que se comparte con el panel de una tarea es el cuerpo, no la hoja: si
    // el cuerpo volviera a montar el `Sheet`, el selector en linea seria otro
    // modal. Se corta entre las dos funciones y se mira solo esa mitad.
    const hoja = sinComentarios(leer("components/links/link-picker-sheet.tsx"));
    const desde = hoja.indexOf("export function LinkPickerBody(");
    const hasta = hoja.indexOf("export function LinkPickerSheet(");
    expect(desde, "no hay cuerpo exportado").toBeGreaterThanOrEqual(0);
    expect(hasta, "no hay hoja exportada").toBeGreaterThan(desde);

    const cuerpo = hoja.slice(desde, hasta);
    expect(cuerpo).not.toContain("<Sheet");
    expect(cuerpo).not.toContain("<Modal");

    const envoltorio = hoja.slice(hasta);
    expect(envoltorio).toContain("<LinkPickerBody");
  });
});
