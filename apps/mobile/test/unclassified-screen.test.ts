import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Bookmark } from "@orbit-hub/contracts";

// El inbox pinta con React Native y cuelga de expo-router, y ninguno de los
// dos existe en Node: se suplen los dos, igual que en
// `bookmark-reader.test.ts`. Los falsos pintan `div`/`span`/`button`, que es
// lo justo para afirmar que las 50 filas salen y en que grupo, sin fingir que
// esto es un movil.
const { estado, datos } = vi.hoisted(() => ({
  estado: {
    bookmarks: [] as Bookmark[],
    isLoading: true,
    espacios: [
      { id: "w1", name: "Casa" },
      { id: "w2", name: "Calle" },
    ],
  },
  // El almacen de preferencias: la pantalla lee de aqui con `useBookmarkView`.
  datos: new Map<string, string>(),
}));

// La pantalla navega al lector desde la fila, y `expo-router` no existe en Node.
// Mismo patron que `bookmark-reader.test.ts:45`: se suple el hook que la pantalla
// usa, y nada mas. `push` y no `replace`, que es lo que esta pantalla llama.
vi.mock("expo-router", () => ({
  useRouter: () => ({ push: () => {} }),
}));

// La fila deslizable es un detalle de gestos: el test mira lo que dibuja la fila.
vi.mock("@/components/ui/swipe-row", () => ({
  SwipeRow: ({ children }: any) =>
    typeof children === "function"
      ? children({ press: (fn: () => void) => fn, pressIn: () => {} })
      : children,
}));

vi.mock("react-native", async () => {
  const React = await import("react");
  const View = ({ children, testID }: any) =>
    React.createElement("div", testID ? { "data-testid": testID } : null, children);
  const Text = ({ children }: any) => React.createElement("span", null, children);
  const Pressable = ({ children, testID }: any) =>
    React.createElement(
      "button",
      testID ? { "data-testid": testID } : null,
      children,
    );
  const ScrollView = ({ children }: any) =>
    React.createElement("div", null, children);
  const TextInput = () => React.createElement("input", null);
  return {
    View,
    Text,
    Pressable,
    ScrollView,
    TextInput,
    StyleSheet: {
      create: (styles: any) => styles,
      flatten: (style: any) => style,
      hairlineWidth: 1,
    },
    Platform: { OS: "web", select: (spec: any) => spec.web ?? spec.default },
  };
});

vi.mock("@expo/vector-icons", () => ({
  Ionicons: () => null,
}));

// El tema real, sin el provider (que pide `expo-sqlite` y no carga en Node).
vi.mock("@/theme", async () => {
  const tokens = await import("../src/theme/tokens");
  const theme = tokens.createTheme("light", "orbit");
  return { useTheme: () => theme };
});

vi.mock("@/lib/i18n", async () => {
  const plural = await import("../src/lib/i18n/plural");
  return {
    // La clave tal cual: lo que importa es que clave sale, no su texto.
    useTranslation: () => (clave: string) => clave,
    pluralKey: plural.pluralKey,
  };
});

// Lo que `/lib/offline` promete y `use-bookmarks` importa: la cache real es
// `expo-sqlite` y en Node no existe. Mismo apunte que en
// `use-bookmarks.test.ts`.
vi.mock("@/lib/offline", () => ({
  getLocalStoreReady: vi.fn(),
  subscribeToLocalStore: vi.fn(() => () => undefined),
}));

// La preferencia de la vista, en memoria: el almacen real importa
// `expo-sqlite/localStorage/install`, que no carga en Node. La pantalla la lee
// para decidir que se ve, asi que el mapa es parte de lo que el test controla.
vi.mock("@/lib/storage/key-value", () => ({
  keyValueStore: {
    get: (key: string) => datos.get(key) ?? null,
    set: (key: string, value: string) => void datos.set(key, value),
    remove: (key: string) => void datos.delete(key),
    getJson: () => null,
    setJson: () => undefined,
  },
}));

