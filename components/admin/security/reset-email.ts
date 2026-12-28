// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/** Why no password reset email can be sent, and what someone asking for one sees (app/api/admin/forgot-password); null when one can. */
export function resetEmailProblem({ mailServer, address }: { mailServer: boolean; address: boolean }): string | null {
  if (mailServer && address) return null;
  const where = 'as the Redirect base URL under Single sign-on above, or as the Hub URL under Admin → System → Weekly digest';
  if (!mailServer) {
    return `They need a mail server, saved here with its host, username, password and from address, and this Hub's address, ${address ? 'which is already saved' : `saved ${where}`}. Until there is a mail server, someone who asks for a reset sees "Password reset email is not configured. Please contact an admin."`;
  }
  return `The link in them needs this Hub's address. Save it ${where}. Until then, someone who asks for a reset is told a link has been sent if they have an account, but nothing is sent.`;
}
