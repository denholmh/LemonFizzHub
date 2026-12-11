import {
  BUSINESS_DOCUMENT_KINDS,
  BUSINESS_DOCUMENT_LABELS,
  type BusinessDocumentDto,
  type BusinessDocumentKind,
  type DocumentStatus,
  documentExpiryWords,
  documentName,
} from '@lemonfizz/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, ShieldCheck, Trash } from 'lucide-react';
import { type FormEvent, useEffect, useId, useState } from 'react';
import { AttachmentField, MessageAttachments, usePendingFiles } from '../../components/Attachments';
import { Button, Dialog, FormError, IconButton, Spinner, useToast } from '../../components/ui';
import { api } from '../../lib/api';
import { errorMessage } from '../../lib/rostering';

export const documentKeys = {
  all: ['business-documents'] as const,
  business: (businessId: string) => ['business-documents', businessId] as const,
};

const STATUS_PILLS: Record<DocumentStatus, string> = {
  no_expiry: 'pill',
  current: 'pill pill-leaf',
  expiring: 'pill pill-lemon',
  expired: 'pill pill-danger',
};
const STATUS_WORDS: Record<DocumentStatus, string> = {
  no_expiry: 'On file',
  current: 'Current',
  expiring: 'Runs out soon',
  expired: 'Run out',
};

/** An admin's view of a business's documents, loaded on its page. */
export function BusinessDocumentsCard({ businessId, canChange }: { businessId: string; canChange: boolean }) {
  const list = useQuery({
    queryKey: documentKeys.business(businessId),
    queryFn: () => api.businessDocuments.list(businessId),
    retry: false,
  });
  if (list.isError) return null;
  return (
    <DocumentsCard
      businessId={businessId}
      documents={list.data}
      canChange={canChange}
      note="Confidential: only the business and admins who see confidential records."
    />
  );
}

/**
 * Insurance, licences and certificates, with when each runs out. The business and Lemon Fizz are
 * reminded a month before, and told when one has run out; renewing replaces the file and date.
 */