// El filtro real y no una lista fija: la pantalla pide
// `collectionId: "unclassified"` y lo que vuelve es lo que la suscripcion
// relee tras cada escritura. Sin el, un test no podria huerfanar filas.
// (`@/lib/offline` ya esta anulado arriba, asi que el original carga sin
// `expo-sqlite`.)
vi.mock("@/hooks/use-bookmarks", async (importOriginal) => {
  const real = (await importOriginal()) as typeof import(
    "../src/hooks/use-bookmarks"
  );
  return {
    // Todo lo demas es real, incluidos `sortBookmarks` y `toCompletedFilter`,
    // que `useBookmarkView` importa de aqui: el mock sustituye solo los dos
    // hooks que hablan con la cache.
    ...real,
    useBookmarks: (filtros: any) => ({
      bookmarks: real.applyBookmarkFilters(estado.bookmarks, filtros),
      isLoading: estado.isLoading,
    }),
    useUnclassifiedCount: () =>
      real.selectUnclassifiedBookmarks(estado.bookmarks).length,
  };
});

// El titulo de la cabecera lo pone el navegador, que aqui no existe: se prueba en su sitio.
vi.mock("@/hooks/use-screen-title", () => ({ useScreenTitle: () => undefined }));

// La accion de la cabecera publica el embudo en el slot del navegador. Aqui no
// hay navegador; lo que importa es que la pantalla la llame, y eso lo fija
// `bookmarks-inbox.test.ts` en fuente.
vi.mock("@/components/ui/header-action", () => ({
  useHeaderAction: () => undefined,
}));

vi.mock("@/hooks/use-spaces-tree", () => ({
  useSpacesTree: () => ({ spaces: () => estado.espacios }),
}));

// Las acciones tocan la cache: aqui solo importa que la pantalla las llame,
// y eso se lee en fuente (`bookmarks-inbox.test.ts`).
vi.mock("@/lib/bookmarks/actions", () => ({
  deleteBookmarkAction: vi.fn(),
  updateBookmarkAction: vi.fn(),
}));

vi.mock("@/lib/collections/actions", () => ({
  createCollectionAction: vi.fn(),
}));

// La hoja de triage, cerrada en estos tests: lo que se monta es el inbox.
vi.mock("@/components/bookmarks/assign-sheet", () => ({
  AssignSheet: () => null,
}));

// El `Sheet` real pide `react-native-reanimated`: aqui solo importa que la hoja
// exista, y eso se lee en fuente. Y el menu de fila tampoco se abre en estos
// tests: `EntityMenuSheet` arrastra sus paginas —y con ellas el selector de
// iconos, que pide reanimated— a un modulo que este render no necesita.
vi.mock("@/components/ui/sheet", () => ({
  Sheet: () => null,
  SheetOptions: () => null,
  useLastValue: (valor: unknown) => valor,
}));

vi.mock("@/components/menus/entity-menu-sheet", () => ({
  EntityMenuSheet: () => null,
}));

vi.mock("@/components/ui/button", async () => {
  const React = await import("react");
  return {
    Button: ({ label }: any) => React.createElement("button", null, label),
  };
});

vi.mock("@/components/ui/screen", async () => {
  const React = await import("react");
  return {
    Screen: ({ children }: any) => React.createElement("div", null, children),
  };
});

vi.mock("@/components/ui/empty-state", async () => {
  const React = await import("react");
  return {
    // La accion tambien se pinta: el vacio de "todo hecho" ofrece el boton que
    // lleva a verlos, y el test comprueba que esta.
    EmptyState: ({ title, description, action }: any) =>
      React.createElement("div", null, `${title} ${description ?? ""}`, action),
  };
});

vi.mock("@/components/media/full-title", () => ({
  FullTitleSheet: () => null,
}));

import { createElement } from "react";

// @ts-expect-error: el modulo existe pero el repo no trae sus tipos.
import { renderToStaticMarkup } from "react-dom/server";

import UnclassifiedScreen, { agruparHuerfanos } from "../src/app/(app)/unclassified";

const BASE: Bookmark = {
  id: "b1",
  version: 2,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-03-04T10:00:00.000Z",
  workspaceId: "w1",
  folderId: null,
  collectionId: null,
  url: "https://ejemplo.test/salsa",
  title: "Salsa brava",
  siteName: null,
  description: null,
  imageUrl: null,
  document: "",
  plainText: "",
  extractionState: "ready",
  extractionError: null,
  tags: [],
  position: 0,
  completed: false,
  priority: "none",
  role: "editor",
  shared: false,
  deletedAt: null,
};

