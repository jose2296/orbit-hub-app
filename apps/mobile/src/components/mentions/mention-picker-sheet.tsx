import { useEffect, useMemo, useState } from "react";

import { PickerLevelList } from "@/components/pickers/picker-level-list";
import { Sheet } from "@/components/ui/sheet";
import { useTranslation } from "@/lib/i18n";
import { readMentionRecords } from "@/lib/journal/mention-records";
import { iconTextOf } from "@/lib/journal/mention-model";
import type { MentionRecord } from "@/lib/journal/mention-model";
import { subscribeToLocalStore } from "@/lib/offline";
import { levelOf, levelRows, nodeAt, pickerHasPath } from "@/lib/pickers/entity-levels";
import type { PickerLevel, PickerRow } from "@/lib/pickers/entity-levels";
import type { MentionType } from "@orbit-hub/contracts";

/** What the person picked: enough to write the chip, and to paint it as it is born. */
export interface MentionPick {
  type: MentionType;
  id: string;
  /** The name now. It becomes the copy the chip is made with. */
  name: string;
  /** The icon the target has now: the emoji it was given, or its type's. */
  icon: string;
  /** The colour of the space it is in, which is what the chip is painted with. */
  colour: string | null;
}

/**
 * The picker a note opens to mention something.
 *
 * It opens on the spaces, all of them closed. Pressing a space or a folder goes into
 * it, with a way back up the path, the way the create sheets of the dashboard do.
 * Only the level on screen is open, so there is never more than one path showing.
 * Picking a thing closes the picker; the caller puts the cursor back in the note.
 *
 * The walk itself is shared with the link picker (`lib/pickers/entity-levels`):
 * both read the same account one level at a time, and only their file differs.
 */
export function MentionPickerSheet({
  visible,
  onClose,
  onPick,
}: {
  visible: boolean;
  onClose: () => void;
  onPick: (pick: MentionPick) => void;
}) {
  const t = useTranslation();
  const [records, setRecords] = useState<MentionRecord[]>([]);
  // The path into the picker. Empty is the list of spaces.
  const [path, setPath] = useState<PickerLevel[]>([]);

  useEffect(() => {
    if (!visible) {
      setPath([]);
      return;
    }
    let active = true;
    const load = async () => {
      const next = await readMentionRecords();
      if (active) setRecords(next);
    };
    void load();
    const unsubscribe = subscribeToLocalStore(() => {
      void load();
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [visible]);

  const level: PickerLevel = path.length === 0 ? null : (path[path.length - 1] ?? null);
  const rows = useMemo(() => levelRows(records, level), [records, level]);
  // `nodeAt` devuelve `null` en la raiz. Buscar la primera cosa cuyo nivel sea
  // `null` devolvia la primera nota o el primer enlace de la cuenta, y la hoja
  // ensenaba su nombre y un boton para mencionar algo que nadie abrio.
  const here = useMemo(() => nodeAt(records, level), [records, level]);

  const enter = (row: PickerRow) => {
    const next = levelOf(row);
    if (next !== null) setPath((current) => [...current, next]);
  };
  const up = () => setPath((current) => current.slice(0, -1));

  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title={t("mention.pickerTitle")}
      scrollable={false}
    >
      <PickerLevelList
        rows={rows}
        current={here}
        hasPath={pickerHasPath(path)}
        onBack={up}
        onEnter={enter}
        onPick={(row) =>
          onPick({
            type: row.type,
            id: row.id,
            name: row.name,
            icon: row.icon,
            colour: row.colour,
          })
        }
        onPickCurrent={
          here
            ? () =>
                onPick({
                  type: here.type,
                  id: here.id,
                  name: here.name,
                  icon: iconTextOf(here),
                  colour: here.colour,
                })
            : undefined
        }
        backLabel={t("mention.back")}
        pickLabel={t("mention.pickThis")}
        emptyLabel={t("mention.empty")}
      />
    </Sheet>
  );
}
