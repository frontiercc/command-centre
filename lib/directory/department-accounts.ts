// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Which of a person's sign-in accounts a department saved on their User Insights page changes.
// Client-safe: the page names the same accounts the server (app/api/users/route.ts) changes.
import { tidyDepartment } from './department-rules';

export interface DepartmentAccount { id: string; department: string | null; createdAt: number | string }

/**
 * The accounts that name a department, oldest first, or the oldest when none does. A second account
 * that names none beside one that does is left without: a department would give it that team's pages.
 */
export function accountsToChange<A extends DepartmentAccount>(accounts: readonly A[]): A[] {
  const inOrder = [...accounts].sort((a, b) => Number(a.createdAt) - Number(b.createdAt) || (a.id < b.id ? -1 : 1));
  const named = inOrder.filter(a => tidyDepartment(a.department));
  return named.length > 0 ? named : inOrder.slice(0, 1);
}

/** Those of them whose department is not `department`. */
export function accountsOutOfLine<A extends DepartmentAccount>(department: string | null, accounts: readonly A[]): A[] {
  return accountsToChange(accounts).filter(a => tidyDepartment(a.department) !== tidyDepartment(department));
}
