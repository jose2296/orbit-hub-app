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
 * La lista de bookmarks y sus dos entradas en el drawer, leidas en fuente.
 *
 * La pantalla pinta con React Native y cuelga de expo-router, y un test que
 * la montara seria un test de los mocks. Lo que se puede romper aqui es
 * estructural —el molde seguido a medias, un verbo de mas en el drawer, una
 * clave sin traducir— y eso se lee en el texto.
 */

describe("la lista sigue el molde sin inventar patrones", () => {
  const pantalla = fuente(join("app", "(app)", "bookmarks.tsx"));

  it("lee de useBookmarks con los tres filtros de ruta", () => {
    expect(pantalla).toContain("useBookmarks({");
    expect(pantalla).toContain("workspaceId");
    expect(pantalla).toContain("folderId");
    // El filtro por coleccion **sigue existiendo** y es lo que usa el drawer
    // para el inbox. Lo que se fue es la rama que resolvia la coleccion para
    // poner su nombre en la cabecera: una coleccion tiene pantalla propia desde
    // la T5, y la lista no sabe de colecciones. El filtro y el nombre son dos
    // cosas: que el filtro exista no significa que esta pantalla sepa que
    // coleccion esta mirando. Lo afirma `collection-screen.test.ts`.
    expect(pantalla).toContain("collectionId");
    expect(pantalla).toContain('"unclassified"');
  });

  it("no reordena: el orden lo pone el hook", () => {
    // Los tres criterios viven en `useBookmarkView` y su composicion pura en
    // `use-bookmarks.ts` (probada en `use-bookmarks.test.ts`). Un `.sort` aqui
    // seria un segundo criterio compitiendo con el primero, y el molde de notas
    // tampoco ordena.
    expect(pantalla).not.toContain(".sort(");
  });

  it("no tiene pull-to-refresh, igual que el molde", () => {
    expect(pantalla).not.toContain("RefreshControl");
    expect(pantalla).not.toContain("refreshControl");
    expect(pantalla).not.toContain("onRefresh");
  });

  it("cada fila abre el lector con la forma del molde", () => {
    // La forma de `notes.tsx:170-172`, sin grupo en el string. El `chevron` **no**
    // se comprueba aca: es de la fila, que ahora es `components/bookmarks/link-row`
    // y la dibuja una sola vez para las tres pantallas.
    expect(pantalla).toContain('pathname: "/bookmark/[bookmarkId]"');
  });

  it("la fila muestra el estado de extraccion, que es lo que la distingue", () => {
    // Los cuatro estados, cada uno con palabra y con punto, y ahora **en la fila**:
    // son la misma fila para la lista, el inbox y la coleccion, asi que la palabra
    // y el color de un estado tienen un solo sitio. Si el contrato anade un quinto,
    // el `Record` de `link-row.tsx` rompe el typecheck antes que este test.
    const fila = fuente(join("components", "bookmarks", "link-row.tsx"));

    for (const estado of ["pending", "ready", "metadata_only", "failed"]) {
      expect(fila, `el estado ${estado}`).toContain(estado);
    }
    expect(fila).toContain("bookmarks.state.pending");
    expect(fila).toContain("leading={");
    // Y la pantalla monta esa fila y no la suya.
    expect(pantalla).toContain("LinkRow");
  });

  it("el vacio tiene copy propio", () => {
    expect(pantalla).toContain("EmptyState");
    expect(pantalla).toContain('t("bookmarks.empty.title")');
    expect(pantalla).toContain('t("bookmarks.empty.body")');
  });

  it("cada fila lleva su menu al lado, y la hoja la abre la pantalla", () => {
    // La fila compartida es la que pinta los tres puntitos, y la pantalla la que
    // pasa el enlace y cierra. Lo que la pantalla **no** decide es que acciones
    // salen, asi que no escribe ninguna: eso vive en el registro.
    expect(pantalla).toContain("LinkRow");
    expect(pantalla).toContain("onMenu=");
    expect(pantalla).toContain("EntityMenuSheet");
    expect(pantalla).toContain("setMenuAbierto");
    expect(pantalla).toContain("list-menu-");
  });
});

