// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

import { gzipSync } from 'node:zlib';

export interface ArchiveRow {
  [key: string]: unknown;
  /** Epoch seconds; null when the record's own date cannot be read. */
  occurred_at: number | null;
}

/** An epoch second as an ISO time, or null: one unreadable date must not stop the archive. */
function isoOf(seconds: number | null): string | null {
  if (seconds === null) return null;
  const d = new Date(seconds * 1000);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function serializeToJsonlGzip(tableName: string, rows: ArchiveRow[]): Buffer {
  const lines = rows.map(row => {
    const enriched = {
      _table: tableName,
      ...row,
      occurred_at_iso: isoOf(row.occurred_at),
    };
    return JSON.stringify(enriched);
  });

  const jsonl = lines.join('\n') + '\n';
  return gzipSync(Buffer.from(jsonl, 'utf-8'));
}

/**
 * The name of one file: the date of its earliest record, the cut-off to the second (UTC) and its
 * number within the table, as in 2026-01-04_to_2026-03-17T12-00-00Z_part-0001.jsonl.gz. The time
 * keeps a second clean-up on the same day from replacing the first one's file. Files written before
 * 1.10.3 end in the cut-off date alone and keep their names.
 */
export function buildArchiveKey(tableName: string, rows: ArchiveRow[], cutoffTimestamp: number, part = 1): string {
  // A loop: spreading a large table into Math.min runs out of stack.
  let minTs: number | null = null;
  for (const r of rows) if (r.occurred_at !== null && (minTs === null || r.occurred_at < minTs)) minTs = r.occurred_at;
  const from = isoOf(minTs)?.slice(0, 10) ?? 'undated';
  const to = new Date(cutoffTimestamp * 1000).toISOString().slice(0, 19).replace(/:/g, '-');
  return `ccc-archive/${tableName}/${from}_to_${to}Z_part-${String(part).padStart(4, '0')}.jsonl.gz`;
}

/** What was copied, by archive folder: the database table, its rows, and every file they are in. */
export type ArchivedTables = Record<string, { table: string; rows: number; files: string[] }>;

export interface ArchiveManifest {
  run_at: string;
  ccc_version: string;
  mode: 'strip' | 'purge';
  retention_policy: Record<string, number>;
  tables: ArchivedTables;
}

export function buildManifest(
  mode: 'strip' | 'purge',
  retentionPolicy: Record<string, number>,
  tableResults: ArchivedTables,
  version: string
): ArchiveManifest {
  return {
    run_at: new Date().toISOString(),
    ccc_version: version,
    mode,
    retention_policy: retentionPolicy,
    tables: tableResults,
  };
}
