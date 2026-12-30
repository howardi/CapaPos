import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ClipboardPaste,
  Download,
  FileSpreadsheet,
  FileUp,
  Layers,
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
  BRANCH_MODES,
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
  planSheets,
  readFileTabs,
  readPastedTabs,
  retab,
  unmappedColumns,
  usableTabs,
  type BranchMode,
  type ImportCorpus,
  type ImportKind,
  type ImportRow,
  type ParsedTab,
  type RowMode,
  type SheetPlan,
} from '../lib/dataImport';
import { PRODUCT_CATEGORY_SUGGESTIONS } from '../lib/categories';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { api } from '../services/api';
import { syncEngine } from '../services/syncEngine';
import { formatCurrency } from '../utils/currency';

type Step = 'source' | 'map' | 'commit' | 'done';
type SourceTab = 'file' | 'link' | 'paste';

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
  const [branchMode, setBranchMode] = useState<BranchMode>('current');
  const [mode, setMode] = useState<ImportMode>('skip');
  const [sheetUrl, setSheetUrl] = useState('');
  const [pasteText, setPasteText] = useState('');
  const [allSheets, setAllSheets] = useState(false);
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
  /** Whole-workbook mode: every tab keeps its own detected kind, header row and column map. */
  const plans = useMemo<SheetPlan[]>(
    () => (allSheets && corpus ? planSheets(tabs, corpus, { category: targetCategory, rowMode, branchMode }) : []),
    [allSheets, tabs, corpus, targetCategory, rowMode, branchMode],
  );
  const rows = useMemo<ImportRow[]>(() => {
    if (!corpus) return [];
    if (allSheets) return plans.flatMap((plan) => plan.rows);
    const options = { category: targetCategory, rowMode, branchMode };
    return activeTab ? buildRows(kind, activeTab, mapping, corpus, options) : [];
  }, [allSheets, plans, activeTab, corpus, kind, mapping, targetCategory, rowMode, branchMode]);
  const validRows = useMemo(() => rows.filter((r) => r.ok), [rows]);
  const matched = validRows.filter((r) => r.existingId).length;
  const fresh = validRows.length - matched;
  const ignored = rows.filter((r) => r.ignored).length;
  const invalid = rows.length - validRows.length - ignored;
  const warned = validRows.filter((r) => r.warning).length;
  /** Rows the sheet attributes to a branch this till is not: rejected now, redirected in fallback mode. */
  const branchBlocked = rows.filter((r) => r.error?.startsWith('Branch mismatch:')).length;
  const branchRedirects = validRows.filter((r) => r.branchRedirect).length;
  const deviceRows = validRows.filter((r) => r.rowType === 'device').length;
  const bulkRows = validRows.filter((r) => r.rowType === 'bulk').length;
  /** Only a sheet whose rows were typed one at a time has a Device/Accessory column to show. */
  const showsRowType = validRows.some((r) => r.rowType);
  /** Per-tab tallies behind the Import All Sheets summary. */
  const planStats = useMemo(
    () =>
      plans.map((plan) => {
        const ready = plan.rows.filter((r) => r.ok);
        return {
          plan,
          ready: ready.length,
          devices: ready.filter((r) => r.rowType === 'device').length,
          bulk: ready.filter((r) => r.rowType === 'bulk').length,
          invalid: plan.rows.filter((r) => !r.ok && !r.ignored).length,
          ignored: plan.rows.filter((r) => r.ignored).length,
        };
      }),
    [plans],
  );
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
    setBranchMode('current');
    setAllSheets(false);
    setResult(null);
    setError('');
    setSheetUrl('');
    setPasteText('');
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
    setAllSheets(false);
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

  const onPaste = () => {
    setError('');
    setBusy(true);
    try {
      acceptTabs(readPastedTabs(pasteText), 'Pasted table');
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
        // A whole workbook spans devices, stock and people, so the audit entry names the batch by
        // what it was fed as rather than by whichever tab happened to be open.
        kind: allSheets ? 'inventory' : kind,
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
    ...(allSheets
      ? [
          {
            key: 'sheet',
            header: 'Sheet',
            nowrap: true,
            render: (v: { row: ImportRow; index: number }) => (
              <span className="text-slate-400">{v.row.sheet || '—'}</span>
            ),
          },
        ]
      : []),
    ...(showsRowType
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
    // Mixed sheets have no shared column set: a device row's cells are IMEI/qty while a customer's are
    // phone/credit, and reading one against the other's headers shows a phone number as an IMEI. The
    // two fields every builder fills the same way — what the row is called and what it is keyed by.
    ...(allSheets
      ? [
          {
            key: 'label',
            header: 'Item',
            render: (v: { row: ImportRow; index: number }) => v.row.label || <span className="text-slate-600">—</span>,
          },
          {
            key: 'identifier',
            header: 'Keyed by',
            render: (v: { row: ImportRow; index: number }) => (
              <span className="font-mono text-xs text-slate-300">{v.row.identifier || '—'}</span>
            ),
          },
        ]
      : previewKeys.map((key, i) => ({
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
        }))),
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
            {showsRowType && validRows.length > 0 && (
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
                <Link2 className="mr-1 inline h-3 w-3" /> Google Sheet URL
              </button>
              <button
                className={`badge ${sourceTab === 'paste' ? 'bg-emerald-500/20 text-emerald-300' : 'bg-navy-700 text-slate-400'}`}
                onClick={() => setSourceTab('paste')}
              >
                <ClipboardPaste className="mr-1 inline h-3 w-3" /> Paste cells
              </button>
            </div>

            {sourceTab === 'file' && (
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
            )}

            {sourceTab === 'link' && (
              <div className="space-y-2">
                <label className="label">Paste the sheet address</label>
                <input
                  className="input"
                  placeholder="https://docs.google.com/spreadsheets/d/…/edit#gid=0"
                  value={sheetUrl}
                  onChange={(e) => setSheetUrl(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !busy && !offline && sheetUrl.trim() !== '') void onUrl();
                  }}
                />
                <p className="text-xs text-slate-500">
                  Set sharing to “Anyone with the link can view”. Every tab of the sheet is read in one go,
                  so the tab picker and Import All Sheets work exactly as they do for an uploaded file.
                </p>
                <button
                  className="btn-primary"
                  disabled={busy || sheetUrl.trim() === '' || offline}
                  onClick={() => void onUrl()}
                >
                  {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link2 className="h-4 w-4" />}
                  {busy ? 'Loading sheet…' : 'Load Sheet'}
                </button>
                {offline && (
                  <p className="text-xs text-amber-300">
                    You are offline — a Google Sheet link needs a connection. File uploads and pasted cells still work.
                  </p>
                )}
              </div>
            )}

            {sourceTab === 'paste' && (
              <div className="space-y-2">
                <label className="label">Copy the rows, then paste them here</label>
                <textarea
                  className="input min-h-[9rem] font-mono text-xs"
                  spellCheck={false}
                  placeholder={`Item\tIMEI\tStorage\tColour\tCost\tPrice\tQty\niPhone 15\t356789012345678\t128GB\tBlack\t450000\t520000\t\nUSB-C cable\t\t\t\t800\t1800\t120`}
                  value={pasteText}
                  onChange={(e) => setPasteText(e.target.value)}
                />
                <p className="text-xs text-slate-500">
                  Straight out of Google Sheets or Excel — tabs and commas both work, and a title or date line sitting
                  above the column names is skipped for you. Nothing is written until you confirm on the last step.
                </p>
                <div className="flex flex-wrap gap-2">
                  <button className="btn-primary" disabled={busy || pasteText.trim() === ''} onClick={onPaste}>
                    {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Table2 className="h-4 w-4" />}
                    Read pasted table
                  </button>
                  {pasteText !== '' && (
                    <button className="btn-ghost" onClick={() => setPasteText('')}>
                      Clear
                    </button>
                  )}
                </div>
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
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="label mb-0">Sheet tab</label>
                  <button
                    className={`badge cursor-pointer ${
                      allSheets ? 'bg-emerald-500/20 text-emerald-300' : 'bg-navy-700 text-slate-300 hover:bg-navy-600'
                    }`}
                    onClick={() => setAllSheets((on) => !on)}
                  >
                    <Layers className="mr-1 inline h-3 w-3" />
                    {allSheets ? `Importing all ${tabs.length} sheets` : `Import all ${tabs.length} sheets`}
                  </button>
                </div>
                <div className="mt-2 flex flex-wrap gap-2">
                  {tabs.map((t) => (
                    <button
                      key={t.name}
                      className={`badge cursor-pointer ${
                        !allSheets && t.name === activeTab.name
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : 'bg-navy-700 text-slate-300 hover:bg-navy-600'
                      }`}
                      onClick={() => chooseTab(t)}
                    >
                      {t.name} ({t.rows.length})
                    </button>
                  ))}
                </div>
                {allSheets && (
                  <p className="mt-1 text-[11px] text-slate-500">
                    Every tab is read on its own: its own header row, its own guess at what it holds, its own column
                    map. Pick one tab above to fine-tune that sheet by hand instead.
                  </p>
                )}
              </div>
            )}

            {!allSheets && bannerRows.length > 1 && (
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

            {!allSheets && (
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
            )}

            {allSheets && (
              <div className="space-y-2">
                <label className="label">What each sheet was read as</label>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {planStats.map(({ plan, ready, devices, bulk, invalid, ignored }) => (
                    <div
                      key={plan.tab.name}
                      className="rounded-lg border border-navy-700 bg-navy-800/60 p-2.5 text-[11px]"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-medium text-slate-200">{plan.tab.name}</span>
                        <span className="badge shrink-0 bg-navy-700 text-slate-300">
                          {IMPORT_KINDS.find((k) => k.value === plan.kind)?.label}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap gap-x-2 gap-y-0.5 text-slate-400">
                        <span className="text-emerald-300">{ready} ready</span>
                        {devices > 0 && <span className="text-sky-300">{devices} device{devices === 1 ? '' : 's'}</span>}
                        {bulk > 0 && <span>{bulk} bulk</span>}
                        {invalid > 0 && <span className="text-red-300">{invalid} invalid</span>}
                        {ignored > 0 && <span>{ignored} skipped</span>}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {(allSheets || kind === 'inventory') && (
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

            {(allSheets || kind === 'accessory' || kind === 'inventory') && (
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

            {(allSheets || kind === 'inventory' || kind === 'serialized' || kind === 'accessory') && (
              <div>
                <label className="label">Unmatched branch</label>
                <select
                  className="input max-w-xs"
                  value={branchMode}
                  onChange={(e) => setBranchMode(e.target.value as BranchMode)}
                >
                  {BRANCH_MODES.map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.label}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-[11px] text-slate-500">
                  {BRANCH_MODES.find((m) => m.value === branchMode)?.blurb} Either way every row is stocked in{' '}
                  {settings?.branch_name || 'this branch'} — the importer never creates a branch to hold it.
                </p>
                {branchBlocked > 0 && (
                  <p className="mt-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 text-xs text-amber-300">
                    {branchBlocked} row{branchBlocked === 1 ? '' : 's'} name a branch this till is not. Tip:{' '}
                    {allSheets
                      ? ' select a fallback above, or pick one tab to unmap its branch column by hand.'
                      : ` set ${fieldLabel('branch_name')} to “— not mapped —” to import into your current branch, or select a fallback branch above.`}
                  </p>
                )}
                {branchRedirects > 0 && (
                  <p className="mt-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 text-xs text-amber-300">
                    {branchRedirects} row{branchRedirects === 1 ? '' : 's'} named another branch and will be stocked in{' '}
                    {settings?.branch_name || 'this branch'}. Transfer the stock out afterwards if that is wrong.
                  </p>
                )}
              </div>
            )}

            {!allSheets && (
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
                    Not found in this sheet: {missingRequired.map((f) => f.label).join(', ')}. Point those at a column
                    or the rows will be rejected — nothing gets invented for them.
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
                    {droppedColumns.length < unmappedColumns(activeTab.headers, mapping).length ? ', …' : ''}. Point
                    one at “{fieldLabel('notes')}” if you want it kept.
                  </p>
                )}
              </div>
            )}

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
                        {allSheets && v.row.sheet && (
                          <span className="ml-1 text-[11px] font-normal text-slate-500">{v.row.sheet}</span>
                        )}
                      </div>
                      {v.row.ignored ? (
                        <span className="badge shrink-0 bg-navy-700 text-slate-400">Skipped</span>
                      ) : v.row.ok ? (
                        <span className="flex shrink-0 flex-col items-end gap-1">
                          {showsRowType && (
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
                      {allSheets ? (
                        v.row.identifier ? (
                          <span>
                            Keyed by{' '}
                            <span className="font-mono text-[11px] text-slate-200">{v.row.identifier}</span>
                          </span>
                        ) : null
                      ) : (
                        previewKeys.map((key, i) => {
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
                        })
                      )}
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

            {showsRowType && (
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

            {branchRedirects > 0 && (
              <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-300">
                {branchRedirects} row{branchRedirects === 1 ? '' : 's'} name a branch this store does not have. They
                stock under {settings?.branch_name || 'this branch'} — no branch is created for the other name.
              </p>
            )}

            {warned > 0 && (
              <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-300">
                {warned} row{warned === 1 ? '' : 's'} carry a warning — opening balances and price clashes are
                written as real receivables, payables or ledger movements.
              </p>
            )}

            <p className="text-xs text-slate-500">
              From <span className="text-slate-300">{sourceLabel || 'spreadsheet'}</span> into{' '}
              {allSheets
                ? `all ${planStats.length} sheets`
                : IMPORT_KINDS.find((k) => k.value === kind)?.label}{' '}
              for branch {settings?.branch_name}. Rows save locally first and queue for MongoDB Atlas automatically.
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