export function DocumentsCard({
  businessId,
  documents,
  canChange,
  note,
  headingLevel = 'h2',
}: {
  businessId: string;
  documents: BusinessDocumentDto[] | undefined;
  canChange: boolean;
  note?: string;
  headingLevel?: 'h2' | 'h3';
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [editing, setEditing] = useState<BusinessDocumentDto | 'new' | null>(null);
  const Heading = headingLevel;

  async function remove(d: BusinessDocumentDto) {
    if (!window.confirm(`Remove ${documentName(d).toLowerCase()}?`)) return;
    try {
      await api.businessDocuments.remove(d.id);
      await queryClient.invalidateQueries({ queryKey: documentKeys.all });
      await queryClient.invalidateQueries({ queryKey: ['my-businesses'] });
      toast('Document removed');
    } catch (err) {
      toast(errorMessage(err, 'Could not remove it.'), 'error');
    }
  }

  return (
    <section className="card stack" aria-labelledby={`documents-${businessId}`}>
      <div className="card-header" style={{ marginBottom: 0 }}>
        <Heading id={`documents-${businessId}`}>Insurance and documents</Heading>
        {canChange ? (
          <Button size="sm" icon={<Plus />} onClick={() => setEditing('new')}>
            Add a document
          </Button>
        ) : null}
      </div>
      {!documents ? (
        <Spinner />
      ) : documents.length === 0 ? (
        <p className="muted">
          Nothing on file yet. Public liability insurance, food or other licences and certificates go here,
          with when they run out.
        </p>
      ) : (
        <ul className="list">
          {documents.map((d) => (
            <li key={d.id} className="list-row">
              <span className="grow">
                <strong>{documentName(d)}</strong>
                {d.title ? <span className="muted"> · {BUSINESS_DOCUMENT_LABELS[d.kind]}</span> : null}
                <span
                  className={d.status === 'expired' ? 'small text-danger' : 'small'}
                  style={{ display: 'block' }}
                >
                  {documentExpiryWords(d)}
                  {d.uploadedBy ? <span className="muted"> · added by {d.uploadedBy.name}</span> : null}
                </span>
                <MessageAttachments attachments={d.files} />
              </span>
              <span className={STATUS_PILLS[d.status]}>{STATUS_WORDS[d.status]}</span>
              {canChange ? (
                <>
                  <IconButton
                    label={`Update ${documentName(d).toLowerCase()}`}
                    size="sm"
                    onClick={() => setEditing(d)}
                  >
                    <Pencil />
                  </IconButton>
                  <IconButton
                    label={`Remove ${documentName(d).toLowerCase()}`}
                    size="sm"
                    onClick={() => void remove(d)}
                  >
                    <Trash />
                  </IconButton>
                </>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {note ? <p className="small muted">{note}</p> : null}
      <DocumentDialog businessId={businessId} editing={editing} onClose={() => setEditing(null)} />
    </section>
  );
}

function DocumentDialog({
  businessId,
  editing,
  onClose,
}: {
  businessId: string;
  editing: BusinessDocumentDto | 'new' | null;
  onClose: () => void;
}) {
  const id = useId();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [kind, setKind] = useState<BusinessDocumentKind>('insurance');
  const [title, setTitle] = useState('');
  const [expiresOn, setExpiresOn] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tray = usePendingFiles();
  const { reset } = tray;

  useEffect(() => {
    if (!editing) return;
    const d = editing === 'new' ? null : editing;
    setKind(d?.kind ?? 'insurance');
    setTitle(d?.title ?? '');
    setExpiresOn(d?.expiresOn ?? '');
    reset(d?.files ?? []);
    setError(null);
  }, [editing, reset]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!editing) return;
    if (tray.uploading) return setError('Wait for the file to finish uploading.');
    if (tray.failed) return setError('Remove the files that could not be uploaded.');
    if (tray.readyIds.length === 0) return setError('Add the document itself: a PDF or a photo of it.');
    setBusy(true);
    setError(null);
    const body = { kind, title, expiresOn: expiresOn || null, attachmentIds: tray.readyIds };
    try {
      if (editing === 'new') await api.businessDocuments.create(businessId, body);
      else await api.businessDocuments.update(editing.id, body);
      await queryClient.invalidateQueries({ queryKey: documentKeys.all });
      await queryClient.invalidateQueries({ queryKey: ['my-businesses'] });
      toast(editing === 'new' ? 'Document added' : 'Document updated');
      onClose();
    } catch (err) {
      setError(errorMessage(err, 'Could not save the document.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={editing !== null}
      onClose={onClose}
      title={
        editing === 'new' ? 'Add a document' : `Update ${editing ? documentName(editing).toLowerCase() : ''}`
      }
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" form={`${id}-form`} variant="primary" icon={<ShieldCheck />} busy={busy}>
            Save document
          </Button>
        </>
      }
    >
      <form id={`${id}-form`} className="stack" onSubmit={save}>
        {editing && editing !== 'new' ? (
          <p className="small muted">
            Renewed it? Replace the file and change the date: the reminders start again from the new date.
          </p>
        ) : null}
        <div className="row wrap" style={{ alignItems: 'flex-end' }}>
          <div className="field">
            <label htmlFor={`${id}-kind`}>What it is</label>
            <select
              id={`${id}-kind`}
              className="select"
              value={kind}
              onChange={(e) => setKind(e.target.value as BusinessDocumentKind)}
            >
              {BUSINESS_DOCUMENT_KINDS.map((k) => (
                <option key={k} value={k}>
                  {BUSINESS_DOCUMENT_LABELS[k]}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor={`${id}-expires`}>
              Runs out <span className="muted">(if it does)</span>
            </label>
            <input
              id={`${id}-expires`}
              className="input"
              type="date"
              value={expiresOn}
              onChange={(e) => setExpiresOn(e.target.value)}
            />
          </div>
        </div>
        <div className="field">
          <label htmlFor={`${id}-title`}>
            Name <span className="muted">(optional)</span>
          </label>
          <input
            id={`${id}-title`}
            className="input"
            maxLength={120}
            placeholder={
              kind === 'licence'
                ? 'Food business licence'
                : kind === 'certificate'
                  ? 'Food safety supervisor'
                  : ''
            }
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </div>
        <AttachmentField
          tray={tray}
          limit={5}
          label="The document"
          addLabel="Add the file"
          hint="A PDF, or a clear photo of each page."
        />
        <FormError message={error} />
      </form>
    </Dialog>
  );
}
