import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { pairKeyOf } from '@orbit-hub/contracts';
import { getTableColumns } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { users } from '../src/db/auth-schema.js';
import { closeDatabase, db, runMigrations } from '../src/db/client.js';
import { links, workspaces } from '../src/db/content-schema.js';

/**
 * La tabla de vinculos, por dentro y por el SQL que la crea.
 *
 * Las columnas se preguntan con `getTableColumns`, igual que en
 * `bookmarks-table.test.ts`, y las claves foraneas se vigilan leyendo el `.sql`
 * de la migracion: en el schema de drizzle una FK no es una propiedad de la
 * columna sino una restriccion de la tabla, asi que un `toBeDefined()` pasa
 * igual con `.references()` y sin el.
 *
 * Los dos CHECK y el indice unico no se pueden ver en el schema, solo se pueden
 * ver fallar. Por eso ademas de leer la migracion se ejecutan de verdad contra
 * la Postgres en memoria que ya usan los tests de integracion: leer que el SQL
 * dice `check (...)` es una afirmacion sobre un texto, y que una fila con las
 * dos columnas de pertenencia en null se rechace es una afirmacion sobre el
 * motor.
 */
const here = dirname(fileURLToPath(import.meta.url));
const migrationsFolder = resolve(here, '..', 'drizzle');
const migrationPath = resolve(migrationsFolder, '0030_links.sql');

/** Una sentencia del archivo, sin los `--> statement-breakpoint` de al lado. */
function statement(sql: string, needle: string): string | undefined {
  return sql
    .split('--> statement-breakpoint')
    .map((part) =>
      // Igual que en `bookmarks-table.test.ts`: el comentario que explica una
      // sentencia escrita a mano viene pegado a ella, y una asercion sobre el
      // SQL tiene que leer la sentencia y no la prosa que la justifica.
      part
        .split('\n')
        .filter((line) => !line.trimStart().startsWith('--'))
        .join('\n')
        .trim(),
    )
    .find((part) => part.includes(needle));
}

describe('la tabla links', () => {
  it('declara los dos extremos y el origen con el ancho de su contrato', () => {
    const columns = getTableColumns(links);
    // `collection` es el tipo mas largo del contrato y mide 10, asi que 16 deja
    // aire sin dejar de ser un tope: un contrato mas ancho que su columna falla
    // en el INSERT y no en el contrato, y este es el ancho que lo impide.
    expect('length' in columns.fromType ? columns.fromType.length : null).toBe(16);
    expect('length' in columns.toType ? columns.toType.length : null).toBe(16);
    expect('length' in columns.origin ? columns.origin.length : null).toBe(8);
    // Un vinculo creado antes de que existiera el origen es un acto explicito,
    // porque no hay ninguna mencion de la que se pudiera haber derivado.
    expect(columns.origin.default).toBe('manual');
  });

  it('exige la pareja, y deja los dos extremos de pertenencia opcionales', () => {
    const columns = getTableColumns(links);
    expect(columns.fromId.notNull).toBe(true);
    expect(columns.toId.notNull).toBe(true);
    expect(columns.pairKey.notNull).toBe(true);
    // Un vinculo vive en un espacio o es solo de quien lo creo; el CHECK de
    // abajo obliga a que exista una de las dos. Que las dos sean nullables es
    // justamente lo que ese CHECK tiene que poder rechazar.
    expect(columns.workspaceId.notNull).toBe(false);
    expect(columns.ownerId.notNull).toBe(false);
  });

  it('lleva las columnas de sync que el resto de las tablas lleva', () => {
    const columns = getTableColumns(links);
    // El token de concurrencia arranca en 1 y no puede faltar: el motor de sync
    // compara contra la version que trae el cliente, y un null ahi no es "sin
    // version", es una comparacion que nunca coincide.
    expect(columns.version.notNull).toBe(true);
    expect(columns.version.default).toBe(1);
    // Las dos marcas las pone la base: un INSERT que las omita sigue teniendo
    // fila fechada, que es lo que el pull usa para ordenar los cambios.
    expect(columns.createdAt.notNull).toBe(true);
    expect(columns.updatedAt.notNull).toBe(true);
    expect(columns.createdAt.default).toBeDefined();
    expect(columns.updatedAt.default).toBeDefined();
    // La lapida: un vinculo se borra con un tombstone como todo lo demas, o el
    // delete no se propaga y la pareja revivida choca con el indice unico. Nace
    // en null porque nacer con fecha seria decir que ya esta borrado.
    expect(columns.deletedAt).toBeDefined();
    expect(columns.deletedAt.notNull).toBe(false);
    expect(columns.deletedAt.default).toBeUndefined();
  });
});

