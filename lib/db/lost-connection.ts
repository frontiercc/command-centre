// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * Whether an error means the database could not be reached or is changing over, rather than
 * anything about the record being written. The telemetry receivers contain a bad record and
 * answer 200, which tells the collector to discard the batch; for this kind of failure the
 * whole request must fail instead, so the collector keeps the batch and sends it again.
 * Safe to repeat: a record already stored is skipped (lib/otel/event-key.ts).
 */
const SQLSTATE = /^(08[0-9A-Z]{3}|57P0[1-3]|25006|53300)$/;
const NETWORK = new Set(['ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH']);
// node-postgres raises these with no code.
const TEXT = /^(Connection terminated|Client has encountered a connection error|timeout exceeded when trying to connect|Client was closed)/;

export function isLostConnection(err: unknown): boolean {
  let cur: unknown = err;
  for (let depth = 0; cur && typeof cur === 'object' && depth < 5; depth++) {
    const { code, message, cause, errors } = cur as { code?: unknown; message?: unknown; cause?: unknown; errors?: unknown };
    if (typeof code === 'string' && (SQLSTATE.test(code) || NETWORK.has(code))) return true;
    if (typeof message === 'string' && TEXT.test(message)) return true;
    // A host with several addresses fails with one error per address.
    if (Array.isArray(errors) && errors.some(isLostConnection)) return true;
    cur = cause;
  }
  return false;
}
