import { findDuplicates, type DuplicatesFile, type SnapshotV2 } from "@kmcdc/domain";

/**
 * The Duplicate events a copy that passed its checks found (AN-13, D51): whenever the
 * schedule has any, published or not; null when it has none.
 */
export function duplicatesFound(schedule: SnapshotV2, copiedAt: string): DuplicatesFile | null {
  const duplicates = findDuplicates(schedule.events);
  return duplicates.duplicates.length + duplicates.clashes.length > 0
    ? { duplicates, site: schedule.site, copiedAt }
    : null;
}
