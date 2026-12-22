// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Someone who used no Office or Google app this month is told so, not that the panel failed; and
// the linked-person list is not written out in every row of the accounts table.
import { describe, it, expect } from 'vitest';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import OfficeSpendPanel from '@/components/finance/OfficeSpendPanel';
import LinkedPersonSelect from '@/components/admin/security/LinkedPersonSelect';

// The test build compiles JSX to React.createElement, which Next does not need in scope.
(globalThis as { React?: typeof React }).React = React;

describe('Claude in Office and Google on a Spend Review', () => {
  const html = (props: Parameters<typeof OfficeSpendPanel>[0]) => renderToStaticMarkup(createElement(OfficeSpendPanel, props));
  it('says when there was no use, and when it could not load', () => {
    expect(html({ data: null, scope: 'person' })).toContain('No use of Claude in Office or Google this month.');
    expect(html({ data: undefined, scope: 'person' })).toContain('load this');
    expect(html({ data: null })).toContain('load this');
  });
});

describe('LinkedPersonSelect', () => {
  const people = Array.from({ length: 500 }, (_, i) => ({ id: `p${i}`, display_name: `Person ${i}` })) as Parameters<typeof LinkedPersonSelect>[0]['people'];
  it('holds only the linked person until it is opened', () => {
    const html = renderToStaticMarkup(createElement(LinkedPersonSelect, { value: 'p7', people, disabled: false, onChange: () => {} }));
    expect(html.match(/<option/g)).toHaveLength(2);
    expect(html).toContain('Person 7');
  });
});
