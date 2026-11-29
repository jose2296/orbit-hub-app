import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  linkPickerLevelRows,
  linkPickerOffers,
  linkPickerSearchRows,
  linkPickerTrail,
  linkPickerTrailIndex,
} from "@/lib/links/picker";
import type { LinkRecord } from "@/lib/links/records";

/**
 * El selector del panel recorre la cuenta, un nivel a la vez.
 *
 * Los niveles se comprueban sobre la funcion pura y no sobre la hoja: una fila
 * que no se pinta no se puede tocar, y el bug que esto viene a cerrar era
 * exactamente que el selector no tenia niveles —volcaba las siete clases de cosa
 * de toda la cuenta en una lista plana—, no que los pintara mal.
 */

const W1 = "ws-1";
const W2 = "ws-2";
const CINE = "folder-cine";
const MARVEL = "folder-marvel";
const COMPRA = "list-compra";
const PELIS = "list-pelis";
const APUNTES = "note-apuntes";
const RECETAS = "collection-recetas";
const ENLACE = "bookmark-enlace";
const LECHE = "item-leche";
const WAKANDA = "item-wakanda";

function record(
  over: Partial<LinkRecord> & Pick<LinkRecord, "type" | "id" | "name">,
): LinkRecord {
  return {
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

const CUENTA: LinkRecord[] = [
  record({ type: "workspace", id: W1, name: "Casa", colour: "teal" }),
  record({ type: "workspace", id: W2, name: "Trabajo", colour: "slate" }),
  record({ type: "folder", id: CINE, name: "Cine", workspaceId: W1 }),
  record({ type: "folder", id: MARVEL, name: "Marvel", workspaceId: W1, folderId: CINE }),
  record({ type: "list", id: COMPRA, name: "Compra", workspaceId: W1, kind: "tasks" }),
  record({
    type: "list",
    id: PELIS,
    name: "Películas",
    workspaceId: W1,
    folderId: MARVEL,
    kind: "tasks",
  }),
  record({ type: "note", id: APUNTES, name: "Apuntes", workspaceId: W1 }),
  record({ type: "collection", id: RECETAS, name: "Recetas", workspaceId: W1 }),
  record({ type: "bookmark", id: ENLACE, name: "Un enlace", workspaceId: W1 }),
  record({ type: "list_item", id: LECHE, name: "Leche", listId: COMPRA }),
  record({ type: "list_item", id: WAKANDA, name: "Wakanda", listId: PELIS }),
];

const options = (over: Partial<Parameters<typeof linkPickerOffers>[1]> = {}) => ({
  types: undefined,
  exclude: null,
  query: "",
  linked: undefined,
  ...over,
});

describe("los niveles del selector de vinculos", () => {
  it("empieza en los espacios, ordenados por nombre, y todos se abren", () => {
    const filas = linkPickerLevelRows(CUENTA, null, options());

    expect(filas.map((fila) => fila.name)).toEqual(["Casa", "Trabajo"]);
    expect(filas.every((fila) => fila.enters)).toBe(true);
  });

  it("dentro de un espacio ofrece sus carpetas y sus cosas, y ninguna tarea", () => {
    const filas = linkPickerLevelRows(CUENTA, `space:${W1}`, options());

    // Carpetas primero, luego listas, notas, colecciones y enlaces. Una tarea no
    // esta "suelta" en el espacio: se llega a ella por su lista.
    expect(filas.map((fila) => fila.name)).toEqual([
      "Cine",
      "Compra",
      "Apuntes",
      "Recetas",
      "Un enlace",
    ]);
    expect(filas.some((fila) => fila.type === "list_item")).toBe(false);
  });

  it("una lista con tareas se abre; una carpeta siempre", () => {
    const filas = linkPickerLevelRows(CUENTA, `space:${W1}`, options());
    const porNombre = new Map(filas.map((fila) => [fila.name, fila]));

    expect(porNombre.get("Cine")?.enters).toBe(true);
    expect(porNombre.get("Compra")?.enters).toBe(true);
    expect(porNombre.get("Apuntes")?.enters).toBe(false);
  });

  it("dentro de una carpeta solo esta lo suyo", () => {
    expect(
      linkPickerLevelRows(CUENTA, `folder:${CINE}`, options()).map((fila) => fila.name),
    ).toEqual(["Marvel"]);
    expect(
      linkPickerLevelRows(CUENTA, `folder:${MARVEL}`, options()).map((fila) => fila.name),
    ).toEqual(["Películas"]);
  });

  it("las tareas de una lista son su nivel, y solo las suyas", () => {
    expect(
      linkPickerLevelRows(CUENTA, `list:${COMPRA}`, options()).map((fila) => fila.name),
    ).toEqual(["Leche"]);
    expect(
      linkPickerLevelRows(CUENTA, `list:${PELIS}`, options()).map((fila) => fila.name),
    ).toEqual(["Wakanda"]);
  });

  it("lo que ya esta enlazado no se ofrece", () => {
    const filas = linkPickerLevelRows(
      CUENTA,
      `list:${COMPRA}`,
      options({ linked: new Set([`list_item:${LECHE}`]) }),
    );

    expect(filas).toEqual([]);
  });

  it("una lista cuyas tareas ya estan enlazadas se elige, no se abre", () => {
    // Si no se abriera ni se pudiera elegir, seria una fila que no hace nada.
    const filas = linkPickerLevelRows(
      CUENTA,
      `space:${W1}`,
      options({ linked: new Set([`list_item:${LECHE}`]) }),
    );
    const compra = filas.find((fila) => fila.name === "Compra");

    expect(compra?.enters).toBe(false);
    expect(compra).toBeDefined();
  });

  it("una carpeta enlazada sigue siendo el camino a lo que tiene dentro", () => {
    const conEnlace = options({ linked: new Set([`folder:${CINE}`]) });
    const filas = linkPickerLevelRows(CUENTA, `space:${W1}`, conEnlace);
    const cine = filas.find((fila) => fila.name === "Cine");

    expect(cine?.enters).toBe(true);
    // Se abre, pero no se ofrece: enlazarla otra vez no escribiria nada.
    expect(linkPickerOffers({ type: "folder", id: CINE }, conEnlace)).toBe(false);
    // Y su contenido sigue alcanzable.
    expect(
      linkPickerLevelRows(CUENTA, `folder:${CINE}`, conEnlace).map((fila) => fila.name),
    ).toEqual(["Marvel"]);
  });

  it("la entidad abierta no se ofrece a si misma", () => {
    const filas = linkPickerLevelRows(
      CUENTA,
      `space:${W1}`,
      options({ exclude: { type: "note", id: APUNTES } }),
    );

    expect(filas.some((fila) => fila.id === APUNTES)).toBe(false);
  });

  it("un tipo que la pantalla no ofrece no se elige, pero las carpetas se siguen pudiendo recorrer", () => {
    const filas = linkPickerLevelRows(CUENTA, `space:${W1}`, options({ types: ["note"] }));

    expect(filas.map((fila) => fila.name)).toEqual(["Cine", "Apuntes"]);
  });
});

describe("la busqueda del selector de vinculos", () => {
  it("con texto busca en toda la cuenta, aunque la cosa este en otra carpeta", () => {
    const filas = linkPickerSearchRows(CUENTA, options({ query: "LECHE" }));

    expect(filas.map((fila) => fila.name)).toEqual(["Leche"]);
    // Un resultado no se abre: se elige, este donde este.
    expect(filas.every((fila) => !fila.enters)).toBe(true);
  });

  it("sin texto no devuelve nada, que es como no buscar", () => {
    expect(linkPickerSearchRows(CUENTA, options({ query: "   " }))).toEqual([]);
  });

  it("respeta lo enlazado y la entidad abierta", () => {
    const filas = linkPickerSearchRows(
      CUENTA,
      options({
        query: "a",
        linked: new Set([`note:${APUNTES}`]),
        exclude: { type: "workspace", id: W1 },
      }),
    );

    expect(filas.some((fila) => fila.id === APUNTES)).toBe(false);
    expect(filas.some((fila) => fila.id === W1)).toBe(false);
  });

  it("cada resultado dice donde vive, de la lista a la carpeta y al espacio", () => {
    expect(linkPickerTrail(CUENTA, { type: "list_item", id: WAKANDA })).toBe(
      "Casa › Cine › Marvel › Películas",
    );
    expect(linkPickerTrail(CUENTA, { type: "note", id: APUNTES })).toBe("Casa");
    expect(linkPickerTrail(CUENTA, { type: "folder", id: MARVEL })).toBe("Casa › Cine");
  });

  it("un ciclo de carpetas corta la ruta en vez de colgarse", () => {
    const ciclico: LinkRecord[] = [
      record({ type: "workspace", id: W1, name: "Casa" }),
      record({ type: "folder", id: "a", name: "A", workspaceId: W1, folderId: "b" }),
      record({ type: "folder", id: "b", name: "B", workspaceId: W1, folderId: "a" }),
    ];

    expect(() => linkPickerTrail(ciclico, { type: "folder", id: "a" })).not.toThrow();
    // La madre de `a` es `b`, y la de `b` vuelve a ser `a`: se corta y queda la
    // ruta real hasta el espacio, sin repetir el destino.
    expect(linkPickerTrail(ciclico, { type: "folder", id: "a" })).toBe("Casa › B");
  });
});

describe("la ruta se indexa una vez, no una vez por fila", () => {
  it("el indice contesta lo mismo que la consulta suelta, y para varias cosas", () => {
    const trailOf = linkPickerTrailIndex(CUENTA);

    // Un solo indice para todas las filas de la busqueda: antes se construia un
    // `Map` con la cuenta entera por cada fila y por cada tecla.
    expect(trailOf({ type: "list_item", id: WAKANDA })).toBe(
      "Casa › Cine › Marvel › Películas",
    );
    expect(trailOf({ type: "note", id: APUNTES })).toBe("Casa");
    expect(trailOf({ type: "folder", id: MARVEL })).toBe(
      linkPickerTrail(CUENTA, { type: "folder", id: MARVEL }),
    );
  });

  it("cada resultado de la busqueda ya lleva su ruta", () => {
    const filas = linkPickerSearchRows(CUENTA, options({ query: "wakanda" }));

    expect(filas.map((fila) => [fila.name, fila.trail])).toEqual([
      ["Wakanda", "Casa › Cine › Marvel › Películas"],
    ]);
  });
});

describe("la hoja usa el arbol y no una lista plana", () => {
  const raiz = join(import.meta.dirname, "..");
  const hoja = readFileSync(join(raiz, "src/components/links/link-picker-sheet.tsx"), "utf8");

  it("pide las filas del nivel, no todas las de la cuenta", () => {
    expect(hoja).toContain("linkPickerLevelRows(");
    expect(hoja).not.toMatch(/linkPickerRows\(records, \{ types, exclude, query, linked \}\)/);
  });

  it("lleva el camino, sabe volver y sabe que nivel esta abierto", () => {
    expect(hoja).toContain("levelOf(");
    expect(hoja).toContain("nodeAt(");
    expect(hoja).toContain("setPath((current) => current.slice(0, -1))");
  });

  it("la fila que se abre no se elige al tocarla", () => {
    const lista = readFileSync(
      join(raiz, "src/components/pickers/picker-level-list.tsx"),
      "utf8",
    );

    expect(lista).toMatch(/item\.enters \? onEnter\(item\) : onPick\(item\)/);
  });

  it("una fila del nivel dice su tipo con palabras, no solo con el emoji", () => {
    // La lista plana de antes ponia `t(LINK_TYPE_KEY[item.type])` debajo del
    // nombre. Al pasar a niveles se quedo el emoji solo, que una persona con
    // lector de pantalla no oye como "Carpeta".
    expect(hoja).toContain("LINK_TYPE_KEY");

    const subtitulo = hoja.match(/subtitleOf=\{([\s\S]*?)\n {8}\}/)?.[1] ?? "";

    expect(subtitulo).toContain("LINK_TYPE_KEY[row.type]");
    // Y buscando, lo que va debajo es la ruta, no el tipo.
    expect(subtitulo).toContain("trail");
  });

  it("no reconstruye el indice de la cuenta por cada fila", () => {
    expect(hoja).not.toContain("linkPickerTrail(records");
  });
});
