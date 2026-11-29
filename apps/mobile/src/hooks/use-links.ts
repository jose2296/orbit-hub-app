import { useCallback, useEffect, useMemo, useState } from 'react';

import { getLocalStoreReady, subscribeToLocalStore } from '@/lib/offline';

import { linkEntities, unlinkLink } from '@/lib/links/actions';
import { endKey, linkedRowsFor, type LinkEnd, type LinkedGroup } from '@/lib/links/panel';
import { linkFromRow, type CachedLink } from '@/lib/links/record';
import { readLinkRecords, type LinkRecord } from '@/lib/links/records';

/**
 * Los vinculos de una entidad, leidos de la cache.
 *
 * El molde es `useBookmarks`: la pantalla lee de aqui y nunca de la red, se
 * suscribe al store para que el panel siga a lo que se acaba de escribir, y las
 * acciones escriben en el mismo sitio. Un panel que preguntara al servidor seria
 * un panel vacio sin conexion, que es cuando enlazar dos cosas sigue teniendo
 * sentido.
 *
 * Devuelve tres cosas y no una lista de ids: los vinculos (`links`, para las
 * acciones), los grupos ya resueltos desde esta punta (`groups`), y los
 * registros (`records`) con el nombre y la ruta actuales de cada destino. El
 * nombre se resuelve al pintar, asi que renombrar el destino se ve sin tocar
 * ninguna fila.
 */
export function useLinks(entity: LinkEnd) {
  const { type, id } = entity;
  const [links, setLinks] = useState<CachedLink[]>([]);
  const [groups, setGroups] = useState<LinkedGroup[]>([]);
  const [records, setRecords] = useState<ReadonlyMap<string, LinkRecord>>(new Map());
  const [isLoading, setIsLoading] = useState(true);

  const load = useCallback(async () => {
    const store = await getLocalStoreReady();
    const [rows, leidos] = await Promise.all([store.listCached('link'), readLinkRecords()]);

    const vivos = rows
      .map(linkFromRow)
      .filter((link): link is CachedLink => link !== null && link.deletedAt === null);
    const porClave = new Map(leidos.map((record) => [endKey(record), record]));
    const lado: LinkEnd = { type, id };

    setLinks(vivos);
    setRecords(porClave);
    setGroups(linkedRowsFor(vivos, lado, new Set(porClave.keys())));
    setIsLoading(false);
  }, [type, id]);

  useEffect(() => {
    setIsLoading(true);
    void load();
    return subscribeToLocalStore(() => {
      void load();
    });
  }, [load]);

  const link = useCallback(
    async (target: LinkEnd) => {
      await linkEntities({ type, id }, target);
      await load();
    },
    [type, id, load],
  );

  const unlink = useCallback(async (linkId: string) => {
    await unlinkLink(linkId);
  }, []);

  return useMemo(
    () => ({ links, groups, records, isLoading, link, unlink }),
    [links, groups, records, isLoading, link, unlink],
  );
}
