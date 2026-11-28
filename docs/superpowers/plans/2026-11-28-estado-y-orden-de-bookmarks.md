# Estado, prioridad y orden de bookmarks — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** que un enlace guardado se pueda marcar como hecho, priorizar con la escala que la app ya usa, y ordenar el listado por tres criterios, con los hechos ocultos por defecto.

**Architecture:** dos columnas nuevas en `bookmarks` (`completed boolean`, `priority varchar(8)`), sin entidad sincronizable nueva. El servidor ya sabe castear y acotar los dos campos en `sanitisePayload`; falta declararlos escribibles para `bookmark` y leerlos en la creación. En el cliente, el filtro y el orden son funciones puras en `use-bookmarks.ts`, la preferencia de vista vive en `keyValueStore`, y el estado se escribe por `updateBookmarkAction`.

**Tech Stack:** TypeScript, Zod (`packages/contracts`), Drizzle + PostgreSQL, Vitest, Expo Router / React Native, i18n propio.

**Spec:** `docs/superpowers/specs/2026-11-28-estado-y-orden-de-bookmarks-design.md`

## Global Constraints

- El ancho de una columna de contrato sale de `apps/api/src/db/content-schema.ts`, nunca de un número inventado en el contrato: un contrato más ancho que su columna falla en el `INSERT`, en producción, con un error que no nombra el campo.
- `priority` se importa de `prioritySchema` (`packages/contracts/src/workspace.ts:371`). No se agrega un `z.enum` nuevo: ya hay dos copias de esa lista y no va una tercera.
- Ningún campo nuevo se sincroniza como entidad: `bookmark` ya está en `syncEntitySchema` y este trabajo no la toca.
- La preferencia de vista (mostrar hechos, criterio de orden) es del dispositivo y no se sincroniza.
- Los textos de prioridad son los de `items.priority.*`, que ya existen. No se duplican.
- Comandos de cierre del repo: `npm run typecheck`, `npm run test`, `npm run check`, desde la raíz.
- No se commitea con atribución a IA; Conventional Commits.

## Review Focus

1. **Un payload viejo en la caché sin `completed` ni `priority`.** Se espera `false` y `'none'`, no `undefined`: con `undefined` el filtro deja visible lo que debería ocultar. Lo fija el test de `withBookmarkDefaults` en la tarea 3.
2. **Marcar hecho en el inbox no debe reordenar la lista.** Se espera que la fila desaparezca, nunca que salte al tope debajo del dedo. Lo fija el test de filtro + orden de la tarea 3 y la preferencia compartida de la tarea 6.
3. **Un cliente viejo manda `priority: "urgent"`.** Se espera `'none'` guardado, no un `rejected` ni un `500` de `varchar(8)`. Lo fija el test de sync de la tarea 2.
4. **Una colección donde ya está todo hecho.** Se espera "está todo leído" con el botón de mostrar, no "sin enlaces todavía". Lo fija el test de `bookmarksEmptyKind` en la tarea 5.
5. **Sin `localStorage` (modo privado, primer arranque).** Se espera `showDone: false` y orden `recent`, nunca una excepción. Lo fija el test de la tarea 3.

---

### Task 1: Contrato, columna y defaults de lectura

**Files:**
- Modify: `packages/contracts/src/bookmarks.ts:89-115`
- Modify: `apps/api/src/db/content-schema.ts:522-556`
- Create: migración nueva en `apps/api/drizzle/` (generada, no escrita a mano)
- Modify: `apps/mobile/src/hooks/use-bookmarks.ts:16-59`
- Test: `apps/api/test/bookmarks-contracts.test.ts`

**Interfaces:**
- Consumes: `prioritySchema` de `packages/contracts/src/workspace.ts:371`.
- Produces: `Bookmark` gana `completed: boolean` y `priority: Priority`; `bookmarkSchema` los defaulta a `false` y `'none'`; `withBookmarkDefaults` los lee con esos mismos defaults.

- [ ] **Step 1: Write the failing test**

En `apps/api/test/bookmarks-contracts.test.ts`, dentro del `describe` existente:

```ts
it('un bookmark sin completed ni priority arranca pendiente y sin prioridad', () => {
  const parsed = bookmarkSchema.parse({
    id: crypto.randomUUID(),
    version: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    deletedAt: null,
    workspaceId: crypto.randomUUID(),
    folderId: null,
    collectionId: null,
    url: 'https://example.com/articulo',
    position: 0,
    role: 'editor',
    shared: false,
  });

  expect(parsed.completed).toBe(false);
  expect(parsed.priority).toBe('none');
});

it('rechaza una prioridad que no esta en la escala', () => {
  expect(() =>
    bookmarkSchema.parse({
      id: crypto.randomUUID(),
      version: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      deletedAt: null,
      workspaceId: crypto.randomUUID(),
      folderId: null,
      collectionId: null,
      url: 'https://example.com/articulo',
      position: 0,
      role: 'editor',
      shared: false,
      priority: 'urgent',
    }),
  ).toThrow();
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd apps/api && npx vitest run test/bookmarks-contracts.test.ts`
Expected: FAIL — `parsed.completed` es `undefined` y `priority: 'urgent'` no lanza.

