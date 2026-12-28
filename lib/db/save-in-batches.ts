// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Saves many rows a batch at a time. The hourly figures were saved one row per
// round trip, which on a hub with thousands of people was most of the run.

/** Well inside Postgres's 65,535 values a statement: the widest table saved this way has 26 columns. */
export const ROWS_PER_SAVE = 500;

/** Text in one fixed order, whatever the locale. */
export const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Saves the rows in order, ROWS_PER_SAVE to a statement. A batch Postgres
 * refuses is saved a row at a time, so one bad row still leaves the rows before
 * it saved and is the one reported. `allOrNothing`: for a caller's transaction,
 * where the first refusal ends it all.
 */
export async function saveInBatches<R>(rows: R[], save: (batch: R[]) => Promise<unknown>, allOrNothing = false): Promise<void> {
  for (let i = 0; i < rows.length; i += ROWS_PER_SAVE) {
    const batch = rows.slice(i, i + ROWS_PER_SAVE);
    try {
      await save(batch);
    } catch (err) {
      if (allOrNothing || batch.length === 1) throw err;
      for (const row of batch) await save([row]);
    }
  }
}

/**
 * Runs `work`, saving the rows it adds a batch at a time and the rest at the
 * end. When `work` fails, the rows already added are saved before its error is
 * passed on.
 */
export async function collectAndSave<R>(
  save: (rows: R[]) => Promise<void>,
  work: (add: (row: R) => Promise<void>) => Promise<void>,
): Promise<void> {
  let waiting: R[] = [];
  const flush = async () => {
    const rows = waiting;
    waiting = [];
    if (rows.length > 0) await save(rows);
  };
  try {
    await work(async (row) => {
      waiting.push(row);
      if (waiting.length >= ROWS_PER_SAVE) await flush();
    });
  } catch (err) {
    await flush().catch(() => {}); // the first error is the one to report
    throw err;
  }
  await flush();
}
