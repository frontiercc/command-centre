// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Sample data: files people bring into Claude Cowork. Without it Admin → File
// Uploads listed only ChatGPT's files (from the ChatGPT sample), so Files by
// category read 100% documents. About one Claude Cowork session in seven that
// has a prompt gets one or two files of the kind its person's team works with:
// spreadsheets, decks, contracts, exports, notes, diagrams.
//
// Sets cowork_sessions.files_uploaded, as the Hub does from the files named in
// a Cowork prompt, and the session figures' file count to match. Only the
// sample's own Claude Cowork sessions are touched, and their files are cleared
// first, so it can be run again. Run by scripts/demo/load.cjs, once the session
// records exist (the Hub's session figures create those a script did not).
const { Client } = require('pg');

const SHARE_PCT = 14;
const FILES = {
  Finance: ['November management accounts.xlsx', 'Accruals schedule Q4.xlsx', 'Supplier invoices export.csv', 'Board pack draft.pptx', 'Budget variance notes.docx', 'Bank statement November.pdf'],
  Sales: ['Pipeline export.csv', 'Northwind proposal.pptx', 'Account plan - Contoso.docx', 'Q4 forecast.xlsx', 'Pricing sheet 2027.xlsx', 'Call notes - Fabrikam.txt'],
  HR: ['Headcount report.xlsx', 'Interview scorecards.pdf', 'Onboarding checklist.docx', 'Holiday policy 2027.pdf', 'Engagement survey results.csv'],
  Legal: ['Master services agreement - Northwind.pdf', 'NDA template.docx', 'Data processing addendum.pdf', 'Contract register.xlsx', 'Supplier terms redline.docx'],
  Marketing: ['Campaign results Q4.csv', 'Brand guidelines.pdf', 'Launch plan.pptx', 'Social calendar December.xlsx', 'Webinar brief.docx'],
  Product: ['Roadmap Q1.pptx', 'User interview notes.docx', 'Feature requests export.csv', 'Checkout flow.drawio', 'PRD - saved searches.md'],
  Engineering: ['incident-timeline.md', 'api-spec.yaml', 'error-logs.csv', 'architecture.drawio', 'migration-plan.docx', 'load-test-results.xlsx'],
  'Customer Success': ['Renewals tracker.xlsx', 'Support tickets export.csv', 'QBR deck - Contoso.pptx', 'Escalation notes.docx', 'Churn survey results.csv'],
};
const DEFAULT_FILES = ['Meeting notes.docx', 'Data export.csv', 'Team plan.pptx'];

// The sample's Claude Cowork sessions: not Claude in Office or Google, not Chat, not ChatGPT.
const SAMPLE_COWORK = `s.id LIKE 'ff%' AND s.source = 'otel' AND s.product IS NULL`;

(async () => {
  const ssl = process.env.CCC_PG_SSL && process.env.CCC_PG_SSL !== 'disable' ? { rejectUnauthorized: false } : false;
  const c = new Client({ connectionString: process.env.DATABASE_URL, ssl });
  await c.connect();
  try {
    await c.query('BEGIN');
    await c.query(`UPDATE cowork_sessions s SET files_uploaded = NULL WHERE ${SAMPLE_COWORK}`);
    await c.query(`UPDATE cowork_session_stats st SET upload_count = 0 FROM cowork_sessions s
      WHERE st.session_id = s.id AND ${SAMPLE_COWORK} AND st.upload_count <> 0`);
    const { rows } = await c.query(`
      SELECT s.id, COALESCE(NULLIF(TRIM(u.department), ''), NULLIF(TRIM(au.department), '')) AS dept
      FROM cowork_sessions s
      LEFT JOIN users u ON u.id = s.user_id
      LEFT JOIN admin_users au ON au.linked_cowork_user_id = s.user_id
      WHERE ${SAMPLE_COWORK} AND (abs(hashtext(s.id || 'up')) % 100) < ${SHARE_PCT}
        AND EXISTS (SELECT 1 FROM cowork_messages m WHERE m.session_id = s.id AND m.message_type = 'cowork_user_message')`);
    let files = 0;
    for (const r of rows) {
      const list = FILES[r.dept] || DEFAULT_FILES;
      // Fixed per session, so a re-run gives the same files.
      let h = 0;
      for (const ch of r.id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
      const names = [list[h % list.length]];
      if (h % 4 === 0) names.push(list[(h >>> 3) % list.length]);
      const unique = [...new Set(names)];
      await c.query('UPDATE cowork_sessions SET files_uploaded = $2 WHERE id = $1', [r.id, JSON.stringify(unique)]);
      // The session's figures count its files, as the Hub's session figures do.
      await c.query('UPDATE cowork_session_stats SET upload_count = $2 WHERE session_id = $1', [r.id, unique.length]);
      files += unique.length;
    }
    await c.query('COMMIT');
    console.log(`[cowork-uploads] ${files} files in ${rows.length} Claude Cowork sessions.`);
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    console.error(e);
    process.exitCode = 1;
  } finally {
    await c.end();
  }
})();