- [ ] **Step 3: Implement**

En `packages/contracts/src/bookmarks.ts`, importar `prioritySchema` desde `./workspace.js` (el archivo ya importa `nodeAccessSchema` y `TAG_MAX` de ahí) y extender el schema:

```ts
    completed: z.boolean().default(false),
    priority: prioritySchema.default('none'),
```

En `apps/api/src/db/content-schema.ts`, dentro de `bookmarks` (después de `position`):

```ts
    completed: boolean('completed').notNull().default(false),
    priority: varchar('priority', { length: 8 })
      .$type<BookmarkPriority>()
      .notNull()
      .default('none'),
```

`BookmarkPriority` se importa del contrato en ese archivo, igual que `BookmarkExtractionStateName`. El ancho `8` es el de `list_items.priority` (`content-schema.ts:431`): no se inventa.

- [ ] **Step 4: Generate the migration**

Run: `cd apps/api && npm run db:generate`
Expected: un archivo nuevo en `apps/api/drizzle/` con dos `ALTER TABLE "bookmarks" ADD COLUMN`. Leerlo y confirmar que no toca ninguna otra tabla y que los dos defaults están.

- [ ] **Step 5: Implement the read defaults**

En `apps/mobile/src/hooks/use-bookmarks.ts`, dentro de `withBookmarkDefaults`, junto a `position`:

```ts
    completed: record.completed === true,
    priority:
      record.priority === 'low' || record.priority === 'medium' || record.priority === 'high'
        ? record.priority
        : 'none',
```

- [ ] **Step 6: Run test to verify it passes**

Run: `cd apps/api && npx vitest run test/bookmarks-contracts.test.ts && cd ../.. && npm run typecheck`
Expected: PASS en los dos.

- [ ] **Step 7: Commit**

```bash
git add packages/contracts/src/bookmarks.ts apps/api/src/db/content-schema.ts apps/api/drizzle apps/mobile/src/hooks/use-bookmarks.ts apps/api/test/bookmarks-contracts.test.ts
git commit -m "feat(bookmarks): completed y priority en contrato y esquema"
```

---

### Task 2: El servidor acepta los dos campos

**Files:**
- Modify: `apps/api/src/db/constants.ts:218`
- Modify: `apps/api/src/modules/sync/sync-service.ts:1189-1290` (caso `bookmark`, solo el objeto `fila`)
- Test: `apps/api/test/bookmarks-sync.test.ts`

**Interfaces:**
- Consumes: `sanitisePayload` ya tiene las ramas `completed` (`value === true`) y `priority` (valida contra `['none','low','medium','high']` y cae a `'none'`) en `sync-service.ts:354-364`; no se tocan.
- Produces: un push de `update` con esos campos los persiste; un pull los devuelve.

- [ ] **Step 1: Write the failing test**

En `apps/api/test/bookmarks-sync.test.ts`, siguiendo el helper de push que ya usa el archivo:

```ts
it('guarda el estado y la prioridad de un bookmark', async () => {
  const { id } = await crearBookmarkDePrueba();

  await push(id, { completed: true, priority: 'high' });

  const fila = await leerBookmark(id);
  expect(fila.completed).toBe(true);
  expect(fila.priority).toBe('high');
});

it('una prioridad desconocida cae a none en vez de tumbar el push', async () => {
  const { id } = await crearBookmarkDePrueba();

  const resultado = await push(id, { priority: 'urgent' });

  expect(resultado.status).toBe('applied');
  expect((await leerBookmark(id)).priority).toBe('none');
});
```

Si el archivo no tiene helpers con esos nombres, se usan los que ya tenga para crear un bookmark y hacer un push de `update`; no se agregan utilidades nuevas.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd apps/api && npx vitest run test/bookmarks-sync.test.ts`
Expected: FAIL — `fila.completed` es `false` porque el allow-list tira el campo y el push responde `applied` sin escribir.

- [ ] **Step 3: Implement**

En `apps/api/src/db/constants.ts:218`, agregar los dos al array de `bookmark`:

```ts
  bookmark: [
    'url',
    'title',
    'workspaceId',
    'collectionId',
    'folderId',
    'tags',
    'position',
    'completed',
    'priority',
  ],
```

En `sync-service.ts`, dentro del `case 'bookmark'`, en el objeto `fila` que se inserta:

```ts
            completed: payload['completed'] === true,
            priority: ['none', 'low', 'medium', 'high'].includes(String(payload['priority']))
              ? (payload['priority'] as 'none' | 'low' | 'medium' | 'high')
              : ('none' as const),