/** 50 huerfanos de dos espacios: borrar una coleccion los deja asi. */
function cincuentaHuerfanos(): Bookmark[] {
  return Array.from({ length: 50 }, (_, i) => ({
    ...BASE,
    id: `huerfano-${i}`,
    // Mitad y mitad, intercalados: el agrupado no puede salir del orden de
    // la lista, solo juntar lo del mismo espacio.
    workspaceId: i % 2 === 0 ? "w1" : "w2",
    title: `Enlace ${i}`,
    updatedAt: `2026-03-${String((i % 28) + 1).padStart(2, "0")}T10:00:00.000Z`,
  }));
}

function pintar(): string {
  return renderToStaticMarkup(createElement(UnclassifiedScreen));
}

/** Las filas pintadas: el atributo completo excluye las casillas `-done`. */
function filas(html: string): string[] {
  return (html.match(/data-testid="inbox-menu-[^"]+"/g) ?? []).filter(
    (testID) => !testID.endsWith('-done"'),
  );
}

beforeEach(() => {
  estado.bookmarks = [];
  estado.isLoading = true;
  datos.clear();
});

describe("agruparHuerfanos, con filas fabricadas", () => {
  it("50 huerfanos de dos espacios dan dos grupos que suman 50", () => {
    const grupos = agruparHuerfanos(cincuentaHuerfanos());

    expect(grupos.map((grupo) => grupo.workspaceId)).toEqual(["w1", "w2"]);
    expect(grupos[0]?.bookmarks).toHaveLength(25);
    expect(grupos[1]?.bookmarks).toHaveLength(25);
  });

  it("no reordena dentro del grupo: manda el orden de entrada", () => {
    const grupos = agruparHuerfanos(cincuentaHuerfanos());

    expect(grupos[0]?.bookmarks.map((b) => b.id)[0]).toBe("huerfano-0");
    expect(grupos[1]?.bookmarks.map((b) => b.id)[0]).toBe("huerfano-1");
  });

  it("sin filas no hay grupos", () => {
    expect(agruparHuerfanos([])).toEqual([]);
  });
});