describe('la migracion que crea links', () => {
  it('crea el indice unico de la clave de par, que es la clave canonica', () => {
    const sql = readFileSync(migrationPath, 'utf8');
    const index = statement(sql, 'links_pair_key_idx');
    expect(index, 'la migracion no declara links_pair_key_idx').toBeDefined();
    // UNIQUE y sobre `pair_key` a secas: el par ya viene ordenado desde
    // `pairKeyOf`, asi que la base no tiene que saber de tipos ni de ids, solo
    // que dos filas con la misma clave son la misma pareja.
    expect(index).toMatch(
      /CREATE UNIQUE INDEX "links_pair_key_idx" ON "links" USING btree \("pair_key"\)/,
    );
  });

  it('crea los indices que el schema declara', () => {
    const sql = readFileSync(migrationPath, 'utf8');
    expect(sql).toMatch(/CREATE INDEX "links_workspace_updated_at_idx"/);
    expect(sql).toMatch(/CREATE INDEX "links_owner_idx"/);
    // Los dos de la navegacion: "que apunta a esto" y "esto a que apunta", que
    // son las dos preguntas que el grafo hace en cada salto.
    expect(sql).toMatch(/CREATE INDEX "links_from_idx"/);
    expect(sql).toMatch(/CREATE INDEX "links_to_idx"/);
  });

  it('declara los dos CHECK en el SQL y no solo en el schema', () => {
    const sql = readFileSync(migrationPath, 'utf8');
    const ownerOrWorkspace = statement(sql, 'links_owner_or_workspace');
    const notSelf = statement(sql, 'links_not_self');
    expect(ownerOrWorkspace, 'la migracion no declara links_owner_or_workspace').toBeDefined();
    expect(notSelf, 'la migracion no declara links_not_self').toBeDefined();
    expect(ownerOrWorkspace).toMatch(/CONSTRAINT "links_owner_or_workspace" CHECK/);
    // La forma tiene que ser un XOR y no un `or`: con `or`, una fila con las dos
    // columnas puestas pasa, y un vinculo de espacio que ademas es de una persona
    // no tiene una respuesta unica para "quien lo puede ver".
    expect(ownerOrWorkspace).toMatch(/\bis not null\)\s*<>\s*\(/);
    expect(notSelf).toMatch(/CONSTRAINT "links_not_self" CHECK/);
  });

  it('borra en cascada el espacio y el dueno de un vinculo', () => {
    const sql = readFileSync(migrationPath, 'utf8');
    const workspaceFk = statement(sql, 'links_workspace_id_workspaces_id_fk');
    const ownerFk = statement(sql, 'links_owner_id_users_id_fk');
    expect(workspaceFk, 'la migracion no declara links_workspace_id_workspaces_id_fk').toBeDefined();
    expect(ownerFk, 'la migracion no declara links_owner_id_users_id_fk').toBeDefined();
    // Las dos cascadas: un vinculo no tiene contenido propio que perder, y uno
    // que sobrevive a su espacio queda apuntando a una punta que ya no existe.
    expect(workspaceFk).toMatch(/ON DELETE cascade/);
    expect(ownerFk).toMatch(/ON DELETE cascade/);
  });
});

