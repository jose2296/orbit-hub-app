import { describe, expect, it, vi } from 'vitest';

import type { Bookmark } from '@orbit-hub/contracts';

import {
  applyBookmarkFilters,
  bookmarksEmptyKind,
  readBookmarkFromRow,
  selectUnclassifiedBookmarks,
  sortBookmarks,
  toCompletedFilter,
  withBookmarkDefaults,
} from '../src/hooks/use-bookmarks';
import type { CachedEntity } from '../src/lib/offline/local-store';

/**
 * Los datos de bookmarks, sin React.
 *
 * Los hooks (`useBookmarks`, `useBookmark`, `useUnclassifiedCount`) son finos:
 * leen la cache y delegan en estas funciones puras. Asi que lo que se puede
 * romper —el filtro de sin-clasificar, el orden, las tombstones— se prueba
 * aqui sin montar ni un componente.
 */

vi.mock('@/lib/offline', () => ({
  getLocalStoreReady: vi.fn(),
  subscribeToLocalStore: vi.fn(() => () => undefined),
}));

const BASE: Bookmark = {
  id: 'b1',
  version: 3,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
  workspaceId: 'w1',
  folderId: 'f1',
  collectionId: 'c1',
  url: 'https://ejemplo.test/salsa',
  title: 'Salsa',
  siteName: 'Ejemplo',
  description: 'Receta de salsa',
  imageUrl: null,
  document: '<p>Seis tomates</p>',
  plainText: 'Seis tomates',
  extractionState: 'ready',
  extractionError: null,
  tags: ['cocina'],
  position: 2,
  completed: false,
  priority: 'none',
  role: 'owner',
  shared: false,
  deletedAt: null,
};

function fila(overrides: Partial<CachedEntity> = {}): CachedEntity {
  const { id, ...resto } = BASE;
  void id;
  return {
    entity: 'bookmark',
    entityId: 'b1',
    version: 3,
    updatedAt: '2026-01-02T00:00:00.000Z',
    deletedAt: null,
    payload: JSON.stringify(resto),
    pending: null,
    ...overrides,
  };
}

describe('readBookmarkFromRow', () => {
  it('devuelve el servidor cuando no hay nada pendiente', () => {
    expect(readBookmarkFromRow(fila())).toEqual(BASE);
  });

  it('lo pendiente gana sobre el servidor sin perder lo demas', () => {
    const row = fila({ pending: JSON.stringify({ title: 'Local', collectionId: null }) });
    const leido = readBookmarkFromRow(row);

    expect(leido.title).toBe('Local');
    expect(leido.collectionId).toBeNull();
    expect(leido.url).toBe('https://ejemplo.test/salsa');
  });

  it('las columnas del envoltorio mandan sobre el payload', () => {
    const row = fila({ version: 9, updatedAt: '2026-03-01T00:00:00.000Z' });
    const leido = readBookmarkFromRow(row);

    expect(leido.id).toBe('b1');
    expect(leido.version).toBe(9);
    expect(leido.updatedAt).toBe('2026-03-01T00:00:00.000Z');
  });

  it('una fila del listado REST (sin document ni plainText) se lee vacia', () => {
    // El listado recorta los dos campos porque pesan hasta 512 KB. No es un
    // dato roto: es la forma del listado, y el lector pide el texto aparte.
    const { document, plainText, ...recortado } = BASE;
    void document;
    void plainText;
    const leido = readBookmarkFromRow(fila({ payload: JSON.stringify(recortado) }));

    expect(leido.document).toBe('');
    expect(leido.plainText).toBe('');
    expect(leido.title).toBe('Salsa');
  });

  it('expone la tombstone para que la lista la pueda esconder', () => {
    const row = fila({ deletedAt: '2026-02-01T00:00:00.000Z' });

    expect(readBookmarkFromRow(row).deletedAt).toBe('2026-02-01T00:00:00.000Z');
  });
});