describe("el inbox pinta lo que le dan", () => {
  it("cargando no pinta filas", () => {
    estado.bookmarks = cincuentaHuerfanos();
    estado.isLoading = true;

    expect(pintar()).not.toContain("inbox-menu-");
  });

  it("50 huerfanos salen sin crash, con su menu cada uno", () => {
    estado.bookmarks = cincuentaHuerfanos();
    estado.isLoading = false;
    const html = pintar();

    // Un menu por fila: si alguna fila rompiera al pintar, el render entero cae
    // y este numero no llega a 50. El `testID` es lo que hace que el conteo sea
    // por fila y no el total de filas pintadas.
    //
    // Se ancla el **atributo completo**, no el prefijo: la casilla de estado usa
    // `inbox-menu-<id>-done`, y un `\d+(?!-done)` retrocede en los ids de dos
    // cifras (`huerfano-10-done` produce `huerfano-1`). El `"` de cierre del
    // atributo solo lo tiene la fila.
    const menus = html.match(/data-testid="inbox-menu-huerfano-\d+"/g) ?? [];
    expect(menus).toHaveLength(50);
  });

  it("los grupos llevan el nombre del espacio y el contador su clave", () => {
    estado.bookmarks = cincuentaHuerfanos();
    estado.isLoading = false;
    const html = pintar();

    expect(html).toContain("Casa");
    expect(html).toContain("Calle");
    expect(html).toContain("bookmarks.unclassifiedCount.other");
    expect(html).toContain("place.unclassified");
  });

  it("un enlace hecho sale de la bandeja, y con el filtro en todo vuelve", () => {
    /*
      La pantalla aplica la misma vista que la lista y la coleccion: con la
      preferencia por defecto (pendientes), marcar un enlace lo saca del inbox en
      el siguiente render. Antes esta pantalla pintaba la lista entera y la fila
      marcada se quedaba, que es justo lo que el pedido no queria.

      `all` se escribe en el almacen simulado antes de montar: la preferencia se
      lee al montar el hook, asi que el segundo render es el de "Todo".
    */
    estado.bookmarks = [
      { ...BASE, id: "pendiente", title: "Pendiente" },
      { ...BASE, id: "hecho", title: "Hecho", completed: true },
    ];
    estado.isLoading = false;

    const pendientes = pintar();
    expect(pendientes).toContain("inbox-menu-pendiente");
    expect(pendientes).not.toContain("inbox-menu-hecho");

    datos.set("bookmarks.doneFilter", "all");
    const todos = pintar();
    expect(todos).toContain("inbox-menu-pendiente");
    expect(todos).toContain("inbox-menu-hecho");
  });

  it("el subtitulo cuenta lo que la lista pinta, no lo que queda por clasificar", () => {
    /*
      Dos numeros y dos preguntas. El subtitulo acompana a las filas de abajo; el
      badge del drawer cuenta lo que queda por triar. Con una pendiente y dos
      hechas, "Pendientes" dice una y "Todo" dice tres. El badge, en las dos, dice
      una: esa diferencia es la correcta.
    */
    estado.bookmarks = [
      { ...BASE, id: "pendiente", title: "Pendiente" },
      { ...BASE, id: "hecho-1", title: "Hecho 1", completed: true },
      { ...BASE, id: "hecho-2", title: "Hecho 2", completed: true },
    ];
    estado.isLoading = false;

    const pendientes = pintar();
    expect(pendientes).toContain("bookmarks.unclassifiedCount.one");
    expect(filas(pendientes)).toHaveLength(1);

    datos.set("bookmarks.doneFilter", "all");
    const todos = pintar();
    expect(todos).toContain("bookmarks.unclassifiedCount.other");
    expect(filas(todos)).toHaveLength(3);
  });

  it("todo hecho y escondido: el vacio es el de terminaste, y ofrece ver los hechos", () => {
    // La regresion que este test caza: pintar "no hay nada sin clasificar" sobre
    // una bandeja donde lo unico que hay esta hecho. El selector ya distingue
    // `all-done`, y el boton lleva a la vista que los muestra.
    estado.bookmarks = [{ ...BASE, id: "hecho", title: "Hecho", completed: true }];
    estado.isLoading = false;

    const html = pintar();

    expect(html).toContain("bookmarks.allDone.title");
    expect(html).toContain("bookmarks.allDone.body");
    expect(html).toContain("bookmarks.filterDone");
    expect(html).not.toContain("bookmarks.inbox.empty.title");
  });

  it("el filtro pide hechos y no hay ninguno: el vacio lo dice sin mentir", () => {
    // Con el filtro en "Hechos" y una sola pendiente, decir "no hay nada sin
    // clasificar" seria falso: lo que no hay es lo que el filtro pide.
    estado.bookmarks = [{ ...BASE, id: "pendiente", title: "Pendiente" }];
    estado.isLoading = false;
    datos.set("bookmarks.doneFilter", "done");

    const html = pintar();

    expect(html).toContain("bookmarks.noDone.title");
    expect(html).toContain("bookmarks.noDone.body");
    expect(html).not.toContain("bookmarks.inbox.empty.title");
  });

  it("sin filas sale el vacio con su copy", () => {
    estado.bookmarks = [];
    estado.isLoading = false;
    const html = pintar();

    expect(html).toContain("bookmarks.inbox.empty.title");
    expect(html).toContain("bookmarks.inbox.empty.body");
    expect(html).not.toContain("inbox-menu-");
  });

  it("borrar la coleccion huerfana 50 filas y el re-render las muestra", () => {
    // Fase 1: 50 enlaces colocados en una coleccion. El inbox pide
    // `collectionId: "unclassified"`, asi que no hay nada que mostrar.
    estado.bookmarks = cincuentaHuerfanos().map((bookmark) => ({
      ...bookmark,
      collectionId: "c1",
    }));
    estado.isLoading = false;
    expect(pintar()).not.toContain("inbox-menu-");

    // Fase 2: el efecto de borrar la coleccion. Sus filas pasan a null y la
    // suscripcion del hook relee: el mismo render, con los datos nuevos, y
    // las 50 filas aparecen agrupadas sin crash. Esto es la Review Focus #4,
    // la transicion y no la foto.
    estado.bookmarks = estado.bookmarks.map((bookmark) => ({
      ...bookmark,
      collectionId: null,
    }));
    const html = pintar();

    // El atributo completo, por el mismo motivo que el primer conteo: la casilla
    // de estado comparte el prefijo `inbox-menu-<id>` y anade `-done`.
    const menus = html.match(/data-testid="inbox-menu-huerfano-\d+"/g) ?? [];
    expect(menus).toHaveLength(50);
    expect(html).toContain("Casa");
    expect(html).toContain("Calle");
  });
});
