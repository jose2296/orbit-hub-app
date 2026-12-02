import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { arrastradosPorMudanza, valoresDeMudanza } from "@/lib/move/plan";

import { sinComentarios, src } from "./menus-test-helpers";

const destino = { workspaceId: "ws-b", folderId: null };

describe("valoresDeMudanza", () => {
  it("una carpeta se cuelga con parentId; el resto con folderId", () => {
    expect(valoresDeMudanza("folder", destino)).toEqual({
      workspaceId: "ws-b",
      parentId: null,
    });
    for (const kind of ["list", "note", "collection"] as const) {
      const valores = valoresDeMudanza(kind, { workspaceId: "ws-b", folderId: "f1" });
      expect(valores).toEqual({
        workspaceId: "ws-b",
        folderId: "f1",
      });
      // Ni la clave: una nota, una lista o una coleccion no viven dentro de una
      // coleccion, y un `collectionId: null` de mas en su payload es una mentira.
      expect(valores).not.toHaveProperty("collectionId");
    }
  });

  it("un bookmark lleva la coleccion elegida junto a la carpeta", () => {
    expect(
      valoresDeMudanza("bookmark", {
        workspaceId: "ws-b",
        folderId: "f1",
        collectionId: "c1",
      }),
    ).toEqual({
      workspaceId: "ws-b",
      folderId: "f1",
      collectionId: "c1",
    });
  });

  it("un bookmark a una carpeta sin coleccion manda collectionId null", () => {
    expect(valoresDeMudanza("bookmark", { workspaceId: "ws-b", folderId: "f1" })).toEqual({
      workspaceId: "ws-b",
      folderId: "f1",
      collectionId: null,
    });
  });
});

/**
 * El cableado de la hoja de mover, leido en fuente.
 *
 * `MovePage` pinta con React Native y no se monta sin React; lo que se rompio —una
 * constante en lugar del tipo— es texto, y este guard lo mira. Sin el, volver a
 * `showCollections={false}` deja los tests puros en verde y la hoja sin colecciones.
 */
describe("la hoja de mover ofrece colecciones solo a un bookmark", () => {
  const pagina = sinComentarios(src(join("src", "components", "menus", "pages", "move-page.tsx")));

  it("showCollections sale del tipo y no de una constante", () => {
    expect(pagina).toMatch(/showCollections=\{ctx\.kind === "bookmark"\}/);
  });

  it("la coleccion elegida viaja al destino", () => {
    expect(pagina).toMatch(/onMover\(\{[^}]*collectionId[^}]*\}\)/);
  });
});

const fila = (entity: string, id: string, payload: Record<string, unknown>) => ({
  entity,
  entityId: id,
  payload,
});

describe("arrastradosPorMudanza", () => {
  const cache = [
    fila("folder", "raiz", { parentId: null }),
    fila("folder", "hija", { parentId: "raiz" }),
    fila("folder", "otra", { parentId: null }),
    fila("list", "l1", { folderId: "hija" }),
    fila("list", "l2", { folderId: "otra" }),
    fila("note", "n1", { folderId: "raiz" }),
    fila("collection", "c1", { folderId: "hija" }),
    fila("bookmark", "b1", { folderId: "hija", collectionId: "c1" }),
    fila("bookmark", "b2", { folderId: null, collectionId: "c2" }),
  ];

  it("una carpeta arrastra descendientes y todo lo que cuelga de ellos", () => {
    const ids = arrastradosPorMudanza("folder", "raiz", cache).map((x) => x.entityId).sort();
    expect(ids).toEqual(["b1", "c1", "hija", "l1", "n1"]);
  });

  it("una coleccion arrastra sus bookmarks", () => {
    const ids = arrastradosPorMudanza("collection", "c2", cache).map((x) => x.entityId);
    expect(ids).toEqual(["b2"]);
  });

  it("una lista, una nota o un bookmark no arrastran nada", () => {
    for (const kind of ["list", "note", "bookmark"] as const) {
      expect(arrastradosPorMudanza(kind, "l1", cache)).toEqual([]);
    }
  });

  it("un ciclo en el cache no cuelga el calculo", () => {
    const ciclo = [
      fila("folder", "a", { parentId: "b" }),
      fila("folder", "b", { parentId: "a" }),
    ];
    expect(() => arrastradosPorMudanza("folder", "a", ciclo)).not.toThrow();
  });
});
