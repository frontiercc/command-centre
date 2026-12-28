// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

import { useEffect, useState, useCallback, useMemo } from 'react';
import TopBar from '@/components/layout/TopBar';
import LoadingSpinner from '@/components/shared/LoadingSpinner';
import type { FileUploadRow } from '@/app/api/admin/files/route';
import FileCategoryMixCard, { type FileCategoryMixItem } from '@/components/pulse/FileCategoryMixCard';
import { PageBody, Toolbar, Panel, Segmented, Tag, T, B, Empty, Notice, cx } from '@/components/precision/ui';
import { useFigures } from '@/components/shared/useFigures';
import { useConnectedProducts } from '@/components/shared/VendorSwitch';
import { openAiConnected } from '@/lib/sources/connected-shared';
import { sortLabels } from '@/lib/ui/alphabetical';

const DAY_OPTIONS = [
  { label: '7 days', value: 7 },
  { label: '30 days', value: 30 },
  { label: '90 days', value: 90 },
  { label: 'All time', value: 3650 },
];

function formatDate(ts: number) {
  return new Date(ts * 1000).toLocaleString('en-GB', {
    day: 'numeric', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
  });
}

/** File-type icon, shown beside the extension tag. */
function fileIcon(ext: string) {
  if (['pdf'].includes(ext)) return '📄';
  if (['doc', 'docx'].includes(ext)) return '📝';
  if (['xls', 'xlsx', 'csv'].includes(ext)) return '📊';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'].includes(ext)) return '🖼️';
  if (['md', 'txt'].includes(ext)) return '📃';
  if (['zip', 'tar', 'gz'].includes(ext)) return '🗜️';
  if (['js', 'ts', 'py', 'go', 'rs', 'java'].includes(ext)) return '💻';
  return '📎';
}

/** The file's extension, shown as a mono tag. */
function fileExt(filename: string) {
  if (!filename.includes('.')) return '';
  return filename.split('.').pop()?.toLowerCase() ?? '';
}

