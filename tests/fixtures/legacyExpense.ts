/**
 * A row filed under a system expense category BY HAND before migration 0264/0265 (source still 'manual').
 *
 * 0265 refuses such an INSERT today (expense_system_source_insert), so a test that needs one of these legacy rows — the
 * books check manual_system_category_expenses lists them, and the owner may still void them or move them out — writes it
 * with the insert trigger lifted for that one statement and put back word for word from the migration file.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MIGRATION = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', 'migrations', '0265_system_expense_source.sql');

export function legacyManualExpense(raw: { exec(sql: string): unknown }, sql: string): void {
  raw.exec('DROP TRIGGER IF EXISTS expense_system_source_insert');
  try {
    raw.exec(sql);
  } finally {
    raw.exec(readFileSync(MIGRATION, 'utf8'));
  }
}