```

La coerción es la misma regla que el sanitizador; se repite acá porque la creación no pasa por el sanitizador, construye `fila` campo por campo.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd apps/api && npx vitest run test/bookmarks-sync.test.ts test/bookmark-workspace-move.test.ts`
Expected: PASS los dos. El segundo existe porque el allow-list ya se rompió una vez y tiene su propio guard; si se pone rojo, se rompió el orden del array o se duplicó una clave.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/db/constants.ts apps/api/src/modules/sync/sync-service.ts apps/api/test/bookmarks-sync.test.ts
git commit -m "feat(api): bookmarks persisten completed y priority via sync"
```

---

### Task 3: Filtro, orden y preferencia (funciones puras)

**Files:**
- Modify: `apps/mobile/src/hooks/use-bookmarks.ts:87-129`
- Create: `apps/mobile/src/lib/bookmarks/preferences.ts`
- Test: `apps/mobile/test/use-bookmarks.test.ts`, `apps/mobile/test/bookmark-preferences.test.ts`

**Interfaces:**
- Consumes: `Bookmark` de la tarea 1; `keyValueStore` (`apps/mobile/src/lib/storage/key-value.ts`).
- Produces:
  - `BookmarkFilters.completed?: boolean` (`undefined` = sin opinión)
  - `type BookmarkSortMode = 'recent' | 'manual' | 'priority'`, definido en `preferences.ts` (es una preferencia y el módulo de preferencias es el que la guarda; el hook y las pantallas lo importan de ahí, nunca al revés)
  - `sortBookmarks(bookmarks: Bookmark[], mode: BookmarkSortMode = 'recent'): Bookmark[]`
  - `readShowDonePreference(): boolean`, `saveShowDonePreference(value: boolean): void`
  - `readSortPreference(): BookmarkSortMode`, `saveSortPreference(mode: BookmarkSortMode): void`
  - `useBookmarkView(bookmarks: Bookmark[])` en `apps/mobile/src/hooks/use-bookmark-view.ts`: `{ visible, hiddenDone, showDone, setShowDone, sort, setSort }`. Existe para que la colección y el inbox no tengan dos copias de la misma composición; las tareas 5 y 6 lo consumen y no vuelven a escribir ese cableado.

- [ ] **Step 1: Write the failing tests**

En `apps/mobile/test/use-bookmarks.test.ts`, un `describe` nuevo:

```ts
describe('estado y orden', () => {
  const hecho: Bookmark = { ...BASE, id: 'hecho', completed: true, priority: 'high' };
  const pendiente: Bookmark = { ...BASE, id: 'pendiente', completed: false, priority: 'low' };

  it('filtra los hechos cuando se pide solo pendientes', () => {
    expect(applyBookmarkFilters([hecho, pendiente], { completed: false })).toEqual([pendiente]);
  });

  it('sin opinion sobre el estado devuelve los dos', () => {
    expect(applyBookmarkFilters([hecho, pendiente], {}).map((b) => b.id)).toEqual([
      'hecho',
      'pendiente',
    ]);
  });

  it('ordena por prioridad y desempata por lo ultimo guardado', () => {
    const empate: Bookmark = { ...BASE, id: 'empate', priority: 'high' as const };
    const orden = sortBookmarks([pendiente, hecho, empate], 'priority').map((b) => b.id);
    expect(orden.slice(0, 2).sort()).toEqual(['empate', 'hecho']);
    expect(orden[2]).toBe('pendiente');
  });

  it('el criterio manual respeta position', () => {
    const a: Bookmark = { ...BASE, id: 'a', position: 5 };
    const b: Bookmark = { ...BASE, id: 'b', position: 1 };
    expect(sortBookmarks([a, b], 'manual').map((x) => x.id)).toEqual(['b', 'a']);
  });

  it('un payload viejo sin los campos nuevos se lee pendiente y sin prioridad', () => {
    const leido = withBookmarkDefaults({ ...BASE, completed: undefined, priority: undefined });
    expect(leido.completed).toBe(false);
    expect(leido.priority).toBe('none');
  });
});
```

En `apps/mobile/test/bookmark-preferences.test.ts`:

```ts
import { describe, expect, it } from 'vitest';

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
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd apps/mobile && npx vitest run test/use-bookmarks.test.ts test/bookmark-preferences.test.ts`
Expected: FAIL — `applyBookmarkFilters` ignora `completed`, `sortBookmarks` no acepta segundo argumento, y el módulo de preferencias no existe.

- [ ] **Step 3: Implement `applyBookmarkFilters` y `sortBookmarks`**

En `use-bookmarks.ts`, agregar `completed?: boolean` a `BookmarkFilters` y, dentro del `filter`, después del bloque de `collectionId`:

```ts
    if (filters.completed !== undefined && bookmark.completed !== filters.completed) {
      return false;
    }
