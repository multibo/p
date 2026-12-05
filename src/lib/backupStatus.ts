/** `GET /api/backup/status`: when the owner last downloaded a backup, and whether the workspace is still empty. */
export interface BackupStatus {
  lastBackupAt: string | null;
  canRestore: boolean;
}

/** A backup older than this gets a reminder on More. */
export const BACKUP_REMINDER_DAYS = 30;

/** True when there is data worth backing up and no backup in the last month. */
export function backupIsStale(
  s: BackupStatus | undefined,
  now = Date.now(),
): boolean {
  if (!s || s.canRestore) return false; // nothing to back up yet
  return (
    !s.lastBackupAt ||
    now - Date.parse(s.lastBackupAt) > BACKUP_REMINDER_DAYS * 86400000
  );
}