export default function AdminFilesPage() {
  const [files, setFiles] = useState<FileUploadRow[]>([]);
  const [categoryMix, setCategoryMix] = useState<FileCategoryMixItem[]>([]);
  const [depts, setDepts] = useState<string[]>([]);
  const [products, setProducts] = useState<Array<{ id: string; label: string }>>([]);
  /** More conversations hold files than the list shows. */
  const [cut, setCut] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [days, setDays] = useState(30);
  const [deptFilter, setDeptFilter] = useState('');
  const [productFilter, setProductFilter] = useState('');
  const [search, setSearch] = useState('');
  const [searchInput, setSearchInput] = useState('');

  // Only the newest request may answer: a filter changed quickly must not show the last one's files.
  const query = useMemo(() => {
    const params = new URLSearchParams({ days: String(days) });
    if (deptFilter) params.set('dept', deptFilter);
    if (productFilter) params.set('product', productFilter);
    if (search) params.set('search', search);
    return params.toString();
  }, [days, deptFilter, productFilter, search]);
  const [state, begin] = useFigures(query);

  const load = useCallback(() => {
    const request = begin(query);
    setLoading(true);
    setError(null);
    fetch(`/api/admin/files?${query}`)
      .then(r => { if (!r.ok) throw new Error('load failed'); return r.json(); })
      .then(d => {
        if (!request.current()) return;
        setFiles(d.files ?? []); setDepts(d.depts ?? []); setProducts(d.products ?? []); setCategoryMix(d.fileCategoryMix ?? []); setCut(d.cut === true);
        request.ready();
      })
      .catch(() => { if (request.current()) { request.failed(); setError("Couldn't load this page. Try again."); } })
      .finally(() => { if (request.current()) setLoading(false); });
  }, [begin, query]);

  useEffect(() => { load(); }, [load]);

  // Where files come from on this hub. ChatGPT files are listed even while
  // "Show ChatGPT and Codex" is off (like the Audit Log), so the raw
  // connected fact is read, not the shown one.
  const connected = useConnectedProducts();
  const openai = openAiConnected(connected);
  const claude = !connected || connected.claude || !openai;
  const where = claude && openai ? 'Claude Cowork, Claude Chat and ChatGPT' : openai ? 'ChatGPT' : 'Claude Cowork and Claude Chat';

  // Projects are named only on older records, so the column shows only when a listed file has one.
  const hasProjects = files.some(f => f.project_name);

  // Group by date for display
  const grouped = files.reduce<Record<string, FileUploadRow[]>>((acc, row) => {
    const day = new Date(row.started_at * 1000).toLocaleDateString('en-GB', {
      day: 'numeric', month: 'long', year: 'numeric',
    });
    (acc[day] ??= []).push(row);
    return acc;
  }, {});

  return (
    <>
      <TopBar
        title="File Uploads"
        subtitle={`Files attached in ${where}`}
      />
      <PageBody className="max-w-[1000px]">

        {/* Filters */}
        <Toolbar left={loading ? '…' : cut ? `The newest ${files.length.toLocaleString('en-GB')} files` : `${files.length.toLocaleString('en-GB')} file${files.length === 1 ? '' : 's'}`}>
          {/* Date range */}
          <Segmented
            label="Date range"
            options={DAY_OPTIONS}
            value={days}
            onChange={setDays}
          />

          {/* Department filter */}
          {depts.length > 0 && (
            <select
              value={deptFilter}
              onChange={e => setDeptFilter(e.target.value)}
              aria-label="Department"
              className={B.select}
            >
              <option value="">All departments</option>
              {sortLabels(depts).map(d => <option key={d} value={d}>{d}</option>)}
            </select>
          )}

          {/* Product filter: the products with any attached file */}
          {products.length > 1 && (
            <select
              value={productFilter}
              onChange={e => setProductFilter(e.target.value)}
              aria-label="Product"
              className={B.select}
            >
              <option value="">All products</option>
              {products.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
          )}

          {/* Filename search */}
          <form
            onSubmit={e => { e.preventDefault(); setSearch(searchInput.trim()); }}
            className="flex items-center gap-2"
            role="search"
          >
            <input
              type="text"
              value={searchInput}
              onChange={e => setSearchInput(e.target.value)}
              placeholder="Search filename…"
              aria-label="Search filename"
              className={cx(B.input, 'w-48')}
            />
            {search && (
              <button
                type="button"
                onClick={() => { setSearch(''); setSearchInput(''); }}
                className={B.link}
              >
                Clear
              </button>
            )}
          </form>
        </Toolbar>

        {/* Files by category, for the days, product and search chosen, org-wide: with a department filter on it
            says it isn't available rather than read as the filtered figure. */}
        {(deptFilter || state === 'ready') && (
          <div className="max-w-md">
            {deptFilter
              ? <Panel title="Files by category"><p className="m-0 text-[13px] text-[#8F8F8F]">Not available with a department filter.</p></Panel>
              : <FileCategoryMixCard items={categoryMix} />}
          </div>
        )}

        {loading && <LoadingSpinner />}

        {error && (
          <Notice tone="error">{error}</Notice>
        )}

        {!loading && !error && files.length === 0 && (
          <Empty title="No file uploads found" icon="📎">
            Files appear here when people attach documents in {where.replace(' and ', ' or ')}.
          </Empty>
        )}

        {!loading && !error && cut && (
          <Notice tone="info">There are more files than are listed here. Search by name, or choose a department or product, to find older ones.</Notice>
        )}

        {!loading && !error && files.length > 0 && (
          <div className="flex flex-col gap-4">
            {Object.entries(grouped).map(([day, rows]) => (
              <Panel key={day} title={day} flush>
                <div className="overflow-x-auto">
                  <table className={T.table}>
                    <thead>
                      <tr className={T.headRow}>
                        <th scope="col" className={cx(T.th, 'w-14')}>Type</th>
                        <th scope="col" className={T.th}>Filename</th>
                        <th scope="col" className={T.th}>Product</th>
                        <th scope="col" className={T.th}>User</th>
                        <th scope="col" className={T.th}>Department</th>
                        {hasProjects && <th scope="col" className={T.th}>Project</th>}
                        <th scope="col" className={T.th}>Time</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row, i) => {
                        const ext = fileExt(row.filename);
                        return (
                          <tr
                            key={`${row.session_id}-${row.filename}-${i}`}
                            className={T.row}
                          >
                            <td className={T.td}>
                              <span className="inline-flex items-center gap-1.5">
                                <span className="text-[16px] leading-none" aria-hidden="true">{fileIcon(ext)}</span>
                                {ext ? <Tag>{ext}</Tag> : <span className="text-[#B3B3B3]">none</span>}
                              </span>
                            </td>
                            <td className={T.td}>
                              <span className="font-medium text-[#0A0A0A] font-mono text-[13px] break-all">{row.filename}</span>
                            </td>
                            <td className={cx(T.tdMute, 'whitespace-nowrap')}>{row.product_label}</td>
                            <td className={T.tdMute}>
                              {row.display_name ?? row.email ?? row.user_id}
                            </td>
                            <td className={T.tdMute}>
                              {row.department ?? <span className="text-[#B3B3B3]">No department</span>}
                            </td>
                            {hasProjects && (
                              <td className={cx(T.tdMute, 'text-[13px] max-w-[160px] truncate')}>
                                {row.project_name ?? <span className="text-[#B3B3B3]">none</span>}
                              </td>
                            )}
                            <td className={cx(T.tdMute, 'text-[13px] whitespace-nowrap tabular-nums')}>
                              {formatDate(row.started_at)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </Panel>
            ))}
          </div>
        )}

      </PageBody>
    </>
  );
}