describe("el inbox esconde los hechos y ordena como la coleccion", () => {
  const pantalla = fuente(join("app", "(app)", "bookmarks.tsx"));
  /*
    El control se lee **sin comentarios**, como su gemelo de `collection-screen.test.ts`.
    Con el fuente crudo, un comentario que mencione `iconOnly` —y este archivo tiene
    uno que explica justamente eso— mantendria el guard en verde con la prop
    borrada: el guard diria "el embudo es icono solo" leyendo la prosa que dice que
    deberia serlo.
  */
  const control = sinComentarios(fuente(join("components", "bookmarks", "bookmark-view-sheet.tsx")));

  it("la vista sale de useBookmarkView y no de una copia del cableado", () => {
    // La misma regla que la coleccion, y por el mismo motivo: filtro de hechos,
    // tres criterios y preferencia del aparato son **una** decision, no dos que se
    // parecen. Una copia que se olvida de un criterio se ve igual que la buena.
    expect(pantalla).toMatch(/useBookmarkView\(todos\)/);

    for (const pieza of [
      "applyBookmarkFilters",
      "sortBookmarks",
      // La preferencia ahora es un trio (`pending | done | all`), y la pantalla
      // sigue sin leerla ni escribirla: el cableado es del hook.
      "readDoneFilter",
      "saveDoneFilter",
      "readSortPreference",
      "saveSortPreference",
    ]) {
      expect(pantalla, pieza).not.toContain(pieza);
    }
  });

  it("el embudo de la cabecera es el mismo control que el de la coleccion", () => {
    // El embudo es el compartido, y es **icono solo**: si cada pantalla montara su
    // `Button` con etiqueta, el de la coleccion volveria a comerse el menu de al
    // lado, porque el lado derecho de `AppHeader` mide 96 puntos fijos.
    const boton =
      control.match(/export function BookmarkFilterButton\([\s\S]*?\n\}\n/)?.[0] ?? "";

    expect(pantalla).toContain("useHeaderAction");
    expect(pantalla).toContain("<BookmarkFilterButton");
    expect(pantalla).toContain('testID="bookmarks-filter-button"');
    expect(boton, "el embudo no se encontro: cambio de forma").not.toBe("");
    expect(boton).toContain("iconOnly");
  });

  it("el conteo visible es una franja condicionada sobre la lista", () => {
    // Existe, se llama con su testID, **y solo se monta** en pendientes con hechos
    // ocultos: el filtro de tres estados reemplazo el booleano, y "hechos" o
    // "todo" no esconden nada que contar. Sin la condicion, la franja le contaria
    // lo que esconde a quien lo esta viendo, y ese numero no lo revisa nadie.
    expect(pantalla).toMatch(
      /doneFilter === "pending" && ocultos > 0 \? \(\s*<BookmarkHiddenStrip/,
    );
    expect(pantalla).toMatch(
      /<BookmarkHiddenStrip[\s\S]*?onPress=\{\(\) => setFiltrosAbiertos\(true\)\}/,
    );
    expect(pantalla).toContain('testID="bookmarks-hidden-strip"');
    // Y la franja dice su numero con la clave plural, no con un texto suelto.
    expect(control).toMatch(/pluralKey\("bookmarks\.hiddenDone", hiddenDone\)/);
  });

  it("la hoja es la compartida: la pantalla no escribe opciones", () => {
    expect(pantalla).toContain("<BookmarkViewSheet");
    // `SheetOptions` en la pantalla seria la segunda lista de opciones que este
    // archivo vino a evitar.
    expect(pantalla).not.toContain("SheetOptions");
    // Y sin "Reordenar": el orden a mano renumera `position` de las filas de una
    // coleccion, y esta lista cruza espacios.
    expect(pantalla).not.toContain("onReorder=");
  });

  it("cada fila se puede marcar, y la pantalla es la que escribe", () => {
    // La fila avisa; el almacen lo toca la pantalla, igual que en la coleccion.
    expect(pantalla).toContain("onToggleDone");
    expect(pantalla).toContain("void toggleBookmarkDone(bookmark)");
    // Y solo si el enlace se puede escribir: un viewer no recibe una casilla que
    // el servidor va a rechazar en el proximo push.
    expect(pantalla).toMatch(/onToggleDone=\{\s*puedeEscribir\(bookmark\) \?/);
  });

  it("con todo hecho y escondido, el vacio lo dice y ofrece verlo", () => {
    // El boton del vacio pide "Hechos", que es el modo nuevo que muestra lo que
    // la vista esconde. `bookmarks.showDone` era el nombre del interruptor viejo.
    expect(pantalla).toContain("bookmarksEmptyKind");
    expect(pantalla).toContain('t("bookmarks.allDone.title")');
    expect(pantalla).toContain('t("bookmarks.allDone.body")');
    expect(pantalla).toContain('t("bookmarks.filterDone")');
    // Y el tercer vacio, el del filtro de hechos sin hechos.
    expect(pantalla).toContain('t("bookmarks.noDone.title")');
    expect(pantalla).toContain('t("bookmarks.noDone.body")');
  });

  it("la hoja compartida nombra la vista, sus tres estados y sus tres ordenes", () => {
    expect(control).toContain("bookmarks.filters");
    // El trio, con la opcion elegida marcada: el interruptor de dos estados se
    // fue y con el la clave `bookmarks.showDone`.
    expect(control).toContain("bookmarks.filterPending");
    expect(control).toContain("bookmarks.filterDone");
    expect(control).toContain("bookmarks.filterAll");
    expect(control).not.toContain("bookmarks.showDone");
    expect(control).toContain("content.sort.title");
    expect(control).toContain("order.updated_desc");
    expect(control).toContain("order.manual");
    expect(control).toContain("order.priority");
    expect(control).toContain("order.reorder");
  });
});

describe("el drawer lleva Sin clasificar y ya no el menu generico de Bookmarks", () => {
  const menu = fuente(join("components", "layout", "drawer.tsx"));

  it("Bookmarks no esta en DESTINATIONS: se crean y se ven dentro de cada espacio", () => {
    expect(menu).not.toContain('route: "/(app)/bookmarks"');
    expect(menu).not.toContain('path: "/bookmarks"');
  });

  it("Sin clasificar esta en DESTINATIONS con route y path", () => {
    expect(menu).toContain('route: "/(app)/unclassified"');
    expect(menu).toContain('path: "/unclassified"');
  });

  it("el inbox lleva badge condicional con testID propio", () => {
    // Calcado de la fila de invitaciones: solo cuando hay algo que contar.
    expect(menu).toContain("useUnclassifiedCount()");
    expect(menu).toContain("sinClasificar > 0");
    expect(menu).toContain('testID="drawer-unclassified-badge"');
  });

  it("el arbol Children sigue intacto", () => {
    // Las colecciones ahi son follow-up declarado: solo entradas de nivel
    // superior en esta tarea.
    expect(menu).toContain("function Children");
    const arbol = menu.slice(menu.indexOf("function Children"));
    expect(arbol).not.toContain("collection");
    expect(arbol).not.toContain("Collection");
  });
});

describe("los strings nuevos estan en las dos lenguas", () => {
  const claves = [
    "bookmarks.title",
    "bookmarks.empty.title",
    "bookmarks.empty.body",
    "bookmarks.state.pending",
    "bookmarks.state.ready",
    "bookmarks.state.metadata_only",
    "bookmarks.state.failed",
    "bookmarks.filterPending",
    "bookmarks.filterDone",
    "bookmarks.filterAll",
    "bookmarks.noDone.title",
    "bookmarks.noDone.body",
    "bookmarks.unclassifiedCount.one",
    "bookmarks.unclassifiedCount.other",
  ] as const;

  it("cada clave existe en es y en en, y ninguna queda vacia", () => {
    for (const clave of claves) {
      expect(dictionaries.es[clave], clave).toBeTruthy();
      expect(dictionaries.en[clave], clave).toBeTruthy();
    }
  });
});
