/**
 * Keeps names out of what the AI assistant sees. People and businesses mentioned in an admin's
 * text become references (P1, B1) before it's sent, and the references in the reply are turned
 * back into names here.
 */

export interface Named {
  id: string;
  name: string;
}

export interface Reference {
  kind: 'person' | 'business';
  id: string;
  name: string;
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export class Pseudonyms {
  private readonly byRef = new Map<string, Reference>();
  private readonly refOf = new Map<string, string>();
  private people = 0;
  private businesses = 0;

  /** The reference for a person or business, made on first use. */
  ref(kind: Reference['kind'], item: Named): string {
    const key = `${kind}:${item.id}`;
    const existing = this.refOf.get(key);
    if (existing) return existing;
    const ref = kind === 'person' ? `P${++this.people}` : `B${++this.businesses}`;
    this.refOf.set(key, ref);
    this.byRef.set(ref, { kind, ...item });
    return ref;
  }

  lookup(ref: string): Reference | undefined {
    return this.byRef.get(ref.trim().toUpperCase());
  }

  /**
   * Replaces names in free text with references: full names, and first names that belong to
   * only one person. Longer names first, so "Hills Honey Co" wins over "Hills".
   */
  hide(text: string, people: Named[], businesses: Named[]): string {
    const firstNames = new Map<string, number>();
    for (const p of people) {
      const first = p.name.split(/\s+/)[0]?.toLowerCase() ?? '';
      firstNames.set(first, (firstNames.get(first) ?? 0) + 1);
    }
    const aliases: { alias: string; kind: Reference['kind']; item: Named }[] = [];
    for (const b of businesses) aliases.push({ alias: b.name, kind: 'business', item: b });
    for (const p of people) {
      aliases.push({ alias: p.name, kind: 'person', item: p });
      const first = p.name.split(/\s+/)[0] ?? '';
      if (first.length > 2 && firstNames.get(first.toLowerCase()) === 1 && first !== p.name) {
        aliases.push({ alias: first, kind: 'person', item: p });
      }
    }
    aliases.sort((a, b) => b.alias.length - a.alias.length);
    // Mark each match first (with a private-use character), then number them in reading order.
    const found: { kind: Reference['kind']; item: Named }[] = [];
    let marked = text;
    for (const a of aliases) {
      const pattern = new RegExp(
        `(?<![\\p{L}\\p{N}\\uE000])${escapeRegExp(a.alias)}(?![\\p{L}\\p{N}\\uE000])`,
        'giu',
      );
      marked = marked.replace(pattern, () => {
        found.push(a);
        return `\uE000${found.length - 1}\uE000`;
      });
    }
    return marked.replace(/\uE000(\d+)\uE000/g, (_, i: string) => {
      const hit = found[Number(i)];
      return hit ? this.ref(hit.kind, hit.item) : '';
    });
  }

  /** Puts names back into the assistant's words. */
  reveal(text: string): string {
    return text.replace(/\b([PB]\d+)\b/g, (match) => this.byRef.get(match)?.name ?? match);
  }
}
