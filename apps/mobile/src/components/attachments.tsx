import { ApiError } from '@lemonfizz/client';
import {
  type AttachmentDto,
  colors,
  fileSizeLabel,
  isViewableImage,
  MAX_ATTACHMENTS_PER_MESSAGE,
  radii,
} from '@lemonfizz/shared';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { useCallback, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { api } from '../lib/api';
import { TOUCH } from './ui';

const MEDIA_WIDTH = 220;

/** Files in a sent message. Pictures open full screen; videos and documents open in the phone's own viewer. */
export function MessageFiles({ attachments }: { attachments: AttachmentDto[] }) {
  const [viewing, setViewing] = useState<AttachmentDto | null>(null);
  if (attachments.length === 0) return null;
  return (
    <View style={{ gap: 6 }}>
      {attachments.map((a) =>
        isViewableImage(a) ? (
          <Pressable
            key={a.id}
            accessibilityRole="button"
            accessibilityLabel={`Photo ${a.fileName}. Opens full screen`}
            onPress={() => setViewing(a)}
          >
            <Image
              source={{ uri: api.files.url(a.url) }}
              style={{
                width: MEDIA_WIDTH,
                aspectRatio: a.width && a.height ? Math.max(0.5, Math.min(2, a.width / a.height)) : 4 / 3,
                borderRadius: 12,
                backgroundColor: colors.cream,
              }}
              resizeMode="cover"
            />
          </Pressable>
        ) : (
          <Pressable
            key={a.id}
            accessibilityRole="link"
            // Starts with what's shown, so voice control can find it by name.
            accessibilityLabel={`${a.fileName} ${a.kind === 'video' ? 'Video' : a.kind === 'pdf' ? 'PDF' : 'File'}, ${fileSizeLabel(a.size)}, opens outside the app`}
            onPress={() => void Linking.openURL(api.files.url(a.url))}
            style={({ pressed }) => [s.fileCard, pressed && { opacity: 0.7 }]}
          >
            <Text style={s.fileIcon} aria-hidden>
              {a.kind === 'video' ? '▶' : '📄'}
            </Text>
            <View style={{ flexShrink: 1 }}>
              <Text style={s.fileName} numberOfLines={1}>
                {/* The space keeps the name and the size apart when read as one line. */}
                {`${a.fileName} `}
              </Text>
              <Text style={s.fileMeta}>
                {a.kind === 'video' ? 'Video' : a.kind === 'pdf' ? 'PDF' : 'File'}, {fileSizeLabel(a.size)}
              </Text>
            </View>
          </Pressable>
        ),
      )}
      <Modal visible={viewing !== null} animationType="fade" onRequestClose={() => setViewing(null)}>
        <SafeAreaView style={{ flex: 1, backgroundColor: '#000' }}>
          <View style={s.viewerBar}>
            <Text style={s.viewerTitle} numberOfLines={1}>
              {viewing?.fileName}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close photo"
              onPress={() => setViewing(null)}
              style={s.viewerClose}
            >
              <Text style={{ color: '#fff', fontSize: 17, fontWeight: '600' }}>Done</Text>
            </Pressable>
          </View>
          {viewing ? (
            <Image
              accessibilityLabel={`Photo ${viewing.fileName}`}
              source={{ uri: api.files.url(viewing.url) }}
              style={{ flex: 1 }}
              resizeMode="contain"
            />
          ) : null}
        </SafeAreaView>
      </Modal>
    </View>
  );
}

/** A file picked on the phone, ready to upload. */
interface Picked {
  uri: string;
  name: string;
  type: string;
  width?: number;
  height?: number;
  /** In the browser build the pickers hand back a File. */
  file?: File;
}

export interface PendingFile {
  key: string;
  name: string;
  preview: string | null;
  status: 'uploading' | 'ready' | 'failed';
  attachment?: AttachmentDto;
  error?: string;
}

/** Files added to the message being written; each uploads as soon as it's picked. */
export function usePendingFiles() {
  const [files, setFiles] = useState<PendingFile[]>([]);
  const filesRef = useRef(files);
  filesRef.current = files;

  const add = useCallback((picked: Picked[]) => {
    const update = (key: string, patch: Partial<PendingFile>) =>
      setFiles((list) => list.map((f) => (f.key === key ? { ...f, ...patch } : f)));
    const room = MAX_ATTACHMENTS_PER_MESSAGE - filesRef.current.length;
    const chosen = picked.slice(0, Math.max(0, room));
    const added = chosen.map((p) => ({
      p,
      pending: {
        key: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        name: p.name,
        preview: p.type.startsWith('image/') ? p.uri : null,
        status: 'uploading' as const,
      },
    }));
    setFiles((list) => [...list, ...added.map((a) => a.pending)]);
    for (const { p, pending } of added) {
      void (async () => {
        try {
          const form = new FormData();
          if (p.width && p.height) {
            form.append('width', String(Math.round(p.width)));
            form.append('height', String(Math.round(p.height)));
          }
          if (p.file) form.append('file', p.file, p.name);
          // React Native's FormData sends a file from its uri.
          else form.append('file', { uri: p.uri, name: p.name, type: p.type } as unknown as Blob);
          const attachment = await api.files.upload(form);
          update(pending.key, { status: 'ready', attachment });
        } catch (err) {
          update(pending.key, {
            status: 'failed',
            error: err instanceof ApiError ? err.message : "Couldn't upload. Check your connection.",
          });
        }
      })();
    }
    return picked.length - chosen.length;
  }, []);

  const remove = useCallback((key: string) => {
    const f = filesRef.current.find((x) => x.key === key);
    if (f?.attachment) void api.files.remove(f.attachment.id).catch(() => undefined);
    setFiles((list) => list.filter((x) => x.key !== key));
  }, []);

  const take = useCallback((): AttachmentDto[] => {
    const ready = filesRef.current.flatMap((f) => (f.attachment ? [f.attachment] : []));
    setFiles([]);
    return ready;
  }, []);

  const restore = useCallback((attachments: AttachmentDto[]) => {
    setFiles((list) => [
      ...attachments.map((a) => ({
        key: a.id,
        name: a.fileName,
        preview: null,
        status: 'ready' as const,
        attachment: a,
      })),
      ...list,
    ]);
  }, []);

  return {
    files,
    add,
    remove,
    take,
    restore,
    uploading: files.some((f) => f.status === 'uploading'),
    failed: files.some((f) => f.status === 'failed'),
    ready: files.filter((f) => f.status === 'ready').length,
    room: MAX_ATTACHMENTS_PER_MESSAGE - files.length,
  };
}

const extension = (type: string) =>
  ({ 'image/png': 'png', 'image/heic': 'heic', 'video/quicktime': 'mov', 'video/mp4': 'mp4' })[type] ?? 'jpg';

function fromImagePicker(assets: ImagePicker.ImagePickerAsset[]): Picked[] {
  return assets.map((a, i) => {
    const type = a.mimeType ?? (a.type === 'video' ? 'video/mp4' : 'image/jpeg');
    return {
      uri: a.uri,
      name: a.fileName ?? `${a.type === 'video' ? 'Video' : 'Photo'} ${i + 1}.${extension(type)}`,
      type,
      width: a.type === 'video' ? undefined : a.width,
      height: a.type === 'video' ? undefined : a.height,
      file: a.file,
    };
  });
}

/** The sheet of ways to add a file: photo library, camera, or any document. */
export function AttachSheet({
  visible,
  room,
  onClose,
  onPicked,
}: {
  visible: boolean;
  room: number;
  onClose: () => void;
  onPicked: (files: Picked[]) => void;
}) {
  async function library() {
    onClose();
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images', 'videos'],
      allowsMultipleSelection: true,
      selectionLimit: room,
      quality: 0.8,
    });
    if (!result.canceled) onPicked(fromImagePicker(result.assets));
  }

  async function camera() {
    onClose();
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) {
      Alert.alert('Camera is off', 'Allow Lemon Fizz Hub to use the camera in Settings to take a photo.', [
        { text: 'Not now', style: 'cancel' },
        { text: 'Open Settings', onPress: () => void Linking.openSettings() },
      ]);
      return;
    }
    const result = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.8 });
    if (!result.canceled) onPicked(fromImagePicker(result.assets));
  }

  async function document() {
    onClose();
    const result = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
    if (result.canceled) return;
    onPicked(
      result.assets.map((a) => ({
        uri: a.uri,
        name: a.name,
        type: a.mimeType ?? 'application/octet-stream',
        file: a.file,
      })),
    );
  }

  const options = [
    { label: 'Photo or video', onPress: library },
    ...(Platform.OS === 'web' ? [] : [{ label: 'Take a photo', onPress: camera }]),
    { label: 'Document', onPress: document },
  ];

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable accessibilityLabel="Close" style={s.backdrop} onPress={onClose} />
      <SafeAreaView edges={['bottom']} style={s.sheet}>
        <Text accessibilityRole="header" style={s.sheetTitle}>
          Add to message
        </Text>
        {options.map((o) => (
          <Pressable
            key={o.label}
            accessibilityRole="button"
            onPress={() => void o.onPress()}
            style={({ pressed }) => [s.sheetRow, pressed && { backgroundColor: colors.cream }]}
          >
            <Text style={s.sheetLabel}>{o.label}</Text>
          </Pressable>
        ))}
        <Pressable accessibilityRole="button" onPress={onClose} style={s.sheetRow}>
          <Text style={[s.sheetLabel, { color: colors.muted }]}>Cancel</Text>
        </Pressable>
      </SafeAreaView>
    </Modal>
  );
}

