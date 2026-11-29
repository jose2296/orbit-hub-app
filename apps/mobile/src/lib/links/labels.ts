import type { LinkType } from '@orbit-hub/contracts';

import type { TranslationKey } from '@/lib/i18n';

import type { ChipHint } from './panel';

/**
 * El nombre de cada tipo de cosa, para el panel y su selector.
 *
 * Un mapa y no `t(\`links.type.${type}\`)`: una clave compuesta con una plantilla
 * no la ve el compilador, y el dia que un tipo cambie de nombre la pantalla
 * imprimiria `links.type.algo` en crudo. Aqui la clave es literal y el tipo la
 * exige.
 */
export const LINK_TYPE_KEY: Record<LinkType, TranslationKey> = {
  workspace: 'links.type.workspace',
  folder: 'links.type.folder',
  list: 'links.type.list',
  list_item: 'links.type.list_item',
  note: 'links.type.note',
  collection: 'links.type.collection',
  bookmark: 'links.type.bookmark',
};

/**
 * El aviso de cada chip, por lo que el chip puede decir.
 *
 * El par mencionado tiene su propia clave y no reusa `links.fromMention`: sus
 * orígenes son distintos —uno viene de una mención y el otro de un enlace manual
 * que además está escrito— y decirle a la persona que "viene de una mención"
 * cuando lo enlazó a mano sería mentirle sobre lo que hizo.
 */
export const CHIP_HINT_KEY: Record<Exclude<ChipHint, null>, TranslationKey> = {
  mention: 'links.fromMention',
  mentioned: 'links.alsoMentioned',
  open: 'links.openHint',
  unlink: 'links.unlinkHint',
};