describe('los CHECK de links, contra la base', () => {
  let database: Awaited<ReturnType<typeof db>>;
  let workspaceId: string;
  let ownerId: string;

  beforeAll(async () => {
    await runMigrations(migrationsFolder);
    database = await db();

    const [workspace] = await database
      .insert(workspaces)
      .values({ name: 'Vinculos' })
      .returning({ id: workspaces.id });
    workspaceId = workspace!.id;

    const [owner] = await database
      .insert(users)
      .values({ email: `links-${randomUUID()}@example.com`, displayName: 'Dueno' })
      .returning({ id: users.id });
    ownerId = owner!.id;
  });

  afterAll(async () => {
    await closeDatabase();
  });

  /** Una fila valida, con la clave de par derivada de sus propias puntas. */
  function row(over: Partial<typeof links.$inferInsert> = {}): typeof links.$inferInsert {
    const fromType = over.fromType ?? 'note';
    const fromId = over.fromId ?? randomUUID();
    const toType = over.toType ?? 'list';
    const toId = over.toId ?? randomUUID();
    return {
      workspaceId,
      fromType,
      fromId,
      toType,
      toId,
      pairKey: pairKeyOf(fromType, fromId, toType, toId),
      ...over,
    };
  }

  /**
   * El error del motor, que drizzle no deja pasar tal cual.
   *
   * `insert` envuelve la violacion en un `DrizzleQueryError` cuyo mensaje es
   * "Failed query: ..." mas los parametros, y el nombre del CHECK vive en
   * `cause`. Afirmar sobre el mensaje de arriba pasaria con cualquier violacion
   * —este CHECK, otro, o una clave foranea— asi que se lee el de abajo.
   */
  async function rejectionOf(
    values: typeof links.$inferInsert,
  ): Promise<{ message: string; code?: string }> {
    try {
      await database.insert(links).values(values);
    } catch (error) {
      const cause = (error as { cause?: unknown }).cause;
      const engine = cause instanceof Error ? cause : (error as Error);
      return { message: engine.message, code: (engine as { code?: string }).code };
    }
    throw new Error('la fila se acepto, y tenia que rechazarse');
  }

  it('acepta un vinculo de espacio y uno que es solo de su dueno', async () => {
    await expect(
      database.insert(links).values(row({ workspaceId, ownerId: null })),
    ).resolves.toBeDefined();
    await expect(
      database.insert(links).values(row({ workspaceId: null, ownerId })),
    ).resolves.toBeDefined();
  });

  it('rechaza una fila sin espacio y sin dueno', async () => {
    // Es la mitad del XOR: un vinculo que no esta en ningun espacio tiene dueno,
    // y uno sin dueno esta en un espacio. Si las dos faltan, la fila no le
    // pertenece a nadie y ninguna consulta de acceso la va a devolver.
    const rejection = await rejectionOf(row({ workspaceId: null, ownerId: null }));
    expect(rejection.message).toMatch(/links_owner_or_workspace/);
    // 23514 es `check_violation`: el rechazo viene del CHECK y no, por ejemplo,
    // de una FK que falte o de un not null que se haya colado.
    expect(rejection.code).toBe('23514');
  });

  it('rechaza una fila con espacio y dueno a la vez', async () => {
    // La otra mitad, y la que un `or` deja pasar: un vinculo de un espacio que
    // ademas declara dueno se puede leer por dos caminos que no coinciden, y una
    // mudanza de la fila deja una de las dos columnas mintiendo.
    const rejection = await rejectionOf(row({ workspaceId, ownerId }));
    expect(rejection.message).toMatch(/links_owner_or_workspace/);
    expect(rejection.code).toBe('23514');
  });

  it('rechaza que un elemento se enlace consigo mismo', async () => {
    const id = randomUUID();
    const rejection = await rejectionOf(row({ fromId: id, toId: id }));
    expect(rejection.message).toMatch(/links_not_self/);
    expect(rejection.code).toBe('23514');
  });

  it('rechaza la misma pareja escrita al reves, que el indice unico ve igual', async () => {
    const fromId = randomUUID();
    const toId = randomUUID();
    await database
      .insert(links)
      .values(row({ fromType: 'list', fromId, toType: 'list_item', toId }));
    // `pairKeyOf` ordena las dos puntas antes de unirlas, asi que la fila
    // inversa produce la misma clave y la base la ve como la misma pareja. Si la
    // clave no fuera canonica, este segundo INSERT pasaria y el grafo tendria el
    // mismo vinculo dos veces.
    const rejection = await rejectionOf(
      row({ fromType: 'list_item', fromId: toId, toType: 'list', toId: fromId }),
    );
    expect(rejection.message).toMatch(/links_pair_key_idx/);
    // 23505 es `unique_violation`, que es el indice y no una comprobacion de la
    // aplicacion.
    expect(rejection.code).toBe('23505');
  });
});
