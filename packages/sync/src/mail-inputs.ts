import {
  findDuplicates,
  type DuplicatesFile,
  type SnapshotV2,
  type WebsiteReadChanges,
} from "@kmcdc/domain";

/**
 * `mail/changes.json`: the Schedule changes email (AN-1, AN-2, D62). Written by the
 * send-email job, which makes the comparison; the copy only keeps the website as it read it.
 * Goes once the mailer runs in the send-email job (ADR 0020, #28).
 */
export interface ChangesFile {
  changes: WebsiteReadChanges;
}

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
