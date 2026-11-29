/**
 * What a mention record is, and what it is drawn with. Pure: no cache, so the
 * picker's rules can be tested without the app's storage.
 */

import type { IconRef, ListKind, MentionType } from "@orbit-hub/contracts";

import {
  BOARD_EMOJI,
  PICKER_TYPE_EMOJI,
  pickerIconText,
} from "@/lib/pickers/entity-levels";
import type { PickerNode } from "@/lib/pickers/entity-levels";

export { BOARD_EMOJI };

export interface MentionRecord {
  type: MentionType;
  id: string;
  name: string;
  /** The space it is in. A space is its own. */
  workspaceId: string | null;
  /** The folder it is filed in, or null when it sits at the top of its space. */
  folderId: string | null;
  kind: ListKind | null;
  /** The icon as it was configured: an emoji, a vector, or none. */
  icon: IconRef | null;
  /** The emoji text to draw before the name, or null when the icon is not an emoji. */
  emoji: string | null;
  /** The colour of the space, when the thing is in one. */
  colour: string | null;
}

/**
 * The emoji of each type a chip can point at.
 *
 * The table itself lives with the picker tree, which knows all seven types: a
 * mention and a link are drawn with the same vocabulary, and two tables would be
 * two places for a board to stop being a board.
 */
export const TYPE_EMOJI: Record<MentionType, string> = PICKER_TYPE_EMOJI;

/**
 * The emoji a record is drawn with.
 *
 * It asks for the shape of a record and not for `MentionRecord`: the picker
 * resolves what is open through the shared tree (`PickerNode`), whose `kind` is
 * optional because a node does not always carry one. Both are the same
 * vocabulary, so both can be drawn by the same rule.
 */
export function iconTextOf(node: Pick<PickerNode, "type" | "emoji" | "kind">): string {
  return pickerIconText(node);
}
