# Bookmarks: marcar de verdad, con swipe y filtro de tres estados

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans or superpowers:subagent-driven-development. Steps use checkbox (`- [ ]`) syntax.

**Goal:** que marcar un enlace como hecho funcione en todas las pantallas, se pueda hacer deslizando como en la lista de tareas, y el listado se pueda filtrar por pendientes, hechos o todo.

**Architecture:** tres cambios sobre lo que ya existe. La fila toma `leftAction` de `SwipeRow`, igual que `TaskRow`, y la pantalla de "sin clasificar" —donde vivía el bug— pasa a pasar `onToggleDone`, que es lo que faltaba. La preferencia booleana `showDone` se reemplaza por un trío `pending | done | all`, con migración de la clave vieja.

**Tech Stack:** TypeScript, Expo / React Native, Vitest.

**Origen:** los bookmarks que se mergearon en el PR #65.

> **Corrección de diagnóstico.** La primera versión de este plan decía que un bookmark sin espacio llegaba proyectado como `role: "viewer"` y que la regla de escritura lo bloqueaba. **Era falso.** El pull proyecta `{ role: 'owner', shared: false }` cuando `workspaceId` es nulo (`sync-repository.ts`, bloque de bookmarks). La causa real era que `app/(app)/unclassified.tsx` montaba `LinkRow` sin pasar `onToggleDone`, así que el control no existía en la pantalla donde viven los enlaces personales. El cambio en `puedeEscribir` que ese diagnóstico motivó se revirtió; lo que quedó es el cableado y su guard.

## Global Constraints

- Design tokens only; comentarios en español neutro, identificadores en inglés.
- La preferencia de vista sigue siendo del dispositivo y no se sincroniza.
- El servidor no cambia: ya acepta escribir un bookmark personal propio (`assertOwnsUnassigned`).
- Convencional Commits, sin atribución a IA.

## Review Focus

1. **Un bookmark sin espacio en "sin clasificar"** debe mostrar el control y marcar, porque la fila recibe `onToggleDone`. Lo fija el guard de fuente de `unclassified.tsx` y la verificación manual.
2. **Marcar con swipe y que la fila desaparezca** del listado en modo Pendientes. Lo fija el test del filtro y la verificación manual.
3. **La preferencia vieja `showDone: true`** debe abrir la app en `Todo`, no perder la elección. Lo fija el test de `readDoneFilter`.
4. **Un bookmark compartido o de un viewer** no debe ofrecer el control. Lo fija el test que ya existe para `puedeEscribir`, ampliado.
5. **Marcar hecho persiste al sincronizar** en un bookmark personal. Lo fija un test de API que hace push y pull.

---

### Task 1: El permiso y el swipe

**Files:**
- Modify: `apps/mobile/src/lib/bookmarks/writability.ts`
- Modify: `apps/mobile/src/components/bookmarks/link-row.tsx:234-241` (el `SwipeRow`)
- Test: `apps/mobile/test/bookmark-writability.test.ts`, `apps/mobile/test/link-row-estado.test.ts`

**Interfaces:**
- Consumes: `SwipeRow` (`components/ui/swipe-row.tsx`), `TaskRow`'s `leftAction` as the model.
- Produces: `puedeEscribir(bookmark)` accepting a personal bookmark.

- [ ] **Step 1: Write the failing tests**

En `bookmark-writability.test.ts`:

```ts
it('un bookmark personal es escribible: solo llega a su dueno', () => {
  expect(puedeEscribir({ role: 'viewer', shared: false, workspaceId: null })).toBe(true);
});
it('un enlace compartido no lo es, aunque el rol sea editor', () => {
  expect(puedeEscribir({ role: 'editor', shared: true, workspaceId: 'w1' })).toBe(false);
});
it('un viewer de un espacio no lo es', () => {
  expect(puedeEscribir({ role: 'viewer', shared: false, workspaceId: 'w1' })).toBe(false);
});
```

En `link-row-estado.test.ts`, un guard de fuente: `LinkRow` pasa `leftAction` a `SwipeRow` y esa acción es la que llama a `onToggleDone`, con `swipe.done` / `swipe.undone`.

