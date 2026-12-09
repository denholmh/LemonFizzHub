const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

/** "9:41 am" today, "Mon" this week, otherwise "3 Dec". */
export function shortTime(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (sameDay(d, now)) return d.toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' });
  if ((now.getTime() - d.getTime()) / 86_400_000 < 6)
    return d.toLocaleDateString('en-AU', { weekday: 'short' });
  return d.toLocaleDateString('en-AU', { day: 'numeric', month: 'short' });
}

export const timeOfDay = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' });

/** "Today", "Yesterday", "Monday 8 December". */
export function dayLabel(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (sameDay(d, now)) return 'Today';
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (sameDay(d, y)) return 'Yesterday';
  return d.toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long' });
}

export function relative(iso: string, now = new Date()): string {
  const mins = Math.round((now.getTime() - new Date(iso).getTime()) / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  return shortTime(iso, now);
}

export function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter((p) => /[\p{L}\p{N}]/u.test(p))
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? '')
    .join('');
}

export function greeting(now = new Date()): string {
  const h = now.getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

/** Stable pastel per name so avatars are easy to tell apart. */
const AVATAR_COLOURS = ['#FFD84D', '#FFB4C8', '#A8E0C2', '#B9D4FF', '#FFD0A1', '#D9C8FF', '#C7EBA0'];
export function avatarColour(seed: string): string {
  let h = 0;
  for (const ch of seed) h = (h * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  return AVATAR_COLOURS[h % AVATAR_COLOURS.length] ?? '#FFD84D';
}

const IRREGULAR: Record<string, string> = { person: 'people', business: 'businesses' };
export const plural = (n: number, word: string) => `${n} ${n === 1 ? word : (IRREGULAR[word] ?? `${word}s`)}`;
