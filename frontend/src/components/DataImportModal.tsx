import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  FileUp,
  Link2,
  Loader2,
  Package,
  Smartphone,
  Table2,
  Upload,
  XCircle,
} from 'lucide-react';
import { Modal } from './Modal';
import { ResponsiveTable, type Column } from './ResponsiveTable';
import { db, runDataImport, type ImportMode, type ImportOutcome } from '../db/dexie';
import {
  FIELDS,
  IMPORT_KINDS,
  PREVIEW_FIELDS,
  ROW_MODES,
  autoMap,
  buildRows,
  detectKind,
  downloadTemplate,
  fetchGoogleSheetTabs,
  parseNum,
  readFileTabs,
  retab,
  unmappedColumns,
  usableTabs,
  type ImportCorpus,
  type ImportKind,
  type ImportRow,
  type ParsedTab,
  type RowMode,
} from '../lib/dataImport';
import { PRODUCT_CATEGORY_SUGGESTIONS } from '../lib/categories';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { api } from '../services/api';
import { syncEngine } from '../services/syncEngine';
import { formatCurrency } from '../utils/currency';

type Step = 'source' | 'map' | 'commit' | 'done';
type SourceTab = 'file' | 'link';

const STEPS: { id: Step; label: string }[] = [
  { id: 'source', label: 'Upload / Paste' },
  { id: 'map', label: 'Map & Preview' },
  { id: 'commit', label: 'Import' },
];

const MONEY_FIELD = /price|cost|limit|balance|payable/i;

interface DataImportModalProps {
  open: boolean;
  onClose: () => void;
  /** Which record type the calling page manages. */
  defaultKind?: ImportKind;
  /** Rows fetched elsewhere (the OAuth-linked sheet): the wizard opens on the mapping step. */
  seed?: { tabs: ParsedTab[]; label: string } | null;
}

