import { useCallback, useEffect, useMemo, useState } from 'react';

import { getLocalStoreReady, subscribeToLocalStore } from '@/lib/offline';

import { linkEntities, unlinkLink } from '@/lib/links/actions';
import {
  linkedRowsFor,
  mentionedTargets,
  otherEndOf,
  type LinkEnd,
  type LinkedGroup,
} from '@/lib/links/panel';
import { linkFromRow, type CachedLink } from '@/lib/links/record';
import { readLinkRecordsFor, type LinkRecord } from '@/lib/links/records';

/**
 * Los vinculos de una entidad, leidos de la cache.
 *
 * El molde es `useBookmarks`: la pantalla lee de aqui y nunca de la red, se
 * suscribe al store para que el panel siga a lo que se acaba de escribir, y las
 * acciones escriben en el mismo sitio. Un panel que preguntara al servidor seria
 * un panel vacio sin conexion, que es cuando enlazar dos cosas sigue teniendo
 * sentido.
 *
 * ------------------------------------------------------------------
 * QUE SE LEE EN CADA AVISO, Y POR QUE NO TODO
 * ------------------------------------------------------------------
 *
 * `notify()` del store dispara con cada escritura de la cache y con cada
 * operacion encolada, o sea varias veces por autoguardado. La version anterior
 * llamaba aqui a `readLinkRecords()`, que recorre y parsea **los siete tipos** de
 * entidad: pintar tres chips costaba siete lecturas completas cada vez.
 *
 * Ahora el aviso solo lee las filas de `link` —un tipo— y despues resuelve las
 * puntas que esas filas nombran, por tipo e id (`readLinkRecordsFor`), que es una
 * lectura acotada a lo que se va a dibujar. La lista completa sigue existiendo
 * para el selector, donde hace falta ofrecer todo lo que hay y solo corre
 * mientras la hoja esta abierta.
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
    const rows = await store.listCached('link');

    const lado: LinkEnd = { type, id };
    const vivos = rows
      .map(linkFromRow)
      .filter((link): link is CachedLink => link !== null && link.deletedAt === null);

    // Solo las puntas de los vinculos de **esta** entidad, y sin repetir: el
    // resto de filas de la cache no tiene nada que ver con lo que se pinta.
    //
    // Cuando la entidad es una nota, su propia punta entra en la lectura: su
    // documento es el que dice si un enlace manual esta ademas escrito en el
    // texto, y ese caso no se puede resolver mirando solo el otro extremo.
    const puntas: LinkEnd[] = [];
    for (const link of vivos) {
      const otro = otherEndOf(link, lado);
      if (otro !== null) puntas.push(otro);
    }
    if (type === 'note') puntas.push(lado);

    const { records: porClave, documents } = await readLinkRecordsFor(puntas);
    const mencionados = mentionedTargets(vivos, lado, documents);

    setLinks(vivos);
    setRecords(porClave);
    setGroups(linkedRowsFor(vivos, lado, new Set(porClave.keys()), mencionados));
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