```

Reemplazar `sortBookmarks` por (y traer el tipo con `import type { BookmarkSortMode } from "@/lib/bookmarks/preferences"`):

```ts
const PRIORITY_RANK: Record<Bookmark['priority'], number> = {
  none: 0,
  low: 1,
  medium: 2,
  high: 3,
};

export function sortBookmarks(
  bookmarks: Bookmark[],
  mode: BookmarkSortMode = 'recent',
): Bookmark[] {
  const copy = [...bookmarks];
  switch (mode) {
    case 'manual':
      return copy.sort((a, b) => a.position - b.position || b.updatedAt.localeCompare(a.updatedAt));
    case 'priority':
      return copy.sort(
        (a, b) =>
          PRIORITY_RANK[b.priority] - PRIORITY_RANK[a.priority] ||
          b.updatedAt.localeCompare(a.updatedAt),
      );
    default:
      return copy.sort(
        (a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.title.localeCompare(b.title),
      );
  }
}
```

El criterio `recent` **no se toca**: el test existente que dice "por `updatedAt` descendente, no por `createdAt`" sigue verde, y es una decisión deliberada del repo.

- [ ] **Step 4: Implement the preference module**

`apps/mobile/src/lib/bookmarks/preferences.ts`:

```ts
import { keyValueStore } from "@/lib/storage/key-value";

export type BookmarkSortMode = "recent" | "manual" | "priority";

const SHOW_DONE_KEY = "bookmarks.showDone";
const SORT_KEY = "bookmarks.sort";

export function readShowDonePreference(): boolean {
  return keyValueStore.get(SHOW_DONE_KEY) === "true";
}

export function saveShowDonePreference(value: boolean): void {
  keyValueStore.set(SHOW_DONE_KEY, value ? "true" : "false");
}

export function readSortPreference(): BookmarkSortMode {
  const stored = keyValueStore.get(SORT_KEY);
  return stored === "manual" || stored === "priority" ? stored : "recent";
}

export function saveSortPreference(mode: BookmarkSortMode): void {
  keyValueStore.set(SORT_KEY, mode);
}
```

- [ ] **Step 5: Implement `useBookmarkView`**

`apps/mobile/src/hooks/use-bookmark-view.ts`: estado de vista con las preferencias como valor inicial, y las tres piezas puras compuestas. `setShowDone` y `setSort` escriben la preferencia **y** actualizan el estado, para que un cambio de pantalla no pierda el gesto.

```ts
export function useBookmarkView(bookmarks: Bookmark[]) {
  const [showDone, setShowDoneState] = useState(readShowDonePreference);
  const [sort, setSortState] = useState<BookmarkSortMode>(readSortPreference);

  const visible = useMemo(
    () =>
      sortBookmarks(
        applyBookmarkFilters(bookmarks, { completed: showDone ? undefined : false }),
        sort,
      ),
    [bookmarks, showDone, sort],
  );
  const hiddenDone = useMemo(() => bookmarks.filter((b) => b.completed).length, [bookmarks]);

  const setShowDone = (value: boolean) => {
    saveShowDonePreference(value);
    setShowDoneState(value);
  };
  const setSort = (value: BookmarkSortMode) => {
    saveSortPreference(value);
    setSortState(value);
  };

  return { visible, hiddenDone, showDone, setShowDone, sort, setSort };
}
```

- [ ] **Step 6: Run tests to verify they pass**

Run: `cd apps/mobile && npx vitest run test/use-bookmarks.test.ts test/bookmark-preferences.test.ts`
Expected: PASS, incluido el test viejo de `updatedAt`.

- [ ] **Step 7: Commit**

```bash
git add apps/mobile/src/hooks/use-bookmarks.ts apps/mobile/src/hooks/use-bookmark-view.ts apps/mobile/src/lib/bookmarks/preferences.ts apps/mobile/test/use-bookmarks.test.ts apps/mobile/test/bookmark-preferences.test.ts
git commit -m "feat(mobile): filtro por estado, tres ordenes y preferencia de vista"
```

---

### Task 4: La fila sabe su estado y su prioridad

**Files:**
- Modify: `apps/mobile/src/components/bookmarks/link-row.tsx:69-160`
- Modify: `apps/mobile/src/lib/lists/item-presentation.ts:81` (exportar `PRIORITY_ICON`)
- Modify: `apps/mobile/src/components/lists/task-row.tsx:29` (importar en vez de declarar)
- Modify: `apps/mobile/src/lib/bookmarks/actions.ts:105-147`
- Create: `apps/mobile/src/lib/bookmarks/changes.ts`
- Modify: `apps/mobile/src/lib/i18n/dictionaries.ts`
- Test: `apps/mobile/test/bookmark-changes.test.ts` (archivo nuevo; la fila se verifica a mano)

**Interfaces:**
- Consumes: `updateBookmarkAction(input: { id: string; baseVersion: number } & BookmarkChanges)` (`actions.ts:133`).
- Produces:
  - `BookmarkChanges.completed?: boolean` y `BookmarkChanges.priority?: Priority` (en `changes.ts`, que `actions.ts` re-exporta)
  - `toggleBookmarkDone(bookmark: Bookmark): Promise<void>`
  - `LinkRowProps.onToggleDone?: () => void` — la fila no escribe, el llamador decide.

- [ ] **Step 1: Write the failing test**

`cambiosDeBookmark` vive en un módulo propio, `lib/bookmarks/changes.ts`, y no en `actions.ts`: `actions.ts` importa el motor offline, que arrastra `expo-sqlite` y `expo-crypto`, y un test que importa ese archivo tiene que mockear medio runtime antes de probar un mapa de claves. `actions.ts` re-exporta el tipo y la función, así que ningún llamador cambia.

En `apps/mobile/test/bookmark-changes.test.ts`:

```ts
import { describe, expect, it } from 'vitest';

import { cambiosDeBookmark } from '../src/lib/bookmarks/changes';

describe('los cambios que se escriben de un bookmark', () => {
  it('manda completed y priority solo cuando vienen definidos', () => {
    expect(cambiosDeBookmark({ completed: true })).toEqual({ completed: true });
    expect(cambiosDeBookmark({ priority: 'high' })).toEqual({ priority: 'high' });
    expect(cambiosDeBookmark({})).toEqual({});
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd apps/mobile && npx vitest run test/bookmark-changes.test.ts`
Expected: FAIL — el módulo `lib/bookmarks/changes` no existe.

- [ ] **Step 3: Implement the write path**

En `lib/bookmarks/changes.ts`, mover ahí la interfaz `BookmarkChanges` con los dos campos nuevos y la función:

```ts
  completed?: boolean;
  priority?: Priority;
```

`cambiosDeBookmark` es el cuerpo de `cambios` que hoy está dentro de `updateBookmarkAction`, con las dos líneas nuevas. En `actions.ts`, importar `cambiosDeBookmark` y usarlo, y re-exportar `BookmarkChanges` para no tocar a los llamadores.

Extraer el armado del payload a una función exportada y usarla en `updateBookmarkAction`:

```ts
export function cambiosDeBookmark(input: BookmarkChanges): Record<string, unknown> {
  const cambios: Record<string, unknown> = {};
  if (input.url !== undefined) cambios["url"] = input.url;
  if (input.title !== undefined) cambios["title"] = input.title;
  if (input.workspaceId !== undefined) cambios["workspaceId"] = input.workspaceId;
  if (input.folderId !== undefined) cambios["folderId"] = input.folderId;
  if (input.collectionId !== undefined) cambios["collectionId"] = input.collectionId;
  if (input.tags !== undefined) cambios["tags"] = input.tags;
  if (input.completed !== undefined) cambios["completed"] = input.completed;
  if (input.priority !== undefined) cambios["priority"] = input.priority;
  return cambios;
}

export async function toggleBookmarkDone(bookmark: Bookmark): Promise<void> {
  await updateBookmarkAction({
    id: bookmark.id,
    baseVersion: bookmark.version,
    completed: !bookmark.completed,
  });
}
```

- [ ] **Step 4: Export the shared priority icon map**

En `item-presentation.ts`, al lado de `PRIORITY_TONE`:

```ts
export const PRIORITY_ICON: Record<Exclude<Priority, "none">, IconName> = { /* mover el mapa de task-row.tsx tal cual */ };
```

En `task-row.tsx`, borrar el mapa local y traerlo del import que ya trae `PRIORITY_TONE`.

- [ ] **Step 5: Implement the row**

`LinkRowProps` gana `onToggleDone?: () => void`. En la fila, antes del título:

```tsx
{onToggleDone ? (
  <Pressable
    testID={`${testID}-done`}
    accessibilityRole="checkbox"
    accessibilityState={{ checked: bookmark.completed }}
    accessibilityLabel={t("bookmarks.markDone")}
    onPress={onToggleDone}
    hitSlop={theme.spacing.xs}
  >
    <Icon
      name={bookmark.completed ? "checkmark-circle" : "ellipse-outline"}
      size={20}
      color={bookmark.completed ? theme.colors.accent : theme.colors.textMuted}
    />
  </Pressable>
) : null}
```

El título se pinta con `theme.colors.textMuted` cuando `bookmark.completed`. La insignia de prioridad se monta solo si `bookmark.priority !== "none"`, con `PRIORITY_TONE[priority]` y `PRIORITY_ICON[priority]`, y `t(\`items.priority.${priority}\`)`, igual que `task-row.tsx:292-297`.

- [ ] **Step 6: Run tests and typecheck**

Run: `cd apps/mobile && npx vitest run test/bookmark-changes.test.ts test/use-bookmarks.test.ts && cd ../.. && npm run typecheck`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add apps/mobile/src/components/bookmarks/link-row.tsx apps/mobile/src/lib/lists/item-presentation.ts apps/mobile/src/components/lists/task-row.tsx apps/mobile/src/lib/bookmarks/actions.ts apps/mobile/src/lib/bookmarks/changes.ts apps/mobile/src/lib/i18n/dictionaries.ts apps/mobile/test/bookmark-changes.test.ts
git commit -m "feat(mobile): la fila de enlace muestra estado y prioridad"
```

---

### Task 5: La colección esconde lo hecho y se puede ordenar

**Files:**
- Modify: `apps/mobile/src/app/(app)/collection/[collectionId].tsx:190-266`
- Modify: `apps/mobile/src/lib/content-order.ts` (agregar `toRow.bookmark`)
- Test: `apps/mobile/test/use-bookmarks.test.ts`

**Interfaces:**
- Consumes: `readShowDonePreference`, `saveShowDonePreference`, `readSortPreference`, `saveSortPreference` (tarea 3); `toggleBookmarkDone` (tarea 4); `BookmarkSortMode`; `saveContentOrder(changed: ContentRow[], before: Map<string, number>)` (`lib/content-order-save.ts:52`); `ReorderSheet` (`components/ui/reorder-sheet.tsx`).
- Produces: `bookmarksEmptyKind(visibleCount: number, hiddenDoneCount: number): 'none' | 'empty' | 'all-done'`.

- [ ] **Step 1: Write the failing test**

En `apps/mobile/test/use-bookmarks.test.ts`:

```ts
describe('bookmarksEmptyKind', () => {
  it('distingue "no hay nada" de "esta todo hecho"', () => {
    expect(bookmarksEmptyKind(0, 0)).toBe('empty');
    expect(bookmarksEmptyKind(0, 3)).toBe('all-done');
    expect(bookmarksEmptyKind(2, 3)).toBe('none');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd apps/mobile && npx vitest run test/use-bookmarks.test.ts`
Expected: FAIL — `bookmarksEmptyKind` no existe.

- [ ] **Step 3: Implement the pure helper**

En `use-bookmarks.ts`:

```ts
export function bookmarksEmptyKind(
  visibleCount: number,
  hiddenDoneCount: number,
): "none" | "empty" | "all-done" {
  if (visibleCount > 0) return "none";
  return hiddenDoneCount > 0 ? "all-done" : "empty";
}
```

- [ ] **Step 4: Wire the screen**

En `[collectionId].tsx`, el hook de vista reemplaza el cableado manual (el de la tarea 3):

```tsx
const { bookmarks: todos } = useBookmarks({ collectionId: collectionId ?? NINGUNA_COLECCION });
const { visible: bookmarks, hiddenDone: ocultos, showDone, setShowDone, sort, setSort } =
  useBookmarkView(todos);
```

El comentario de las líneas 213-220 que prohíbe un `.sort` local se reemplaza: el criterio ya no es un segundo criterio escondido, es uno elegido por la persona y aplicado por la función pura.

Cabecera: un `Button` con `icon="funnel-outline"` que abre una hoja de dos secciones — "Mostrar hechos" (toggle) y tres opciones de orden — y escribe la preferencia en cada cambio con `saveShowDonePreference` / `saveSortPreference`.

Cuerpo: `bookmarksEmptyKind(bookmarks.length, showDone ? 0 : ocultos)` elige entre `bookmarks.empty.title` + `bookmarks.empty.body` (lo que ya hay) y un vacío nuevo `bookmarks.allDone.title` + `bookmarks.allDone.body`. La fila usa `onToggleDone={() => void toggleBookmarkDone(bookmark)}`.

- [ ] **Step 5: Implementar el reordenar manual**

`lib/content-order.ts` no tiene `toRow.bookmark` aunque el union `ContentRow` ya incluye `"bookmark"`. Agregarlo:

```ts
  bookmark: (bookmark: Bookmark): ContentRow => ({
    kind: "bookmark",
    id: bookmark.id,
    name: tituloDeBookmark(bookmark),
    position: bookmark.position ?? 0,
    createdAt: String(bookmark.createdAt ?? ""),
    folderId: bookmark.folderId ?? null,
    icon: null,
  }),
```

En la pantalla, con el mismo `ReorderSheet` que montan `list/[listId].tsx` y `board/[listId].tsx`:

```tsx
<ReorderSheet
  open={reorderOpen}
  onClose={() => setReorderOpen(false)}
  title={t("order.reorder")}
  hint={t("order.reorderHint")}
  rows={ordenManual.map((b) => ({ id: b.id, title: tituloDeBookmark(b) }))}
  onMove={async (_id, _delta, order) => {
    const antes = new Map(todos.map((b) => [b.id, b.position]));
    const filas = order
      .map((id) => todos.find((b) => b.id === id))
      .filter((b): b is Bookmark => b !== undefined)
      .map(toRow.bookmark);
    await saveContentOrder(filas, antes);
  }}
/>
```

`ordenManual` son **todos** los bookmarks de la colección en orden manual, hechos incluidos: el orden manual es una propiedad de la colección y no de la mitad visible, la misma regla que el comentario de `list/[listId].tsx:1015-1022` explica para las tareas. **Y `position: 0` significa "sin colocar" y va al final**, como `PLACED_AFTER` en `content-order.ts:110-121`: ordenar por `position` ascendente a secas pone arriba de todo cada enlace recién guardado, que es el valor por defecto de la columna. El botón "Reordenar" aparece en la hoja de filtros junto al toggle y al criterio, y no en la cabecera: ya hay un botón ahí, el fit de los dos iconos es exacto, y dos iconos sin texto en una cabecera de móvil son dos iconos que nadie distingue.

- [ ] **Step 6: Run tests and verify on the web**

Run: `cd apps/mobile && npx vitest run test/use-bookmarks.test.ts`
Expected: PASS.

Manual: `npm run start:web` en `apps/mobile` (o el script de la raíz), abrir una colección con al menos un enlace hecho, comprobar en claro y oscuro: se oculta, el botón lo muestra, el orden cambia, y con todo hecho aparece el vacío de "todo leído".

- [ ] **Step 7: Commit**

```bash
git add "apps/mobile/src/app/(app)/collection/[collectionId].tsx" apps/mobile/src/hooks/use-bookmarks.ts apps/mobile/src/lib/content-order.ts apps/mobile/src/lib/i18n/dictionaries.ts apps/mobile/test/use-bookmarks.test.ts
git commit -m "feat(mobile): coleccion filtra hechos, ordena por criterio y se reordena"
```

---

### Task 6: Inbox y detalle

**Files:**
- Modify: `apps/mobile/src/app/(app)/bookmarks.tsx:120-140`
- Modify: `apps/mobile/src/app/(app)/bookmark/[bookmarkId].tsx:135`
- Modify: `apps/mobile/src/lib/i18n/dictionaries.ts`

**Interfaces:**
- Consumes: `readShowDonePreference`, `sortBookmarks`, `bookmarksEmptyKind` (tareas 3 y 5); `toggleBookmarkDone` (tarea 4); `useHeaderAction` (ya importado en el detalle, línea 11).
- Produces: nada que consuma otra tarea.

- [ ] **Step 1: Implement the inbox**

Mismo patrón que la tarea 5, con el hook de la tarea 3 y sin volver a escribir el cableado: `useBookmarks({ workspaceId })` para leer, y `useBookmarkView(todos)` para lo visible, el conteo de ocultos, el toggle y el criterio. La cabecera suma el mismo botón de filtro/orden. Si el listado queda vacío con hechos ocultos, el vacío dice "todo leído".

- [ ] **Step 2: Implement the detail header**

`useHeaderAction` ya se llama con `accionCabecera`. Sumar un segundo botón a esa acción:

```tsx
<Button
  testID="bookmark-done-button"
  label={t("bookmarks.markDone")}
  variant="ghost"
  size="sm"
  icon={bookmark.completed ? "checkmark-circle" : "ellipse-outline"}
  iconOnly
  fullWidth={false}
  onPress={() => void toggleBookmarkDone(bookmark)}
/>
```

- [ ] **Step 3: Verify**

Run: `npm run typecheck`
Expected: PASS.

Manual: marcar hecho desde el detalle y volver a la colección; la fila ya no está y el contador de ocultos sube.

- [ ] **Step 4: Commit**

```bash
git add "apps/mobile/src/app/(app)/bookmarks.tsx" "apps/mobile/src/app/(app)/bookmark/[bookmarkId].tsx" apps/mobile/src/lib/i18n/dictionaries.ts
git commit -m "feat(mobile): inbox y detalle respetan el estado del enlace"
```

---

### Task 7: La prioridad se elige desde el menu

**Files:**
- Modify: `apps/mobile/src/lib/menus/registry.tsx:263-534`
- Modify: `apps/mobile/src/components/menus/entity-menu-sheet.tsx:41-60, 813-880`
- Modify: `apps/mobile/src/lib/menus/bookmark.ts:78-98`
- Create: `apps/mobile/src/components/menus/pages/priority-page.tsx`
- Modify: `apps/mobile/src/lib/i18n/dictionaries.ts`

**Interfaces:**
- Consumes: `Priority` de `@orbit-hub/contracts`; `PRIORITY_TONE` (`item-presentation.ts:81`); `updateBookmarkAction`.
- Produces: `MenuHandlers.prioridad?: (priority: Priority) => void | Promise<void>`; `MenuPageId` gana `"priority"`; `PriorityPage({ value, onPick, trabajando })`.

- [ ] **Step 1: Add the page component**

`priority-page.tsx` pinta cuatro botones — `none | low | medium | high` — con el mismo lenguaje que `item-edit-sheet.tsx:946-1010`: `t(\`items.priority.${option}\`)`, `PRIORITY_TONE[option]`, y marca el activo. No reusa `ItemEditSheet`: ese selector vive dentro de un borrador de tarea.

- [ ] **Step 2: Declare the action**

En `registry.tsx`, en `ACCIONES`:

```ts
  priority: {
    id: "priority",
    labelKey: "bookmarks.priority",
    icon: "flag-outline",
    disponible: (ctx) => ctx.kind === "bookmark",
    destino: { tipo: "pagina", page: "priority" },
  },
```

En `ORDEN_POR_KIND.bookmark` (línea 534), insertar `"priority"` después de `"classify"`. Añadir `"priority"` al union `MenuPageId` y a la unión `MenuHandlerName` si el destino lo exige.

- [ ] **Step 3: Wire the sheet**

En `entity-menu-sheet.tsx`, junto a los otros `pagina === "..."`:

```tsx
{pagina === "priority" ? (
  <PriorityPage
    value={ctx.kind === "bookmark" ? ctx.entity.priority : "none"}
    trabajando={trabajando}
    onPick={(priority) => void correrEnLaPagina(() => handler(priority), otraVez)}
  />
) : null}
```

`correrEnLaPagina` y no `correr`: elegir prioridad no cierra el menu, igual que elegir icono. `MenuContext.entity` es un tipo compartido que no conoce el contrato de ninguna entidad, así que el campo se declara **opcional** —`priority?: Priority`— con el mismo criterio que `caps.openOriginal`, que solo existe donde hay una URL: el registro lo lee y un kind que no lo trae simplemente no dibuja esa página. Se rellena en `menuCtxDeBookmark` (`lib/menus/bookmark.ts:46-60`).

- [ ] **Step 4: Add the handler**

En `handlersDeBookmark`:

```ts
    prioridad: (priority) =>
      updateBookmarkAction({ id: bookmark.id, baseVersion: bookmark.version, priority }),
```

- [ ] **Step 5: Verify**

Run: `npm run typecheck && npm run test`
Expected: PASS.

Manual: abrir el menu de un enlace, elegir "alta", ver el chip en la fila y el orden por prioridad moverlo.

- [ ] **Step 6: Commit**

```bash
git add apps/mobile/src/lib/menus/registry.tsx apps/mobile/src/components/menus/entity-menu-sheet.tsx apps/mobile/src/lib/menus/bookmark.ts apps/mobile/src/components/menus/pages/priority-page.tsx apps/mobile/src/lib/i18n/dictionaries.ts
git commit -m "feat(mobile): prioridad de un enlace desde el menu"
```

---

### Task 8: Verificación de cierre

**Files:**
- Modify: `docs/architecture/data-model.md` (una fila: `bookmarks` con `completed` y `priority`)

**Interfaces:**
- Consumes: todo lo anterior.
- Produces: evidencia de que el conjunto funciona en las tres plataformas.

- [ ] **Step 1: Run the full suite**

Run: `npm run check`
Expected: PASS typecheck, tests de API y `expo config`. Si falla algo que ya fallaba en la base, anotarlo como fallo ambiental y no como regresión.

- [ ] **Step 2: Verify on Android**

```bash
cd apps/mobile && npx expo start --port 8081          # en background
adb -s emulator-5554 reverse tcp:8081 tcp:8081
adb -s emulator-5554 shell monkey -p com.jrzlabs.orbithub -c android.intent.category.LAUNCHER 1
node scripts/verify-android-screens.mjs
```

Comprobar: el toque de estado aterriza (la fila desaparece y el hash de pantalla cambia), el chip de prioridad se dibuja, y el selector de orden cambia el listado. Un toque que no aterriza no lanza error: por eso se compara el hash.

- [ ] **Step 3: Update the data model doc**

En `docs/architecture/data-model.md`, en la tabla de contenido, agregar la fila de `bookmarks` con las dos columnas nuevas y el motivo de `completed` como bit.

- [ ] **Step 4: Commit**

```bash
git add docs/architecture/data-model.md
git commit -m "docs(architecture): bookmarks con estado y prioridad"
```
