import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * El almacen de clave-valor va simulado, igual que en `session-cleanup.test.ts`
 * y `sync-engine.test.ts`: el de verdad importa `expo-sqlite/localStorage/install`,
 * que no se puede cargar en un test de node porque su punto de entrada es un
 * modulo interno de Expo. Un almacen en memoria responde lo mismo.
 */
const datos = new Map<string, string>();

vi.mock('../src/lib/storage/key-value', () => ({
  keyValueStore: {
    get: (key: string) => datos.get(key) ?? null,
    set: (key: string, value: string) => void datos.set(key, value),
    remove: (key: string) => void datos.delete(key),
    getJson: () => null,
    setJson: () => undefined,
  },
}));

import {
  hayHechosOcultos,
  readDoneFilter,
  readSortPreference,
  saveDoneFilter,
  saveSortPreference,
} from '../src/lib/bookmarks/preferences';

beforeEach(() => {
  // Cada test arranca con el almacen vacio: sin esto el segundo hereda lo que
  // guardo el primero y deja de probar el default.
  datos.clear();
});

describe('preferencias de bookmarks', () => {
  it('sin preferencia arranca en pendientes, y orden reciente', () => {
    expect(readDoneFilter()).toBe('pending');
    expect(readSortPreference()).toBe('recent');
  });

  it('migra la clave vieja: showDone true era "todo"', () => {
    /*
      La clave vieja era un booleano —`Mostrar hechos`— y el trio separa "solo
      hechos" de "todo". Un `true` significa que la persona ya habia elegido ver
      lo hecho **y lo pendiente**, que es exactamente `all`; leerlo como `done`
      esconderia los pendientes que antes veia.
    */
    datos.set('bookmarks.showDone', 'true');
    expect(readDoneFilter()).toBe('all');
  });

  it('la migracion deja la clave nueva escrita, y desde ahi manda ella', () => {
    // Sin escribirla, cada arranque volveria a depender del booleano viejo y la
    // migracion no terminaria nunca. Y una vez migrada, cambiar la vieja no
    // puede cambiar la vista.
    datos.set('bookmarks.showDone', 'true');
    expect(readDoneFilter()).toBe('all');
    expect(datos.get('bookmarks.doneFilter')).toBe('all');

    datos.set('bookmarks.showDone', 'false');
    expect(readDoneFilter()).toBe('all');
  });

  it('un showDone viejo apagado sigue siendo pendientes, y tambien se migra', () => {
    datos.set('bookmarks.showDone', 'false');
    expect(readDoneFilter()).toBe('pending');
    expect(datos.get('bookmarks.doneFilter')).toBe('pending');
  });

  it('la clave nueva gana sobre la vieja', () => {
    datos.set('bookmarks.showDone', 'true');
    datos.set('bookmarks.doneFilter', 'done');
    expect(readDoneFilter()).toBe('done');
  });

  it('lo guardado se lee de vuelta, y una clave nueva corrupta no rompe la vista', () => {
    saveDoneFilter('done');
    expect(readDoneFilter()).toBe('done');

    saveDoneFilter('all');
    expect(readDoneFilter()).toBe('all');

    // Una preferencia vieja o corrupta es una preferencia que se puede ignorar,
    // no una lista que no se puede dibujar.
    datos.set('bookmarks.doneFilter', 'archivados');
    expect(readDoneFilter()).toBe('pending');

    saveSortPreference('manual');
    expect(readSortPreference()).toBe('manual');

    saveSortPreference('priority');
    expect(readSortPreference()).toBe('priority');
  });

  it('un orden guardado que no esta en la escala se lee como reciente', () => {
    datos.set('bookmarks.sort', 'urgent');
    expect(readSortPreference()).toBe('recent');
  });

  it('solo hay hechos ocultos en pendientes, y solo si hay alguno', () => {
    // La regla la comparten el embudo, la franja y la descripcion de la hoja:
    // en hechos o en todo no se esconde nada, y con cero hechos tampoco hay
    // numero que decir.
    expect(hayHechosOcultos('pending', 3)).toBe(true);
    expect(hayHechosOcultos('pending', 0)).toBe(false);
    expect(hayHechosOcultos('done', 3)).toBe(false);
    expect(hayHechosOcultos('all', 3)).toBe(false);
  });
});
