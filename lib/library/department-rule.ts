// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The S&C Board's department rule for uses, which carry a name but no entry: a claimed entry
// restricted to a department must not be named to a contributor in another.
import { sql, type SQL } from 'drizzle-orm';

/**
 * SQL: `name`, a skill's or a connector's, is not a claimed entry the caller may not see.
 * `visible` is the caller's rule over skill_library_entries `e`, TRUE for someone who sees them all.
 */
export function notRestrictedElsewhere(name: SQL, isConnector: SQL, visible: SQL): SQL {
  return sql`NOT EXISTS (
      SELECT 1 FROM skill_library_entries e
      WHERE e.name = ${name} AND (e.type = 'connector') = ${isConnector}
        AND e.is_published = 1 AND NOT ${visible}
    )`;
}
