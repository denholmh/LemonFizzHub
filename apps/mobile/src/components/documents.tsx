import {
  BUSINESS_DOCUMENT_KINDS,
  BUSINESS_DOCUMENT_LABELS,
  type BusinessDocumentDto,
  type BusinessDocumentKind,
  colors,
  DATE_RE,
  documentExpiryWords,
  documentName,
  MAX_ATTACHMENTS_PER_MESSAGE,
} from '@lemonfizz/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { AccessibilityInfo, Alert, Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api } from '../lib/api';
import { errorMessage } from '../lib/rostering';
import { AttachSheet, MessageFiles, PendingTray, usePendingFiles } from './attachments';
import { Button, Card, Choices, Field, Muted, SectionTitle, Tag } from './ui';

const TONES = { no_expiry: 'plain', current: 'leaf', expiring: 'lemon', expired: 'alert' } as const;
const WORDS = {
  no_expiry: 'On file',
  current: 'Current',
  expiring: 'Runs out soon',
  expired: 'Run out',
} as const;

/** Insurance, licences and certificates on My business: what's on file and when each runs out. */
export function DocumentsSection({
  businessId,
  documents,
}: {
  businessId: string;
  documents: BusinessDocumentDto[];
}) {
  const [editing, setEditing] = useState<BusinessDocumentDto | 'new' | null>(null);
  return (
    <>
      <SectionTitle>Insurance and documents</SectionTitle>
      <Card style={{ gap: 12 }}>
        {documents.length === 0 ? (
          <Muted>
            Nothing on file yet. Add your public liability insurance, licences and certificates here.
          </Muted>
        ) : (
          documents.map((d) => (
            <View key={d.id} style={{ gap: 6 }}>
              <View accessible style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={{ fontSize: 16, fontWeight: '600', color: colors.ink }}>
                    {documentName(d)}
                  </Text>
                  <Text style={{ fontSize: 14, color: d.status === 'expired' ? colors.alert : colors.muted }}>
                    {documentExpiryWords(d)}
                  </Text>
                </View>
                <Tag label={WORDS[d.status]} tone={TONES[d.status]} />
              </View>
              <MessageFiles attachments={d.files} />
              <Button
                label={`Update ${documentName(d).toLowerCase()}`}
                variant="secondary"
                onPress={() => setEditing(d)}
              />
            </View>
          ))
        )}
        <Button
          label="Add a document"
          variant={documents.length ? 'secondary' : 'primary'}
          onPress={() => setEditing('new')}
        />
        <Muted>
          Only your business and Lemon Fizz admins see these. We'll remind you a month before one runs out.
        </Muted>
      </Card>
      <DocumentSheet businessId={businessId} editing={editing} onClose={() => setEditing(null)} />
    </>
  );
}

const pad = (n: string) => n.padStart(2, '0');

/** A date typed as day, month and year: easier on a phone than a free-text date. */
function DateParts({
  label,
  initial,
  onChange,
}: {
  label: string;
  initial: string;
  onChange: (iso: string) => void;
}) {
  const [y, m, d] = initial ? initial.split('-') : ['', '', ''];
  const [day, setDay] = useState(d ?? '');
  const [month, setMonth] = useState(m ?? '');
  const [year, setYear] = useState(y ?? '');
  function update(next: { day?: string; month?: string; year?: string }) {
    const parts = { day, month, year, ...next };
    setDay(parts.day);
    setMonth(parts.month);
    setYear(parts.year);
    const iso = `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`;
    onChange(
      parts.year.length === 4 && DATE_RE.test(iso)
        ? iso
        : parts.day || parts.month || parts.year
          ? 'invalid'
          : '',
    );
  }
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ fontSize: 15, fontWeight: '600', color: colors.ink }}>{label}</Text>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <View style={{ flex: 1 }}>
          <Field
            label="Day"
            value={day}
            onChangeText={(t) => update({ day: t.replace(/\D/g, '') })}
            keyboardType="number-pad"
            maxLength={2}
          />
        </View>
        <View style={{ flex: 1 }}>
          <Field
            label="Month"
            value={month}
            onChangeText={(t) => update({ month: t.replace(/\D/g, '') })}
            keyboardType="number-pad"
            maxLength={2}
          />
        </View>
        <View style={{ flex: 1.4 }}>
          <Field
            label="Year"
            value={year}
            onChangeText={(t) => update({ year: t.replace(/\D/g, '') })}
            keyboardType="number-pad"
            maxLength={4}
          />
        </View>
      </View>
    </View>
  );
}