describe('withBookmarkDefaults', () => {
  it('un estado de extraccion que no existe se lee como pendiente', () => {
    expect(withBookmarkDefaults({ ...BASE, extractionState: 'nuevo' }).extractionState).toBe(
      'pending',
    );
  });

  it('etiquetas que no son lista se leen como lista vacia', () => {
    expect(withBookmarkDefaults({ ...BASE, tags: 'cocina' }).tags).toEqual([]);
  });

  it('una prioridad que no esta en la escala se lee como sin prioridad', () => {
    // `urgent` no es un valor de la escala y un payload viejo no trae el campo:
    // los dos se leen igual, porque un ausente significa lo mismo que `none`.
    expect(withBookmarkDefaults({ ...BASE, priority: 'urgent' }).priority).toBe('none');
    expect(withBookmarkDefaults({ ...BASE, priority: undefined }).priority).toBe('none');
    // La contraprueba: el fallback no puede comerse un valor que si existe.
    expect(withBookmarkDefaults({ ...BASE, priority: 'high' }).priority).toBe('high');
  });
});

describe('applyBookmarkFilters', () => {
  const otro: Bookmark = {
    ...BASE,
    id: 'b2',
    workspaceId: 'w2',
    folderId: null,
    collectionId: null,
    title: 'Pan',
  };
  const todos = [BASE, otro];

  it('por espacio', () => {
    expect(applyBookmarkFilters(todos, { workspaceId: 'w1' }).map((b) => b.id)).toEqual(['b1']);
  });

  it('por carpeta, y sabe pedir los que no estan en ninguna', () => {
    // `null` es la raiz del espacio y `undefined` es no filtrar. Confundirlos
    // esconde todos los sueltos, y nada lo canta.
    expect(applyBookmarkFilters(todos, { folderId: 'f1' }).map((b) => b.id)).toEqual(['b1']);
    expect(applyBookmarkFilters(todos, { folderId: null }).map((b) => b.id)).toEqual(['b2']);
    expect(applyBookmarkFilters(todos, {}).map((b) => b.id)).toEqual(['b1', 'b2']);
  });

  it('por coleccion y por sin-clasificar', () => {
    expect(applyBookmarkFilters(todos, { collectionId: 'c1' }).map((b) => b.id)).toEqual(['b1']);
    expect(applyBookmarkFilters(todos, { collectionId: 'unclassified' }).map((b) => b.id)).toEqual([
      'b2',
    ]);
    expect(applyBookmarkFilters(todos, {}).map((b) => b.id)).toEqual(['b1', 'b2']);
  });
});

describe('sortBookmarks', () => {
  it('ordena por updatedAt descendente, no por createdAt', () => {
    // El caso que canta copiar el molde sin pensar: `viejo` se creo despues
    // pero se guardo antes, y en "leer despues" va debajo.
    const viejo: Bookmark = {
      ...BASE,
      id: 'viejo',
      createdAt: '2026-05-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const nuevo: Bookmark = {
      ...BASE,
      id: 'nuevo',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-05-01T00:00:00.000Z',
    };

    expect(sortBookmarks([viejo, nuevo]).map((b) => b.id)).toEqual(['nuevo', 'viejo']);
  });

  it('no reordena al llamante', () => {
    const a: Bookmark = { ...BASE, id: 'a', updatedAt: '2026-01-01T00:00:00.000Z' };
    const b: Bookmark = { ...BASE, id: 'b', updatedAt: '2026-02-01T00:00:00.000Z' };
    const entrada = [a, b];
    sortBookmarks(entrada);

    expect(entrada.map((x) => x.id)).toEqual(['a', 'b']);
  });
});