- [ ] **Step 2: Run and see them fail**

Run: `cd apps/mobile && npx vitest run test/bookmark-writability.test.ts test/link-row-estado.test.ts`
Expected: FAIL — la firma no acepta `workspaceId` y no hay `leftAction`.

- [ ] **Step 3: Implement**

`writability.ts`: la firma pasa a `Pick<Bookmark, "role" | "shared" | "workspaceId">` y la primera línea es la regla nueva:

```ts
// Un enlace sin espacio solo llega al dispositivo de su dueno (el pull lo filtra
// por ownerId), y el servidor lo acepta por assertOwnsUnassigned. El rol que trae
// es `viewer` porque `accessOf` no tiene membresia que leer, y leerlo como
// "solo lectura" dejaba el control sin dibujar justo donde viven estos enlaces.
if (bookmark.workspaceId === null) return true;
return !bookmark.shared && bookmark.role !== "viewer";
```

`link-row.tsx`: en el `SwipeRow`, antes de `actions`:

```tsx
leftAction={
  onToggleDone
    ? {
        key: "toggle",
        label: bookmark.completed ? t("swipe.undone") : t("swipe.done"),
        icon: (bookmark.completed ? "arrow-undo-outline" : "checkmark") as IconName,
        tone: (bookmark.completed ? "warning" : "success") as "warning" | "success",
        onPress: onToggleDone,
      }
    : undefined
}
```

`IconName` se importa como lo hace `task-row.tsx`.

- [ ] **Step 4: Run and commit**

Run: `cd apps/mobile && npx vitest run test/bookmark-writability.test.ts test/link-row-estado.test.ts && cd ../.. && npm run typecheck`
Expected: PASS.

```bash
git add apps/mobile/src/lib/bookmarks/writability.ts apps/mobile/src/components/bookmarks/link-row.tsx apps/mobile/test/bookmark-writability.test.ts apps/mobile/test/link-row-estado.test.ts
git commit -m "fix(bookmarks): marcar un enlace personal y deslizar para marcarlo"
```

---

### Task 2: El filtro de tres estados

**Files:**
- Modify: `apps/mobile/src/lib/bookmarks/preferences.ts`
- Modify: `apps/mobile/src/hooks/use-bookmark-view.ts`
- Modify: `apps/mobile/src/components/bookmarks/bookmark-view-sheet.tsx`
- Modify: `apps/mobile/src/app/(app)/collection/[collectionId].tsx`
- Modify: `apps/mobile/src/app/(app)/bookmarks.tsx`
- Modify: `apps/mobile/src/lib/i18n/dictionaries.ts`
- Test: `apps/mobile/test/bookmark-preferences.test.ts`, `apps/mobile/test/use-bookmarks.test.ts`, `apps/mobile/test/collection-screen.test.ts`, `apps/mobile/test/bookmarks-list.test.ts`

**Interfaces:**
- Consumes: `applyBookmarkFilters({ completed })`, `bookmarksEmptyKind`, `BookmarkHiddenStrip`, `BookmarkFilterButton`, `bookmarkFilterLabel`.
- Produces:
  - `type BookmarkDoneFilter = 'pending' | 'done' | 'all'`
  - `readDoneFilter(): BookmarkDoneFilter`, `saveDoneFilter(value): void`
  - `useBookmarkView(todos)` devuelve `doneFilter`, `setDoneFilter` y deja de devolver `showDone`/`setShowDone`
  - `bookmarksEmptyKind(visibleCount, hiddenDone, doneFilter)` con `'empty' | 'all-done' | 'none-done' | 'none'`

- [ ] **Step 1: Write the failing tests**

`bookmark-preferences.test.ts`:

```ts
it('sin preferencia arranca en pendientes', () => {
  expect(readDoneFilter()).toBe('pending');
});
it('migra la clave vieja: showDone true era "todo"', () => {
  datos.set('bookmarks.showDone', 'true');
  expect(readDoneFilter()).toBe('all');
});
it('la clave nueva gana sobre la vieja', () => {
  datos.set('bookmarks.showDone', 'true');
  datos.set('bookmarks.doneFilter', 'done');
  expect(readDoneFilter()).toBe('done');
});
```

