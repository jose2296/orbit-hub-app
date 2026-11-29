import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { dictionaries } from "@/lib/i18n/dictionaries";

import { sinComentarios } from "./menus-test-helpers";

const RAIZ = join(process.cwd(), "src");

function fuente(ruta: string): string {
  return readFileSync(join(RAIZ, ruta), "utf8");
}

/**
 * El inbox y su triage, leidos en fuente.
 *
 * La pantalla pinta con React Native y cuelga de la cache, y un test que la
 * montara seria un test de los mocks (dicho en `bookmarks-list.test.ts` y
 * vale aqui). Lo que se puede romper —el filtro equivocado, el contador de
 * otra fuente, un `folderId` mandado a mano que el servidor devuelve con 422—
 * se lee en el texto.
 */

describe("el inbox es una vista agrupada por espacio", () => {
  const pantalla = fuente(join("app", "(app)", "unclassified.tsx"));

  it("pide los sin-coleccion cruzando espacios", () => {
    // Sin filtro de espacio: cruzando espacios, que es lo que hace que sea
    // una vista y no un lugar. El regex mira solo la llamada al hook, porque
    // `bookmark.workspaceId` aparece en el resto del archivo y es de otra
    // cosa (el triage, que si necesita saber de que espacio es cada fila).
    const llamada = pantalla.match(/useBookmarks\(\{[^}]*\}\)/);
    expect(llamada?.[0]).toContain('"unclassified"');
    expect(llamada?.[0]).not.toContain("workspaceId");
  });

  it("el subtitulo cuenta las filas visibles, y no el badge del drawer", () => {
    // El badge del drawer cuenta pendientes (`useUnclassifiedCount`); el
    // subtitulo de la seccion tiene que acompanar a lo que la lista pinta, o en
    // "Todo" diria una sobre tres filas. Son dos preguntas distintas y la
    // distincion esta escrita donde se produce cada numero. La paridad entre
    // subtitulo y filas la fija `unclassified-screen.test.ts`.
    //
    // Se lee sin comentarios: la prosa de la pantalla nombra el badge, y un
    // `not.toContain` sobre el fuente crudo se satisfaceria al reves.
    const codigo = sinComentarios(pantalla);

    expect(codigo).not.toContain("useUnclassifiedCount");
    expect(codigo).toMatch(/bookmarks\.unclassifiedCount", visible\.length/);
    expect(codigo).toMatch(/count: visible\.length/);
  });

  it("agrupa por espacio sin reordenar", () => {
    expect(pantalla).toContain("agruparHuerfanos");
    // El orden lo pone el hook (`updatedAt desc`). Un `.sort` aqui seria un
    // segundo criterio compitiendo con el primero.
    expect(pantalla).not.toContain(".sort(");
  });

  it("tocar una fila abre el triage sin salir", () => {
    expect(pantalla).toContain("AssignSheet");
    expect(pantalla).toContain("setAClasificar");
  });

  it("borrar pasa por el menu del registro, no por una hoja propia", () => {
    // La fila ofrece los tres puntitos y la hoja decide que sale: renombrar y
    // eliminar, con el cuerpo de confirmacion en `DeletePage`. La pantalla solo
    // abre y cierra el menu, asi que no escribe ninguna accion ni ninguna
    // confirmacion —y esa es la parte que se puede duplicar sin que nadie lo note.
    expect(pantalla).toContain("EntityMenuSheet");
    expect(pantalla).toContain("menuCtxDeBookmark");
    expect(pantalla).toContain("handlersDeBookmark");
    expect(pantalla).toContain("setMenuAbierto");
    expect(pantalla).toContain("inbox-menu-");
  });

  it("una fila del inbox se puede marcar, con la casilla y con el swipe", () => {
    /*
      ------------------------------------------------------------------
      POR QUE ESTE GUARD EXISTE
      ------------------------------------------------------------------

      El inbox es donde viven los enlaces personales —los que no tienen espacio
      ni coleccion— y era la unica de las tres pantallas que monta `LinkRow` sin
      pasarle `onToggleDone`. Con esa prop ausente, `LinkRow` no dibuja ni la
      casilla ni el `leftAction` del swipe: arreglar `puedeEscribir` no cambiaba
      nada aqui, porque la fila no preguntaba si se podia escribir.

      La guarda es la misma que en la lista y en la coleccion, y por el mismo
      motivo: un viewer no recibe un control cuya escritura el servidor rechaza
      al sincronizar. Un enlace sin espacio si, porque solo llega a su dueno y el
      servidor lo acepta por `assertOwnsUnassigned`.
    */
    expect(pantalla).toContain("onToggleDone");
    expect(pantalla).toMatch(/onToggleDone=\{\s*puedeEscribir\(bookmark\) \?/);
    expect(pantalla).toContain("toggleBookmarkDone(bookmark)");
    expect(pantalla).toMatch(
      /import \{ toggleBookmarkDone \} from "@\/lib\/bookmarks\/actions"/,
    );
    expect(pantalla).toMatch(
      /import \{ puedeEscribir \} from "@\/lib\/bookmarks\/writability"/,
    );
  });

  it("la bandeja aplica la misma vista que la lista y la coleccion", () => {
    /*
      Marcar no sacaba la fila del inbox porque esta pantalla no aplicaba la
      preferencia de la vista: pintaba la lista entera. Ahora usa el mismo hook,
      el mismo embudo, la misma franja y la misma hoja, y por eso la fila hecha
      desaparece en pendientes y vuelve con "Todo".

      Se lee **sin comentarios**: este archivo explica el cambio, y un guard que
      se satisface con su propia prosa no comprueba nada.
    */
    const codigo = sinComentarios(pantalla);

    expect(codigo).toMatch(/useBookmarkView\(todos\)/);
    expect(codigo).toContain("<BookmarkFilterButton");
    expect(codigo).toContain("<BookmarkHiddenStrip");
    expect(codigo).toContain("<BookmarkViewSheet");
    expect(codigo).toMatch(/hayHechosOcultos\(doneFilter, ocultos\)/);
    // Y no compone el filtro por su cuenta: esa es la copia que se desincroniza.
    expect(codigo).not.toContain("applyBookmarkFilters");
  });

  it("el vacio tiene copy propio", () => {
    expect(pantalla).toContain("EmptyState");
    expect(pantalla).toContain('t("bookmarks.inbox.empty.title")');
    expect(pantalla).toContain('t("bookmarks.inbox.empty.body")');
  });
});

describe("el triage manda solo la coleccion", () => {
  const hoja = fuente(join("components", "bookmarks", "assign-sheet.tsx"));

  it("es hoja nueva que reusa el picker, no un modo del guardar", () => {
    // Decision escrita en el componente: adaptar `ShareSaveSheet` (guard de
    // doble-guardado, `onSaved` con navegacion) a reasignar es mas friccion
    // que una hoja chica. Si convergen, fusionar es borrar una.
    expect(hoja).toContain("PlacePicker");
    expect(hoja).not.toContain("share-intent");
    // La decision escrita en el comentario nombra a `ShareSaveSheet` para
    // explicar por que no se reusa: lo que no puede haber es importarla.
    expect(hoja).not.toMatch(/from.*[Ss]hare[Ss]ave/);
  });

  it("ninguna llamada de clasificar menciona folderId", () => {
    // El `folderId` lo deriva el servidor de la coleccion: mandarlo y que
    // discrepa es 422. Asi que cada `updateBookmarkAction` de esta hoja solo
    // puede llevar `collectionId`.
    //
    // `workspaceId` si aparece, y solo cuando el espacio cambio: no es una
    // clasificacion, es una mudanza, y el servidor la valida en el destino.
    // Partiendo del marcador y no con un regex sobre el objeto: `[^}]*` se corta
    // en la primera llave, y el spread condicional de `workspaceId` tiene una
    // dentro. Asi que se recorta hasta el `});` que cierra cada llamada.
    const trozos = hoja.split("updateBookmarkAction({").slice(1);
    expect(trozos.length).toBeGreaterThan(0);
    const llamadas = trozos.map((trozo) => trozo.slice(0, trozo.indexOf("});")));
    // Asignar un enlace sin espacio (o dejarlo sin asignar) no clasifica: manda espacio
    // y carpeta, sin coleccion. Es la unica llamada que puede llevar `folderId`, y se
    // reconoce porque manda `workspaceId` como valor suyo y no por el spread condicional.
    const asignaciones = llamadas.filter((llamada) => /workspaceId: espacio,/.test(llamada));
    expect(asignaciones.length).toBeLessThanOrEqual(1);
    for (const llamada of llamadas) {
      if (asignaciones.includes(llamada)) {
        expect(llamada).not.toContain("collectionId");
        continue;
      }
      expect(llamada).toContain("collectionId");
      expect(llamada).not.toContain("folderId");
      // Y si manda espacio, lo manda condicional —no un valor fijo—, porque un
      // guardar que no mudara no tiene por que parecer una mudanza en el diff.
      if (llamada.includes("workspaceId")) {
        expect(llamada).toMatch(/espacioId !== bookmark\.workspaceId/);
      }
    }
  });

  it("crear la coleccion clasifica sin pedir confirmar otra vez", () => {
    expect(hoja).toContain("createCollectionAction");
  });

  it("el espacio no se pregunta: lo pone el bookmark", () => {
    expect(hoja).toContain("bookmark.workspaceId");
  });
});

describe("los strings nuevos estan en las dos lenguas", () => {
  const claves = [
    "bookmarks.inbox.empty.title",
    "bookmarks.inbox.empty.body",
    "bookmarks.assign.title",
    "bookmarks.assign.hint",
    "bookmarks.assign.confirm",
    "bookmarks.delete.title",
    "bookmarks.deleteConfirm",
    "bookmarks.deleteBody",
  ] as const;

  it("cada clave existe en es y en, y ninguna queda vacia", () => {
    for (const clave of claves) {
      expect(dictionaries.es[clave], clave).toBeTruthy();
      expect(dictionaries.en[clave], clave).toBeTruthy();
    }
  });

  it("el espanol no lleva tildes", () => {
    const tildes = /[áéíóúÁÉÍÓÚñÑ]/;
    for (const clave of claves) {
      expect(dictionaries.es[clave], clave).not.toMatch(tildes);
    }
  });
});