describe('estado y orden', () => {
  const hecho: Bookmark = { ...BASE, id: 'hecho', completed: true, priority: 'high' };
  const pendiente: Bookmark = { ...BASE, id: 'pendiente', completed: false, priority: 'low' };

  it('filtra los hechos cuando se pide solo pendientes', () => {
    expect(applyBookmarkFilters([hecho, pendiente], { completed: false })).toEqual([pendiente]);
  });

  it('pide solo los hechos y deja afuera los pendientes', () => {
    expect(applyBookmarkFilters([hecho, pendiente], { completed: true }).map((b) => b.id)).toEqual([
      'hecho',
    ]);
  });

  it('sin opinion sobre el estado devuelve los dos', () => {
    expect(applyBookmarkFilters([hecho, pendiente], {}).map((b) => b.id)).toEqual([
      'hecho',
      'pendiente',
    ]);
  });

  it('ordena por prioridad y desempata por lo ultimo guardado', () => {
    // `empate` tiene la misma prioridad que `hecho` y se guardo despues: si el
    // desempate se invierte o desaparece, el orden exacto deja de coincidir.
    const empate: Bookmark = {
      ...BASE,
      id: 'empate',
      priority: 'high',
      updatedAt: '2026-01-03T00:00:00.000Z',
    };
    const orden = sortBookmarks([pendiente, hecho, empate], 'priority').map((b) => b.id);
    expect(orden).toEqual(['empate', 'hecho', 'pendiente']);
  });

  it('el criterio manual respeta position', () => {
    const a: Bookmark = { ...BASE, id: 'a', position: 5 };
    const b: Bookmark = { ...BASE, id: 'b', position: 1 };
    expect(sortBookmarks([a, b], 'manual').map((x) => x.id)).toEqual(['b', 'a']);
  });

  it('un enlace sin colocar va despues del colocado, aunque su position sea cero', () => {
    // `position` cero es el valor que escribe `newBookmark` y el default de la
    // columna, y significa "todavia no tiene sitio", no "el primero". Si se
    // ordenara por el numero crudo, cada enlace guardado desde hoy saltaria
    // encima de lo que la persona ya habia ordenado.
    const colocado: Bookmark = { ...BASE, id: 'colocado', position: 1 };
    const sinColocar: Bookmark = { ...BASE, id: 'sin-colocar', position: 0 };

    expect(sortBookmarks([sinColocar, colocado], 'manual').map((b) => b.id)).toEqual([
      'colocado',
      'sin-colocar',
    ]);
  });

  it('a igual position manda lo ultimo guardado', () => {
    // Sin esto el desempate de `manual` nunca se ejecuta: el test de arriba
    // usa posiciones distintas y no llega a el.
    const viejo: Bookmark = {
      ...BASE,
      id: 'viejo',
      position: 1,
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const nuevo: Bookmark = {
      ...BASE,
      id: 'nuevo',
      position: 1,
      updatedAt: '2026-01-03T00:00:00.000Z',
    };
    expect(sortBookmarks([viejo, nuevo], 'manual').map((x) => x.id)).toEqual(['nuevo', 'viejo']);
  });

  it('un payload viejo sin los campos nuevos se lee pendiente y sin prioridad', () => {
    const leido = withBookmarkDefaults({ ...BASE, completed: undefined, priority: undefined });
    expect(leido.completed).toBe(false);
    expect(leido.priority).toBe('none');
  });
});

describe('bookmarksEmptyKind', () => {
  it('distingue "no hay nada" de "esta todo hecho", y del filtro de hechos vacio', () => {
    /*
      El filtro dejo de ser un booleano: `pending` esconde los hechos, `done`
      esconde los pendientes y `all` no esconde nada. Cada modo tiene su vacio
      verdadero, porque decir "no tenes nada" en una vista donde lo que falta es
      justo lo que el filtro pide es borrar el trabajo de haber elegido el filtro.
    */
    // Pendientes: hay hechos escondidos, asi que la lista no esta vacía, esta terminada.
    expect(bookmarksEmptyKind(0, 3, 'pending')).toBe('all-done');
    // Hechos: no hay ninguno que mostrar, y eso no es "terminaste".
    expect(bookmarksEmptyKind(0, 0, 'done')).toBe('none-done');
    // Pendientes sin nada hecho: la lista esta de verdad vacía.
    expect(bookmarksEmptyKind(0, 0, 'pending')).toBe('empty');
    // Con filas a la vista no hay vacio que elegir.
    expect(bookmarksEmptyKind(2, 0, 'all')).toBe('none');
  });
});

describe('toCompletedFilter', () => {
  it('traduce los tres modos, y "todo" no es lo mismo que "pendientes"', () => {
    // El booleano viejo solo sabia decir "solo pendientes" o "sin opinion"; el
    // trio agrega "solo hechos". Confundir `undefined` con `false` es lo que
    // hacia que "Todo" se viera como "Pendientes".
    expect(toCompletedFilter('pending')).toBe(false);
    expect(toCompletedFilter('done')).toBe(true);
    expect(toCompletedFilter('all')).toBeUndefined();
  });
});

describe('un enlace hecho deja de esperar triage', () => {
  const enLaBandeja: Bookmark[] = [
    { ...BASE, id: 'pendiente', workspaceId: null, folderId: null, collectionId: null },
    {
      ...BASE,
      id: 'hecho',
      workspaceId: null,
      folderId: null,
      collectionId: null,
      completed: true,
    },
  ];

  it('la vista en pendientes lo esconde, y el badge no lo cuenta', () => {
    // La lista del inbox usa `applyBookmarkFilters` con la traduccion del trio,
    // y el badge usa `selectUnclassifiedBookmarks`: las dos tienen que coincidir
    // en que lo hecho no es trabajo pendiente, o el numero pide atencion por una
    // fila que la lista no muestra.
    const visibles = applyBookmarkFilters(enLaBandeja, {
      collectionId: 'unclassified',
      completed: toCompletedFilter('pending'),
    });
    expect(visibles.map((b) => b.id)).toEqual(['pendiente']);
    expect(selectUnclassifiedBookmarks(enLaBandeja).map((b) => b.id)).toEqual(['pendiente']);
  });

  it('el filtro en todo lo devuelve a la lista', () => {
    const visibles = applyBookmarkFilters(enLaBandeja, {
      collectionId: 'unclassified',
      completed: toCompletedFilter('all'),
    });
    expect(visibles.map((b) => b.id)).toEqual(['pendiente', 'hecho']);
  });
});

describe('selectUnclassifiedBookmarks', () => {
  it('cuenta solo vivos, sin coleccion, del espacio y pendientes', () => {
    const todos: Bookmark[] = [
      { ...BASE, id: 'libre', collectionId: null },
      { ...BASE, id: 'suelto', collectionId: null },
      { ...BASE, id: 'colocado', collectionId: 'c1' },
      { ...BASE, id: 'borrado', collectionId: null, deletedAt: '2026-02-01T00:00:00.000Z' },
      {
        ...BASE,
        id: 'hecho',
        collectionId: null,
        folderId: null,
        completed: true,
      },
      { ...BASE, id: 'otro-espacio', workspaceId: 'w2', collectionId: null, folderId: null },
    ];

    const vivos = selectUnclassifiedBookmarks(todos, 'w1').map((b) => b.id);

    // El colocado esta en una coleccion, el borrado es una tombstone, el de
    // otro espacio no es de este y el hecho ya no espera triage: el badge que
    // los cuente miente por cualquiera de los cuatro.
    expect(vivos).toEqual(['libre', 'suelto']);
  });

  it('borrar una coleccion sube el conteo', () => {
    // Review Focus #4 en su forma de datos: al borrar la coleccion sus 50
    // bookmarks quedan huerfanos (`collectionId` a null) y el badge pasa a 50.
    const huerfanos: Bookmark[] = Array.from({ length: 50 }, (_, i) => ({
      ...BASE,
      id: `huerfano-${i}`,
      folderId: null,
      collectionId: null,
    }));

    expect(selectUnclassifiedBookmarks(huerfanos, 'w1')).toHaveLength(50);
  });
});

describe("un bookmark sin espacio", () => {
  it("conserva el workspaceId nulo: no lo convierte en una cadena vacia", () => {
    // Un `""` no es ni un espacio ni "sin asignar": el inbox lo agrupaba bajo ninguna
    // cabecera y `AssignSheet` no sabia que el enlace estaba suelto.
    const sinEspacio = withBookmarkDefaults({ id: "b1", workspaceId: null, url: "https://a.co" });
    expect(sinEspacio.workspaceId).toBeNull();
    expect(withBookmarkDefaults({ id: "b2", url: "https://a.co" }).workspaceId).toBeNull();
  });

  it("y uno con espacio lo conserva tal cual", () => {
    expect(withBookmarkDefaults({ id: "b3", workspaceId: "ws-1" }).workspaceId).toBe("ws-1");
  });
});