`use-bookmarks.test.ts`: `bookmarksEmptyKind(0, 3, 'pending')` → `'all-done'`; `bookmarksEmptyKind(0, 0, 'done')` → `'none-done'`; `bookmarksEmptyKind(0, 0, 'pending')` → `'empty'`; `bookmarksEmptyKind(2, 0, 'all')` → `'none'`.

- [ ] **Step 2: Run and see them fail**

Run: `cd apps/mobile && npx vitest run test/bookmark-preferences.test.ts test/use-bookmarks.test.ts`
Expected: FAIL — no existen `readDoneFilter` ni la nueva firma.

- [ ] **Step 3: Implement the preference and the view**

`preferences.ts`: `DONE_FILTER_KEY = "bookmarks.doneFilter"`; `readDoneFilter` lee la clave nueva, si no está lee `bookmarks.showDone` y traduce (`'true'` → `'all'`, si no `'pending'`), y valida el valor contra los tres. `saveDoneFilter` escribe la clave nueva.

`use-bookmark-view.ts`: estado `doneFilter` inicializado con `readDoneFilter`; el filtro que pasa a `applyBookmarkFilters` es `doneFilter === 'pending' ? false : doneFilter === 'done' ? true : undefined`; `hiddenDone` sigue contando los hechos.

`i18n`: `bookmarks.filterPending` / `filterDone` / `filterAll` (es y en), y `bookmarks.noDone.title` / `.body` para el vacío de "hechos".

- [ ] **Step 4: Implement the sheet and the screens**

La hoja de `bookmark-view-sheet.tsx` reemplaza el toggle "Mostrar hechos" por tres opciones excluyentes con el estado actual marcado, y conserva "Reordenar" donde ya está. Las dos pantallas usan `doneFilter`/`setDoneFilter`; la franja se monta solo en `pending`; el vacío se elige con la nueva `bookmarksEmptyKind`. Actualizar los guards de `collection-screen.test.ts` y `bookmarks-list.test.ts` para que afirmen el trío y no el booleano.

- [ ] **Step 5: Run and commit**

Run: `cd apps/mobile && npx vitest run test/bookmark-preferences.test.ts test/use-bookmarks.test.ts test/collection-screen.test.ts test/bookmarks-list.test.ts && cd ../.. && npm run typecheck`
Expected: PASS.

```bash
git add apps/mobile && git commit -m "feat(bookmarks): filtro de pendientes, hechos o todo"
```

---

### Task 3: La prueba de que se marca de verdad

**Files:**
- Test: `apps/api/test/bookmarks-sync.test.ts` (agregar un caso)

**Interfaces:**
- Consumes: el arnés de sync del archivo.

- [ ] **Step 1: Write the failing test**

```ts
it('marcar hecho un bookmark personal persiste y vuelve por el pull', async () => {
  const { bookmarkId } = await bookmarkSinEspacio();
  const push = await pushBookmark(bookmarkId, { completed: true });
  expect(push.status).toBe('applied');
  const cambios = await pullPropio();
  const fila = cambios.find((c) => c.entity === 'bookmark' && c.record['id'] === bookmarkId);
  expect(fila?.record['completed']).toBe(true);
});
```

- [ ] **Step 2: Run it**

Run: `cd apps/api && npx vitest run test/bookmarks-sync.test.ts`
Expected: PASS si el camino ya funciona; si falla, ese es el bug de persistencia y se arregla en el mismo commit con su motivo escrito. En cualquier caso el test queda.

- [ ] **Step 3: Run the full check and verify by hand**

Run: `npm run check`
Expected: verde.

Manual en web claro y oscuro: en "sin clasificar", marcar un enlace con el checkbox **y** con el swipe; comprobar que desaparece; abrir la hoja y ver los tres estados con pendientes por defecto; pasar a Hechos y verlo; pasar a Todo y ver los dos. Después, Android: el swipe y el checkbox con hash de pantalla.

- [ ] **Step 4: Commit**

```bash
git add apps/api/test/bookmarks-sync.test.ts
git commit -m "test(bookmarks): marcar hecho un enlace personal persiste"
```