/** The row of files above the message box. */
export function PendingTray({ files, onRemove }: { files: PendingFile[]; onRemove: (key: string) => void }) {
  if (files.length === 0) return null;
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      // Keep its own height: in the chat's column it would otherwise be squeezed to nothing.
      style={{ flexGrow: 0, flexShrink: 0 }}
      contentContainerStyle={{ gap: 8, paddingHorizontal: 8, paddingTop: 8 }}
      accessibilityLabel="Files to send"
    >
      {files.map((f) => (
        <View key={f.key} style={[s.chip, f.status === 'failed' && { borderColor: colors.alert }]}>
          {f.preview && f.status !== 'failed' ? (
            <Image source={{ uri: f.preview }} style={s.chipThumb} />
          ) : (
            <View style={[s.chipThumb, { alignItems: 'center', justifyContent: 'center' }]}>
              <Text style={{ fontSize: 18 }}>📄</Text>
            </View>
          )}
          <View style={{ width: 120 }}>
            <Text numberOfLines={1} style={s.chipName}>
              {f.name}
            </Text>
            {f.status === 'uploading' ? (
              <View style={{ flexDirection: 'row', gap: 4, alignItems: 'center' }}>
                <ActivityIndicator size="small" color={colors.muted} />
                <Text style={s.fileMeta}>Uploading…</Text>
              </View>
            ) : f.status === 'failed' ? (
              <Text accessibilityRole="alert" numberOfLines={3} style={[s.fileMeta, { color: colors.alert }]}>
                {f.error}
              </Text>
            ) : (
              <Text style={s.fileMeta}>{f.attachment ? fileSizeLabel(f.attachment.size) : ''}</Text>
            )}
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Remove ${f.name}`}
            hitSlop={8}
            onPress={() => onRemove(f.key)}
            style={s.chipRemove}
          >
            <Text style={{ fontSize: 16, color: colors.muted }}>✕</Text>
          </Pressable>
        </View>
      ))}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  fileCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minWidth: 200,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 12,
    backgroundColor: 'rgba(255,255,255,0.6)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: '#E4DCC2',
  },
  fileIcon: { fontSize: 13, fontWeight: '800', color: colors.leaf, minWidth: 28, textAlign: 'center' },
  fileName: { fontSize: 15, fontWeight: '600', color: colors.ink },
  fileMeta: { fontSize: 12, color: colors.muted },
  viewerBar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, gap: 12 },
  viewerTitle: { flex: 1, color: '#fff', fontSize: 15 },
  viewerClose: { minHeight: TOUCH, justifyContent: 'center', paddingHorizontal: 8 },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)' },
  sheet: {
    backgroundColor: colors.white,
    borderTopLeftRadius: radii.card,
    borderTopRightRadius: radii.card,
    paddingTop: 8,
    paddingBottom: 8,
  },
  sheetTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: colors.muted,
    paddingHorizontal: 20,
    paddingVertical: 10,
  },
  sheetRow: { minHeight: 56, justifyContent: 'center', paddingHorizontal: 20 },
  sheetLabel: { fontSize: 18, color: colors.ink },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 6,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#E4DCC2',
    backgroundColor: colors.white,
  },
  chipThumb: { width: 44, height: 44, borderRadius: 10, backgroundColor: colors.cream },
  chipName: { fontSize: 14, fontWeight: '600', color: colors.ink },
  chipRemove: { minWidth: 32, minHeight: 32, alignItems: 'center', justifyContent: 'center' },
});
