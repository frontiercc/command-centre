// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from 'vitest';
import { maskCommand } from '@/lib/agent-actions/mask-command';
import { redactPii } from '@/lib/pii/detect';

const PW = ['Zq7', 'hunterPw9'].join('');

describe('passwords typed into commands', () => {
  it.each([
    `http -auser:${PW} https://x.example`, `https -a user:${PW} https://x.example`,
    `mysqlslap -p${PW} --concurrency=5`, `mysqlslap -u root -p${PW}`,
    `ldappasswd -x -w ${PW} -D cn=a`, `ldappasswd -w${PW}`, `ldappasswd -s ${PW} cn=a`,
    `zip -rP ${PW} out.zip dir`, `zip -rP${PW} out.zip dir`, `unzip -oP ${PW} in.zip`,
  ])('are hidden: %s', (command) => {
    expect(JSON.stringify(maskCommand(command))).not.toContain(PW);
  });
  it.each(['zip -r out.zip dir', 'unzip -o in.zip', 'http -a user https://x.example', 'mysqlslap --concurrency=5'])('nothing else is: %s', (command) => {
    expect(JSON.stringify(maskCommand(command))).toContain(command);
  });
});

it('a key cut off before its end is hidden when DEK-Info is its first line', () => {
  const body = 'IBAAKCAQEAx1y2z3Ab'.repeat(3);
  const cut = ['-----BEGIN RSA ', 'PRIVATE KEY-----'].join('') + `\nDEK-Info: AES-128-CBC,0123456789ABCDEF\n\n${body}`;
  expect(redactPii(cut)).not.toContain(body);
});
