// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

export interface ConnectorEndpoints {
  mcp: string;
  exportSummary: string;
  exportTrends: string;
  exportHealth: string;
}

/** The endpoints as full addresses: under the saved Hub address, or `origin` where only paths were sent because none is saved. */
export function endpointsAt(endpoints: ConnectorEndpoints, origin: string): ConnectorEndpoints {
  const at = (url: string) => new URL(url, origin).href;
  return { mcp: at(endpoints.mcp), exportSummary: at(endpoints.exportSummary), exportTrends: at(endpoints.exportTrends), exportHealth: at(endpoints.exportHealth) };
}