export function DataImportModal({ open, onClose, defaultKind = 'inventory', seed }: DataImportModalProps) {
  const { user, settings } = useAuth();
  const { toast } = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [step, setStep] = useState<Step>('source');
  const [sourceTab, setSourceTab] = useState<SourceTab>('file');
  const [kind, setKind] = useState<ImportKind>(defaultKind);
  const [tabs, setTabs] = useState<ParsedTab[]>([]);
  const [tabName, setTabName] = useState('');
  const [sourceLabel, setSourceLabel] = useState('');
  const [mapping, setMapping] = useState<Record<string, number>>({});
  const [targetCategory, setTargetCategory] = useState('');
  const [rowMode, setRowMode] = useState<RowMode>('auto');
  const [mode, setMode] = useState<ImportMode>('skip');
  const [sheetUrl, setSheetUrl] = useState('');
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<ImportOutcome | null>(null);

  const corpusState = useLiveQuery<ImportCorpus | undefined>(
    async () => {
      if (!open) return undefined;
      const [products, units, customers, suppliers] = await Promise.all([
        db.products.toArray(),
        db.serialized_units.toArray(),
        db.customers.toArray(),
        db.suppliers.toArray(),
      ]);
      return { products, units, customers, suppliers, branchName: settings?.branch_name };
    },
    [open, settings?.branch_name],
  );
  const corpus = corpusState ?? null;

  const activeTab = tabs.find((t) => t.name === tabName) ?? tabs[0];
  const rows = useMemo<ImportRow[]>(
    () =>
      activeTab && corpus
        ? buildRows(kind, activeTab, mapping, corpus, { category: targetCategory, rowMode })
        : [],
    [activeTab, corpus, kind, mapping, targetCategory, rowMode],
  );
  const validRows = useMemo(() => rows.filter((r) => r.ok), [rows]);
  const matched = validRows.filter((r) => r.existingId).length;
  const fresh = validRows.length - matched;
  const ignored = rows.filter((r) => r.ignored).length;
  const invalid = rows.length - validRows.length - ignored;
  const warned = validRows.filter((r) => r.warning).length;
  const deviceRows = validRows.filter((r) => r.rowType === 'device').length;
  const bulkRows = validRows.filter((r) => r.rowType === 'bulk').length;
  const offline = typeof navigator !== 'undefined' && !navigator.onLine;
  const fields = FIELDS[kind];
  const previewKeys = PREVIEW_FIELDS[kind];
  const fieldLabel = (key: string) => fields.find((f) => f.key === key)?.label ?? key;
  /** A required column the sheet never named: rows cannot import until it is pointed at one. */
  const missingRequired = fields.filter((f) => f.required && (mapping[f.key] ?? -1) < 0);
  const droppedColumns = activeTab ? unmappedColumns(activeTab.headers, mapping).slice(0, 6) : [];
  const categoryOptions = useMemo(() => {
    const seen = new Set((corpus?.products ?? []).map((p) => p.category).filter(Boolean) as string[]);
    return [...seen, ...PRODUCT_CATEGORY_SUGGESTIONS.filter((c) => !seen.has(c))];
  }, [corpus]);
  const bannerRows = activeTab?.banner ?? [];

  const reset = () => {
    setStep('source');
    setTabs([]);
    setTabName('');
    setSourceLabel('');
    setMapping({});
    setTargetCategory('');
    setRowMode('auto');
    setResult(null);
    setError('');
    setSheetUrl('');
  };

  const close = () => {
    reset();
    onClose();
  };

  /** Choosing a sheet re-detects what it holds and re-guesses the column mapping. */
  const chooseTab = (tab: ParsedTab) => {
    const detected = detectKind(tab.headers, tab.name) ?? kind;
    setKind(detected);
    setTabName(tab.name);
    setMapping(autoMap(tab.headers, FIELDS[detected]));
    setError('');
  };

  /** When the detected header row is wrong, re-slice the same tab instead of re-uploading the file. */
  const chooseHeaderRow = (index: number) => {
    if (!activeTab) return;
    const next = retab(activeTab, index);
    setTabs((prev) => prev.map((t) => (t.name === activeTab.name ? next : t)));
    const detected = detectKind(next.headers, next.name) ?? kind;
    setKind(detected);
    setMapping(autoMap(next.headers, FIELDS[detected]));
  };

  const acceptTabs = useCallback(
    (raw: ParsedTab[], label: string) => {
      const needle = IMPORT_KINDS.find((k) => k.value === kind);
      const clean = usableTabs(raw);
      if (clean.length === 0) {
        setError('No readable rows found. There needs to be a header line with column names, then data under it.');
        return;
      }
      setTabs(clean);
      setSourceLabel(label);
      const preferred =
        clean.find((t) => (needle ? t.name.toLowerCase().includes(needle.sheetName.toLowerCase()) : false)) ??
        clean.find((t) => detectKind(t.headers, t.name) !== null) ??
        clean[0];
      chooseTab(preferred);
      setStep('map');
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [kind],
  );

  const seededFrom = useRef<DataImportModalProps['seed']>(null);
  useEffect(() => {
    if (!open || !seed || seededFrom.current === seed) return;
    seededFrom.current = seed;
    acceptTabs(seed.tabs, seed.label);
  }, [open, seed, acceptTabs]);

  const onFile = async (file: File) => {
    setError('');
    setBusy(true);
    try {
      acceptTabs(await readFileTabs(file), file.name);
    } catch {
      setError('Could not read that file. Use an .xlsx, .xls or .csv spreadsheet.');
    } finally {
      setBusy(false);
    }
  };

  const onUrl = async () => {
    setError('');
    setBusy(true);
    try {
      const fetched = await fetchGoogleSheetTabs(sheetUrl, (url) => api.googleSheetsFetch(url));
      acceptTabs(fetched, sheetUrl.trim());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not fetch that sheet');
    } finally {
      setBusy(false);
    }
  };

  const commit = async () => {
    if (!settings || !user || validRows.length === 0) return;
    setBusy(true);
    setError('');
    try {
      const outcome = await runDataImport({
        kind,
        rows: validRows,
        mode,
        branchId: settings.branch_id,
        actorId: user.id,
        actorName: user.display_name,
        source: sourceLabel || 'spreadsheet',
      });
      setResult(outcome);
      setStep('done');
      toast(
        'success',
        `Imported ${outcome.added} new, ${outcome.updated} updated, ${outcome.skipped} skipped`,
      );
      void syncEngine.syncNow();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import failed');
    } finally {
      setBusy(false);
    }
  };

  const previewColumns: Column<{ row: ImportRow; index: number }>[] = [
    { key: 'idx', header: '#', nowrap: true, render: (v) => <span className="text-slate-500">{v.index + 1}</span> },
    ...(kind === 'inventory'
      ? [
          {
            key: 'rowType',
            header: 'Type',
            nowrap: true,
            render: (v: { row: ImportRow; index: number }) =>
              v.row.rowType === 'device' ? (
                <span className="badge bg-sky-500/15 text-sky-300">
                  <Smartphone className="mr-1 inline h-3 w-3" /> Device
                </span>
              ) : v.row.rowType === 'bulk' ? (
                <span className="badge bg-emerald-500/15 text-emerald-300">
                  <Package className="mr-1 inline h-3 w-3" /> Accessory
                </span>
              ) : (
                <span className="text-slate-600">—</span>
              ),
          },
        ]
      : []),
    ...previewKeys.map((key, i) => ({
      key,
      header: fieldLabel(key),
      align: MONEY_FIELD.test(key) || key.includes('quantity') ? ('right' as const) : ('left' as const),
      render: (v: { row: ImportRow; index: number }) => {
        const raw = v.row.cells[i] ?? '';
        if (!raw) return <span className="text-slate-600">—</span>;
        return MONEY_FIELD.test(key)
          ? formatCurrency(parseNum(raw), settings ?? undefined)
          : raw;
      },
    })),
    {
      key: 'status',
      header: 'Status',
      nowrap: true,
      render: (v) =>
        v.row.ignored ? (
          <span className="badge bg-navy-700 text-slate-400">{v.row.ignoreReason} — skipped</span>
        ) : v.row.ok ? (
          v.row.warning ? (
            <span className="badge bg-amber-500/15 text-amber-300">
              <AlertTriangle className="mr-1 inline h-3 w-3" /> {v.row.warning}
            </span>
          ) : v.row.existingId ? (
            <span className="badge bg-sky-500/15 text-sky-300">
              <Table2 className="mr-1 inline h-3 w-3" /> Already on system
            </span>
          ) : (
            <span className="badge bg-emerald-500/15 text-emerald-300">
              <CheckCircle2 className="mr-1 inline h-3 w-3" /> New
            </span>
          )
        ) : (
          <span className="badge bg-red-500/15 text-red-300">
            <XCircle className="mr-1 inline h-3 w-3" /> {v.row.error}
          </span>
        ),
    },
  ];

  const previewData = validRows
    .concat(rows.filter((r) => !r.ok))
    .slice(0, 10)
    .map((row, index) => ({ row, index }));

  const footer = (
    <div className="flex flex-wrap items-center gap-2">
      {step === 'source' && (
        <>
          <span className="text-xs text-slate-500">Step 1 of 3 — nothing is written yet.</span>
          <div className="flex-1" />
          <button className="btn-ghost" onClick={close}>
            Cancel
          </button>
        </>
      )}
      {step === 'map' && (
        <>
          <button className="btn-ghost" onClick={() => setStep('source')} disabled={busy}>
            <ArrowLeft className="h-4 w-4" /> Back
          </button>
          <span className="text-xs text-slate-500">
            {validRows.length} ready
            {kind === 'inventory' && validRows.length > 0 && (
              <span className="text-slate-400">
                {' '}
                · {deviceRows} device{deviceRows === 1 ? '' : 's'} · {bulkRows} bulk
              </span>
            )}
            {invalid > 0 && <span className="text-red-300"> · {invalid} invalid</span>}
            {ignored > 0 && <span className="text-slate-400"> · {ignored} skipped</span>}
          </span>
          <div className="flex-1" />
          <button
            className="btn-primary"
            disabled={validRows.length === 0}
            onClick={() => setStep('commit')}
          >
            Next <ArrowRight className="h-4 w-4" />
          </button>
        </>
      )}
      {step === 'commit' && (
        <>
          <button className="btn-ghost" onClick={() => setStep('map')} disabled={busy}>
            <ArrowLeft className="h-4 w-4" /> Back
          </button>
          <div className="flex-1" />
          <button className="btn-primary" disabled={busy || validRows.length === 0} onClick={() => void commit()}>
            {busy ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" /> Importing…
              </>
            ) : (
              <>
                <FileUp className="h-4 w-4" /> Import {validRows.length} row{validRows.length === 1 ? '' : 's'}
              </>
            )}
          </button>
        </>
      )}
      {step === 'done' && (
        <>
          <button
            className="btn-secondary"
            onClick={() => {
              reset();
              setKind(defaultKind);
            }}
          >
            Import another sheet
          </button>
          <div className="flex-1" />
          <button className="btn-primary" onClick={close}>
            Done
          </button>
        </>
      )}
    </div>
  );

  return (
    <Modal
      open={open}
      onClose={close}
      wide
      title={`Import ${IMPORT_KINDS.find((k) => k.value === kind)?.label ?? 'data'}`}
      footer={footer}
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          {STEPS.map((s, i) => {
            const state =
              STEPS.findIndex((x) => x.id === step) === i
                ? 'current'
                : STEPS.findIndex((x) => x.id === step) > i || step === 'done'
                  ? 'past'
                  : 'future';
            return (
              <span
                key={s.id}
                className={`badge ${
                  state === 'current'
                    ? 'bg-emerald-500/20 text-emerald-300'
                    : state === 'past'
                      ? 'bg-navy-700 text-emerald-400/80'
                      : 'bg-navy-700 text-slate-500'
                }`}
              >
                {i + 1}. {s.label}
              </span>
            );
          })}
        </div>

        {error && (
          <p className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-300">{error}</p>
        )}

        {step === 'source' && (
          <div className="space-y-4">
            <div>
              <label className="label">What are you importing?</label>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {IMPORT_KINDS.map((k) => (
                  <button
                    key={k.value}
                    className={`rounded-lg border p-2.5 text-left text-xs transition-colors ${
                      kind === k.value
                        ? 'border-emerald-400/60 bg-emerald-500/10 text-emerald-200'
                        : 'border-navy-600 bg-navy-800 text-slate-300 hover:border-navy-500'
                    }`}
                    onClick={() => setKind(k.value)}
                  >
                    <span className="block font-medium">{k.label}</span>
                    <span className="mt-0.5 block text-[11px] text-slate-500">{k.blurb}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="flex gap-2">
              <button
                className={`badge ${sourceTab === 'file' ? 'bg-emerald-500/20 text-emerald-300' : 'bg-navy-700 text-slate-400'}`}
                onClick={() => setSourceTab('file')}
              >
                <FileSpreadsheet className="mr-1 inline h-3 w-3" /> Excel / CSV file
              </button>
              <button
                className={`badge ${sourceTab === 'link' ? 'bg-emerald-500/20 text-emerald-300' : 'bg-navy-700 text-slate-400'}`}
                onClick={() => setSourceTab('link')}
              >
                <Link2 className="mr-1 inline h-3 w-3" /> Google Sheet link
              </button>
            </div>

            {sourceTab === 'file' ? (
              <div
                className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed p-8 text-center transition-colors ${
                  dragging ? 'border-emerald-400 bg-emerald-500/10' : 'border-navy-600 hover:border-navy-500'
                }`}
                onClick={() => fileInputRef.current?.click()}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragging(false);
                  const file = e.dataTransfer.files?.[0];
                  if (file) void onFile(file);
                }}
              >
                <Upload className="h-6 w-6 text-slate-400" />
                <p className="text-sm font-medium">Drop an .xlsx, .xls or .csv file here, or click to browse</p>
                <p className="text-xs text-slate-500">
                  Parsed in the browser, so this works with the till completely offline.
                </p>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void onFile(file);
                    e.target.value = '';
                  }}
                />
              </div>
            ) : (
              <div className="space-y-2">
                <label className="label">Paste the sheet address</label>
                <input
                  className="input"
                  placeholder="https://docs.google.com/spreadsheets/d/…/edit#gid=0"
                  value={sheetUrl}
                  onChange={(e) => setSheetUrl(e.target.value)}
                />
                <p className="text-xs text-slate-500">
                  Share links and published CSV URLs both work — the tab picker handles multi-tab sheets.
                  The sheet must be shared as “Anyone with the link → Viewer”.
                </p>
                <button
                  className="btn-primary"
                  disabled={busy || sheetUrl.trim() === '' || offline}
                  onClick={() => void onUrl()}
                >
                  {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link2 className="h-4 w-4" />}
                  Fetch sheet
                </button>
                {offline && (
                  <p className="text-xs text-amber-300">
                    You are offline — a Google Sheet needs a connection. Excel and CSV import still work.
                  </p>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-navy-700 bg-navy-800/60 p-3">
              <span className="text-xs text-slate-400">No sheet yet?</span>
              <button className="btn-secondary !py-1.5 text-xs" onClick={() => downloadTemplate(kind, 'xlsx')}>
                <Download className="h-3.5 w-3.5" /> {IMPORT_KINDS.find((k) => k.value === kind)?.label} template (.xlsx)
              </button>
              <button className="btn-ghost !py-1.5 text-xs" onClick={() => downloadTemplate(kind, 'csv')}>
                <Download className="h-3.5 w-3.5" /> CSV
              </button>
            </div>
          </div>
        )}

        {step === 'map' && activeTab && (
          <div className="space-y-4">
            {tabs.length > 1 && (
              <div>
                <label className="label">Sheet tab</label>
                <div className="flex flex-wrap gap-2">
                  {tabs.map((t) => (
                    <button
                      key={t.name}
                      className={`badge cursor-pointer ${
                        t.name === activeTab.name
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : 'bg-navy-700 text-slate-300 hover:bg-navy-600'
                      }`}
                      onClick={() => chooseTab(t)}
                    >
                      {t.name} ({t.rows.length})
                    </button>
                  ))}
                </div>
              </div>
            )}

            {bannerRows.length > 1 && (
              <div>
                <label className="label">Header row</label>
                <select
                  className="input max-w-md"
                  value={activeTab.headerRow ?? bannerRows.length - 1}
                  onChange={(e) => chooseHeaderRow(Number(e.target.value))}
                >
                  {bannerRows.map((row, i) => (
                    <option key={i} value={i}>
                      Row {i + 1} — {row.filter(Boolean).slice(0, 6).join(' | ') || 'blank row'}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-[11px] text-slate-500">
                  Skipped {activeTab.headerRow ?? 0} title or blank row{activeTab.headerRow === 1 ? '' : 's'} above the
                  column names. Pick another row if that guess is wrong.
                </p>
              </div>
            )}

            <div>
              <label className="label">Importing as</label>
              <select
                className="input max-w-xs"
                value={kind}
                onChange={(e) => {
                  const next = e.target.value as ImportKind;
                  setKind(next);
                  setMapping(autoMap(activeTab.headers, FIELDS[next]));
                }}
              >
                {IMPORT_KINDS.map((k) => (
                  <option key={k.value} value={k.value}>
                    {k.label}
                  </option>
                ))}
              </select>
            </div>

            {kind === 'inventory' && (
              <div>
                <label className="label">Row type</label>
                <select
                  className="input max-w-xs"
                  value={rowMode}
                  onChange={(e) => setRowMode(e.target.value as RowMode)}
                >
                  {ROW_MODES.map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.label}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-[11px] text-slate-500">
                  {ROW_MODES.find((m) => m.value === rowMode)?.blurb}
                </p>
              </div>
            )}

            {(kind === 'accessory' || kind === 'inventory') && (
              <div>
                <label className="label">Target category</label>
                <select
                  className="input max-w-xs"
                  value={targetCategory}
                  onChange={(e) => setTargetCategory(e.target.value)}
                >
                  <option value="">Use whatever the sheet says</option>
                  {categoryOptions.map((category) => (
                    <option key={category} value={category}>
                      {category}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-[11px] text-slate-500">
                  A row that names its own category keeps it; this fills the category in for the rows that do not.
                </p>
              </div>
            )}

            <div>
              <div className="mb-2 flex items-center justify-between gap-2">
                <label className="label mb-0">Map columns</label>
                <button
                  className="btn-ghost !py-1 text-[11px]"
                  onClick={() => setMapping(autoMap(activeTab.headers, fields))}
                >
                  Re-guess mapping
                </button>
              </div>
              {missingRequired.length > 0 && (
                <p className="mb-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 text-xs text-amber-300">
                  Not found in this sheet: {missingRequired.map((f) => f.label).join(', ')}. Point those at a column or
                  the rows will be rejected — nothing gets invented for them.
                </p>
              )}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {fields.map((field) => (
                  <div key={field.key}>
                    <label className="label">
                      {field.label}
                      {field.required ? ' *' : ''}
                    </label>
                    <select
                      className="input"
                      value={mapping[field.key] ?? -1}
                      onChange={(e) => setMapping((m) => ({ ...m, [field.key]: Number(e.target.value) }))}
                    >
                      <option value={-1}>— not mapped —</option>
                      {activeTab.headers.map((h, i) => (
                        <option key={i} value={i}>
                          {h || `Column ${i + 1}`}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>
              {droppedColumns.length > 0 && (
                <p className="mt-2 text-[11px] text-slate-500">
                  Left alone and never an error: {droppedColumns.join(', ')}
                  {droppedColumns.length < unmappedColumns(activeTab.headers, mapping).length ? ', …' : ''}. Point one
                  at “{fieldLabel('notes')}” if you want it kept.
                </p>
              )}
            </div>

            <div className="rounded-lg border border-navy-700">
              <ResponsiveTable
                data={previewData}
                columns={previewColumns}
                rowKey={(v) => String(v.index)}
                minWidth="640px"
                emptyState={<p className="px-3 py-8 text-center text-xs text-slate-500">No rows under that header.</p>}
                mobileCard={(v) => (
                  <div className="space-y-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 text-sm font-medium text-slate-200">
                        #{v.index + 1} {v.row.label}
                      </div>
                      {v.row.ignored ? (
                        <span className="badge shrink-0 bg-navy-700 text-slate-400">Skipped</span>
                      ) : v.row.ok ? (
                        <span className="flex shrink-0 flex-col items-end gap-1">
                          {kind === 'inventory' && (
                            <span
                              className={`badge ${
                                v.row.rowType === 'device' ? 'bg-sky-500/15 text-sky-300' : 'bg-emerald-500/15 text-emerald-300'
                              }`}
                            >
                              {v.row.rowType === 'device' ? 'Device' : 'Accessory'}
                            </span>
                          )}
                          {v.row.warning ? (
                            <span className="badge bg-amber-500/15 text-amber-300">
                              <AlertTriangle className="mr-1 inline h-3 w-3" /> Check
                            </span>
                          ) : (
                            <span className="badge bg-emerald-500/15 text-emerald-300">
                              <CheckCircle2 className="mr-1 inline h-3 w-3" /> {v.row.existingId ? 'Update' : 'New'}
                            </span>
                          )}
                        </span>
                      ) : (
                        <span className="badge shrink-0 bg-red-500/15 text-red-300">{v.row.error}</span>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-400">
                      {previewKeys.map((key, i) => {
                        const raw = v.row.cells[i];
                        if (!raw) return null;
                        return (
                          <span key={key}>
                            {fieldLabel(key)}{' '}
                            <span className="text-slate-200">
                              {MONEY_FIELD.test(key) ? formatCurrency(parseNum(raw), settings ?? undefined) : raw}
                            </span>
                          </span>
                        );
                      })}
                    </div>
                    {v.row.warning && v.row.ok && (
                      <p className="text-[11px] text-amber-300/90">{v.row.warning}</p>
                    )}
                  </div>
                )}
              />
              {rows.length > previewData.length && (
                <p className="border-t border-navy-700 p-2 text-center text-[11px] text-slate-500">
                  Showing {previewData.length} of {rows.length} rows — {validRows.length} will import
                  {ignored > 0 ? `, ${ignored} blank or totals row${ignored === 1 ? '' : 's'} ignored` : ''}
                </p>
              )}
            </div>
          </div>
        )}

        {step === 'commit' && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {(
                [
                  {
                    value: 'skip',
                    title: 'Skip duplicates',
                    body: 'Rows that already exist on the system are left untouched.',
                  },
                  {
                    value: 'update',
                    title: 'Update existing',
                    body: 'Existing rows take the new prices, stock and details. Stock moves through the ledger, so sold units never resurrect.',
                  },
                ] as { value: ImportMode; title: string; body: string }[]
              ).map((option) => (
                <button
                  key={option.value}
                  className={`rounded-lg border p-3 text-left transition-colors ${
                    mode === option.value
                      ? 'border-emerald-400/60 bg-emerald-500/10'
                      : 'border-navy-600 bg-navy-800 hover:border-navy-500'
                  }`}
                  onClick={() => setMode(option.value)}
                >
                  <span className="block text-sm font-medium text-slate-200">{option.title}</span>
                  <span className="mt-0.5 block text-xs text-slate-400">{option.body}</span>
                </button>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
              <div className="rounded-lg border border-navy-700 bg-navy-800/60 p-3">
                <div className="text-lg font-semibold text-emerald-300">{fresh}</div>
                <div className="text-[11px] text-slate-400">New records</div>
              </div>
              <div className="rounded-lg border border-navy-700 bg-navy-800/60 p-3">
                <div className="text-lg font-semibold text-sky-300">{mode === 'update' ? matched : 0}</div>
                <div className="text-[11px] text-slate-400">Updates</div>
              </div>
              <div className="rounded-lg border border-navy-700 bg-navy-800/60 p-3">
                <div className="text-lg font-semibold text-slate-300">{mode === 'update' ? 0 : matched}</div>
                <div className="text-[11px] text-slate-400">Skipped duplicates</div>
              </div>
              <div className="rounded-lg border border-navy-700 bg-navy-800/60 p-3">
                <div className="text-lg font-semibold text-red-300">{invalid}</div>
                <div className="text-[11px] text-slate-400">Rejected rows</div>
              </div>
            </div>

            {kind === 'inventory' && (
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-navy-700 bg-navy-800/60 p-3 text-xs">
                <span className="text-slate-400">Written as</span>
                <span className="badge bg-sky-500/15 text-sky-300">
                  <Smartphone className="mr-1 inline h-3 w-3" /> {deviceRows} serialized device
                  {deviceRows === 1 ? '' : 's'}
                </span>
                <span className="badge bg-emerald-500/15 text-emerald-300">
                  <Package className="mr-1 inline h-3 w-3" /> {bulkRows} bulk item{bulkRows === 1 ? '' : 's'}
                </span>
                {ignored > 0 && <span className="text-slate-500">· {ignored} totals/blank row{ignored === 1 ? '' : 's'} ignored</span>}
              </div>
            )}

            {warned > 0 && (
              <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-300">
                {warned} row{warned === 1 ? '' : 's'} carry a warning — opening balances and price clashes are
                written as real receivables, payables or ledger movements.
              </p>
            )}

            <p className="text-xs text-slate-500">
              From <span className="text-slate-300">{sourceLabel || 'spreadsheet'}</span> into{' '}
              {IMPORT_KINDS.find((k) => k.value === kind)?.label} for branch{' '}
              {settings?.branch_name}. Rows save locally first and queue for MongoDB Atlas automatically.
            </p>
          </div>
        )}

        {step === 'done' && result && (
          <div className="space-y-3">
            <p className="text-sm font-medium text-emerald-300">
              {result.added} added, {result.updated} updated, {result.skipped} skipped
            </p>
            <ul className="space-y-1 text-xs text-slate-400">
              {result.restocked > 0 && (
                <li>{result.restocked} product{result.restocked === 1 ? '' : 's'} restocked through the stock ledger</li>
              )}
              {result.receivables > 0 && (
                <li>{result.receivables} opening receivable{result.receivables === 1 ? '' : 's'} added to Credit</li>
              )}
              {result.payables > 0 && (
                <li>{result.payables} opening payable{result.payables === 1 ? '' : 's'} added to the two-way ledger</li>
              )}
              <li>
                {result.added + result.updated} row{(result.added + result.updated) === 1 ? '' : 's'} saved on this
                device and queued for sync — check the Sync Center if the badge stays amber.
              </li>
            </ul>
          </div>
        )}
      </div>
    </Modal>
  );
}
