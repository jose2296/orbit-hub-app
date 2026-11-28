import { describe, expect, it, vi } from 'vitest';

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
  readShowDonePreference,
  readSortPreference,
} from '../src/lib/bookmarks/preferences';

describe('preferencias de bookmarks', () => {
  it('sin nada guardado arranca con los hechos ocultos y orden reciente', () => {
    expect(readShowDonePreference()).toBe(false);
    expect(readSortPreference()).toBe('recent');
  });
});
