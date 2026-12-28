// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// What /api/library returns for the Skills and Connectors Board.
export interface LibraryEntry {
  id: number;
  name: string;
  type: 'skill' | 'connector';
  surface: string;
  source: string;
  description: string | null;
  install_guide: string | null;
  source_url: string | null;
  author_name: string | null;
  is_published: number;
  invocation_count: number;
  user_count: number;
  vote_count: number;
  user_voted: number;
  week_count: number;
  /** People who used it this week. */
  week_user_count?: number;
  trend_pct: number;
  /** Products it is used in, from its uses (Claude, ChatGPT, Codex). */
  products?: string[];
  reads?: number;
  writes?: number;
}

export interface LeaderboardUser {
  user_id: string;
  display_name: string | null;
  skill_count: number;
  connector_count: number;
  total_count: number;
  top_skills: string[];
  top_connectors: string[];
}

export interface UserRank {
  user_id: string;
  rank: number;
  total_count: number;
  skill_count: number;
  connector_count: number;
}

export interface SkillToTry {
  id: number;
  name: string;
  type: string;
  description: string | null;
  install_guide: string | null;
  invocation_count: number;
  user_count: number;
}

export interface RecentEntry {
  id: number;
  name: string;
  type: string;
  description: string | null;
  install_guide: string | null;
  author_name: string | null;
  created_at: number;
}

export interface DeptRow {
  department: string;
  user_count: number;
  skill_uses: number;
  connector_uses: number;
  total_uses: number;
}

export interface DeptPick {
  id: number;
  name: string;
  type: string;
  description: string | null;
  install_guide: string | null;
  invocation_count: number;
  user_count: number;
}

export interface LibraryData {
  entries: LibraryEntry[];
  total: number;
  unclaimed_count: number;
  /** Unclaimed entries with at least one use, for the banner. */
  unclaimed_in_use_count?: number;
  stats: { skill_count: number; connector_count: number; invocations_this_week: number; new_this_week: number };
  capability: { claimed: number; total: number };
  leaderboard: LeaderboardUser[];
  user_rank: UserRank | null;
  skills_to_try: SkillToTry[];
  recent_entries: RecentEntry[];
  dept_breakdown: DeptRow[];
  /** Epoch seconds of the earliest use counted: older ones are deleted after the retention window. */
  uses_since: number | null;
  has_department: boolean;
  user_dept: string | null;
  dept_picks: DeptPick[];
}
