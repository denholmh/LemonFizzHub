import {
  guessMapping,
  IMPORT_FIELD_LABELS,
  IMPORT_FIELDS,
  type ImportField,
  type ImportMapping,
  type ImportResultDto,
  parseCsv,
  rowsFromSheet,
} from '@lemonfizz/shared';
import { useQueryClient } from '@tanstack/react-query';
import { FileSpreadsheet, Upload } from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import { Button, Dialog, FormError, useToast } from '../../components/ui';
import { api } from '../../lib/api';
import { plural } from '../../lib/format';
import { errorMessage } from '../../lib/rostering';

const LOGIN_WORDS = { new: 'New login', existing: 'Already signs in', skipped: 'Skipped' } as const;

/**
 * Brings people and businesses in from a spreadsheet, e.g. Connecteam's user export saved as CSV.
 * Pick the file, check which column is which, see exactly what will happen, then import.
 */
export function ImportDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const id = useId();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [fileName, setFileName] = useState<string | null>(null);
  const [table, setTable] = useState<string[][]>([]);
  const [mapping, setMapping] = useState<ImportMapping | null>(null);
  const [preview, setPreview] = useState<ImportResultDto | null>(null);
  const [sendInvites, setSendInvites] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const header = table[0] ?? [];
  const rows = useMemo(() => (mapping ? rowsFromSheet(table, mapping) : []), [table, mapping]);

  function reset() {
    setFileName(null);
    setTable([]);
    setMapping(null);
    setPreview(null);
    setSendInvites(false);
    setError(null);
  }

  async function pick(file: File | undefined) {
    if (!file) return;
    reset();
    const text = await file.text();
    const sheet = parseCsv(text);
    if (sheet.length < 2)
      return setError('That file has no rows under its header. Save the sheet as CSV and try again.');
    setFileName(file.name);
    setTable(sheet);
    setMapping(guessMapping(sheet[0] ?? []));
  }

  async function run(dryRun: boolean) {
    if (!mapping) return;
    if (mapping.email === null) return setError('Choose which column has the email addresses.');
    if (mapping.name === null && mapping.firstName === null)
      return setError('Choose which column has the names.');
    setBusy(true);
    setError(null);
    try {
      const result = await api.importPeople({ rows, dryRun, sendInvites });
      if (dryRun) {
        setPreview(result);
      } else {
        await queryClient.invalidateQueries();
        toast(
          `Imported ${plural(result.counts.newLogins, 'new login')} and ${plural(result.counts.newBusinesses, 'new business')}`,
        );
        reset();
        onClose();
      }
    } catch (err) {
      setError(errorMessage(err, 'Could not read that sheet.'));
    } finally {
      setBusy(false);
    }
  }

  const change = (field: ImportField, value: string) => {
    if (!mapping) return;
    setMapping({ ...mapping, [field]: value === '' ? null : Number(value) });
    setPreview(null);
  };

  return (
    <Dialog
      open={open}
      onClose={() => {
        reset();
        onClose();
      }}
      wide
      title="Import from a spreadsheet"
      footer={
        <>
          <Button
            onClick={() => {
              reset();
              onClose();
            }}
          >
            Cancel
          </Button>
          {preview ? (
            <Button
              variant="primary"
              icon={<Upload />}
              busy={busy}
              disabled={preview.counts.newLogins + preview.counts.existingLogins === 0}
              onClick={() => void run(false)}
            >
              Import {plural(preview.rows.length - preview.counts.skipped, 'row')}
            </Button>
          ) : (
            <Button variant="primary" busy={busy} disabled={!mapping} onClick={() => void run(true)}>
              Check the sheet
            </Button>
          )}
        </>
      }
    >
      <div className="stack">
        <p className="muted">
          Save the sheet as CSV (in Connecteam: export the user list, then open it and save as CSV). Each row
          is a person; give their business and shops to link them. Nothing existing is renamed or removed.
        </p>
        <FormError message={error} />
        <div className="field">
          <label htmlFor={`${id}-file`}>Spreadsheet (CSV)</label>
          <input
            id={`${id}-file`}
            type="file"
            accept=".csv,text/csv,.tsv,.txt"
            className="input"
            onChange={(e) => void pick(e.target.files?.[0])}
          />
          {fileName ? (
            <span className="hint">
              <FileSpreadsheet aria-hidden style={{ width: '1rem', verticalAlign: '-0.15rem' }} /> {fileName}:{' '}
              {plural(table.length - 1, 'row')}
            </span>
          ) : null}
        </div>

        {mapping ? (
          <fieldset className="field">
            <legend>Which column is which</legend>
            <div className="grid" style={{ '--min': '12rem' } as React.CSSProperties}>
              {IMPORT_FIELDS.map((field) => (
                <div key={field} className="field">
                  <label htmlFor={`${id}-${field}`}>{IMPORT_FIELD_LABELS[field]}</label>
                  <select
                    id={`${id}-${field}`}
                    className="select"
                    value={mapping[field] ?? ''}
                    onChange={(e) => change(field, e.target.value)}
                  >
                    <option value="">Not in this sheet</option>
                    {header.map((h, i) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: columns are identified by position
                      <option key={i} value={i}>
                        {h || `Column ${i + 1}`}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
            </div>
            <span className="hint">
              Use Full name, or First and Last name. Several shops in one cell: separate them with commas.
            </span>
          </fieldset>
        ) : null}

        {preview ? (
          <>
            <p role="status">
              <strong>
                {plural(preview.counts.newLogins, 'new login')},{' '}
                {plural(preview.counts.existingLogins, 'existing login')},{' '}
                {plural(preview.counts.newBusinesses, 'new business')},{' '}
                {plural(preview.counts.shopLinks, 'new shop link')}
              </strong>
              {preview.counts.skipped ? ` · ${plural(preview.counts.skipped, 'row')} will be skipped` : ''}
            </p>
            <div className="table-scroll import-preview" style={{ maxHeight: '22rem', overflowY: 'auto' }}>
              <table className="table compact">
                <caption className="visually-hidden">What the import will do, row by row</caption>
                <thead>
                  <tr>
                    <th scope="col">Line</th>
                    <th scope="col">Person</th>
                    <th scope="col">Business</th>
                    <th scope="col">Shops</th>
                    <th scope="col">Result</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.rows.map((r) => (
                    <tr key={r.line}>
                      <td>{r.line}</td>
                      <th scope="row">
                        {r.name || '—'}
                        <span className="small muted" style={{ display: 'block' }}>
                          {r.email}
                        </span>
                      </th>
                      <td>
                        {r.business ?? '—'}
                        {r.businessStatus === 'new' ? <span className="pill pill-lemon"> New</span> : null}
                      </td>
                      <td>{r.shops.join(', ') || '—'}</td>
                      <td>
                        <span
                          className={
                            r.login === 'skipped'
                              ? 'pill pill-danger'
                              : r.login === 'new'
                                ? 'pill pill-leaf'
                                : 'pill'
                          }
                        >
                          {LOGIN_WORDS[r.login]}
                        </span>
                        {r.problems.map((p) => (
                          <span key={p} className="small danger-text" style={{ display: 'block' }}>
                            {p}
                          </span>
                        ))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <label className="check">
              <input
                type="checkbox"
                checked={sendInvites}
                onChange={(e) => setSendInvites(e.target.checked)}
              />
              <span>Email new logins a sign-in link now (otherwise send them later from each business)</span>
            </label>
          </>
        ) : null}
      </div>
    </Dialog>
  );
}