function DocumentSheet({
  businessId,
  editing,
  onClose,
}: {
  businessId: string;
  editing: BusinessDocumentDto | 'new' | null;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const tray = usePendingFiles();
  const { restore, take } = tray;
  const [kind, setKind] = useState<BusinessDocumentKind>('insurance');
  const [title, setTitle] = useState('');
  const [expiresOn, setExpiresOn] = useState('');
  const [attaching, setAttaching] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!editing) return;
    const d = editing === 'new' ? null : editing;
    take();
    setKind(d?.kind ?? 'insurance');
    setTitle(d?.title ?? '');
    setExpiresOn(d?.expiresOn ?? '');
    if (d) restore(d.files);
    setError(null);
  }, [editing, restore, take]);

  async function save() {
    if (!editing) return;
    if (expiresOn === 'invalid') return setError('Check the date: day, month and a four-digit year.');
    if (tray.uploading) return setError('Wait for the file to finish uploading.');
    if (tray.failed) return setError('Remove the files that could not be uploaded.');
    const attachmentIds = tray.files.flatMap((f) => (f.attachment ? [f.attachment.id] : []));
    if (attachmentIds.length === 0) return setError('Add the document itself: a PDF or a photo of it.');
    setBusy(true);
    setError(null);
    const body = { kind, title, expiresOn: expiresOn || null, attachmentIds };
    try {
      if (editing === 'new') await api.businessDocuments.create(businessId, body);
      else await api.businessDocuments.update(editing.id, body);
      await queryClient.invalidateQueries({ queryKey: ['my-businesses'] });
      AccessibilityInfo.announceForAccessibility('Document saved');
      take();
      onClose();
    } catch (err) {
      setError(errorMessage(err, 'Could not save the document.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      visible={editing !== null}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onClose}
    >
      <View style={{ flex: 1, backgroundColor: colors.cream }}>
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
            paddingHorizontal: 8,
            paddingTop: Math.max(insets.top, 8),
            paddingBottom: 4,
            borderBottomWidth: 1,
            borderBottomColor: '#EFE8D2',
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close"
            onPress={onClose}
            style={{ minHeight: 48, minWidth: 72, justifyContent: 'center', paddingHorizontal: 8 }}
          >
            <Text style={{ fontSize: 17, fontWeight: '600', color: colors.leaf }}>Close</Text>
          </Pressable>
          <Text
            accessibilityRole="header"
            numberOfLines={1}
            style={{ flex: 1, textAlign: 'center', fontSize: 17, fontWeight: '700', color: colors.ink }}
          >
            {editing === 'new' ? 'Add a document' : 'Update document'}
          </Text>
          <View style={{ minWidth: 72 }} />
        </View>
        <ScrollView
          contentContainerStyle={{ padding: 16, gap: 16, paddingBottom: 48 }}
          keyboardShouldPersistTaps="handled"
        >
          {editing && editing !== 'new' ? (
            <Muted>
              Renewed it? Replace the file and change the date: the reminders start again from the new date.
            </Muted>
          ) : null}
          <Choices
            label="What it is"
            value={kind}
            onChange={setKind}
            options={BUSINESS_DOCUMENT_KINDS.map((k) => ({ value: k, label: BUSINESS_DOCUMENT_LABELS[k] }))}
          />
          <Field label="Name (optional)" value={title} onChangeText={setTitle} maxLength={120} />
          <DateParts
            key={editing === 'new' ? 'new' : (editing?.id ?? 'none')}
            label="Runs out (if it does)"
            initial={editing && editing !== 'new' ? (editing.expiresOn ?? '') : ''}
            onChange={setExpiresOn}
          />
          <View style={{ gap: 8 }}>
            <Text style={{ fontSize: 15, fontWeight: '600', color: colors.ink }}>The document</Text>
            <PendingTray files={tray.files} onRemove={tray.remove} />
            <Button
              label={tray.files.length ? 'Add another page' : 'Add the file'}
              variant="secondary"
              disabled={tray.files.length >= 5}
              onPress={() => setAttaching(true)}
            />
          </View>
          {error ? (
            <Text accessibilityLiveRegion="polite" style={{ color: colors.alert, fontSize: 15 }}>
              {error}
            </Text>
          ) : null}
          <Button label="Save document" busy={busy} onPress={() => void save()} />
        </ScrollView>
        <AttachSheet
          visible={attaching}
          room={Math.min(tray.room, 5 - tray.files.length)}
          onClose={() => setAttaching(false)}
          onPicked={(files) => {
            if (tray.add(files) > 0)
              Alert.alert('That’s a lot of files', `Up to ${Math.min(5, MAX_ATTACHMENTS_PER_MESSAGE)}.`);
          }}
        />
      </View>
    </Modal>
  );
}
