// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The account Command Centre gives everyone it sees in telemetry
// (lib/otel/resolve-user.ts), for a sample person: their own email address, no
// password, linked to their activity. Safe to run again, and never takes over
// a login that already uses the address.

/** True when it added an account. `replaceDepartment` moves an existing one; otherwise its department is kept. */
async function linkSampleAccount(db, { id, email, displayName, department, replaceDepartment = false }) {
  const linked = await db.query(
    `UPDATE admin_users SET department = ${replaceDepartment ? '$2' : 'COALESCE(department, $2)'}
      WHERE id = $1 OR linked_cowork_user_id = $1 RETURNING id`, [id, department]);
  // An account is known by its address: a person without one gets no account, as in telemetry.
  if (!email) return false;
  if (linked.rows.length > 0) {
    // Sample data loaded before 1.8.2 has a made-up address here.
    await db.query(
      `UPDATE admin_users SET email = $2 WHERE id = $1 AND email LIKE '%@ff-pending.invalid'
          AND NOT EXISTS (SELECT 1 FROM admin_users o WHERE o.email = $2)`, [id, email]);
    return false;
  }
  const added = await db.query(
    `INSERT INTO admin_users (id, email, password_hash, display_name, role, department, linked_cowork_user_id, sso_enabled)
     VALUES ($1, $2, '__otel_pending__', $3, 'pulse', $4, $1, 0)
     ON CONFLICT DO NOTHING RETURNING id`, [id, email.toLowerCase(), displayName, department]);
  return added.rows.length > 0;
}

module.exports = { linkSampleAccount };
