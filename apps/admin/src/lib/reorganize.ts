import type { components } from '@/lib/api-schema';

/*
 * «تصدير وإعادة تنظيم البطاقات»: turning the API's dry-run result into Arabic lines for the diff.
 */

export type ReorganizeResult = components['schemas']['ReorganizeResult'];
export type StructureChange = components['schemas']['ReorganizeStructureChange'];
export type DeckChange = components['schemas']['ReorganizeDeckChange'];
export type Move = components['schemas']['ReorganizeMove'];
export type Place = components['schemas']['ReorganizePlace'];
export type ReorganizeError = components['schemas']['ReorganizeError'];
export type EmptyDecks = components['schemas']['ReorganizeEmptyDecks'];

export const REORGANIZE_MAX_ROWS = 5000;

export const EMPTY_DECK_OPTIONS: Record<EmptyDecks, string> = {
  keep: 'إبقاؤها فارغة',
  hide: 'إخفاؤها (أرشفة)',
  delete: 'حذفها',
};

export const SHEET_LABELS: Record<ReorganizeError['sheet'], string> = {
  cards: '«البطاقات»',
  structure: '«الهيكل»',
};

const STATUS: Record<DeckChange['status'], string> = {
  draft: 'مسودة',
  published: 'منشورة',
  archived: 'مؤرشفة',
};

const KIND = { unit: 'الوحدة', lesson: 'الدرس' } as const;

/** «الوحدة 1 › Vocabulary», or «على مستوى المادة». */
export function placeText(p: Place) {
  const parts = [p.unitTitleAr ?? p.unitCode, p.lessonTitleAr ?? p.lessonCode].filter(Boolean);
  return parts.length ? parts.join(' › ') : 'على مستوى المادة';
}

/** One line per change of a unit or lesson. */
export function structureLines(c: StructureChange): string[] {
  const kind = KIND[c.type];
  return c.changes.map((change) => {
    switch (change) {
      case 'create':
        return `${c.type === 'unit' ? 'وحدة جديدة' : 'درس جديد'}: «${c.titleAr}» (${c.code})${
          c.type === 'lesson' ? ` في ${c.parentCode ? `الوحدة ${c.parentCode}` : 'المادة مباشرة'}` : ''
        }`;
      case 'rename':
        return `إعادة تسمية ${kind} ${c.code}: «${c.previousTitleAr}» ← «${c.titleAr}»`;
      case 'move':
        return `نقل الدرس «${c.titleAr}» من ${c.previousParentCode ? `الوحدة ${c.previousParentCode}` : 'المادة مباشرة'} إلى ${
          c.parentCode ? `الوحدة ${c.parentCode}` : 'المادة مباشرة'
        }`;
      case 'reorder':
        return `تغيير ترتيب ${kind} «${c.titleAr}»`;
      case 'hide':
        return `إخفاء ${kind} «${c.titleAr}» عن الطلاب`;
      case 'show':
        return `إظهار ${kind} «${c.titleAr}» للطلاب`;
    }
  });
}

/** One line per change of a deck. */
export function deckLines(d: DeckChange): string[] {
  const lines: string[] = [];
  for (const change of d.changes) {
    if (change === 'create')
      lines.push(
        `مجموعة جديدة «${d.titleAr}» في ${placeText(d.place)} · ${d.cardCount} بطاقة · ${STATUS[d.status]}`,
      );
    else if (change === 'rename') lines.push(`إعادة تسمية المجموعة «${d.previousTitleAr}» ← «${d.titleAr}»`);
    else if (change === 'move' && d.previousPlace)
      lines.push(`نقل المجموعة «${d.titleAr}» من ${placeText(d.previousPlace)} إلى ${placeText(d.place)}`);
    else if (change === 'reorder') lines.push(`إعادة ترتيب بطاقات «${d.titleAr}»`);
  }
  if (d.deckId && d.cardCount !== d.previousCardCount)
    lines.push(`«${d.titleAr}»: ${d.previousCardCount} ← ${d.cardCount} بطاقة`);
  return lines;
}

export const moveLine = (m: Move) => `${m.count} بطاقة من «${m.fromTitleAr}» إلى «${m.toTitleAr}»`;

export function errorLine(e: ReorganizeError) {
  return `${SHEET_LABELS[e.sheet]} · الصف ${e.rowNumber}${e.field ? ` · ${e.field}` : ''}: ${e.message}`;
}

/** Counts for the summary line. */
export function summarize(r: ReorganizeResult) {
  const has = (c: string) => r.structure.filter((s) => s.changes.includes(c as never)).length;
  return {
    created: has('create'),
    renamed: has('rename') + r.decks.filter((d) => d.changes.includes('rename')).length,
    decksCreated: r.decks.filter((d) => d.changes.includes('create')).length,
    decksMoved: r.decks.filter((d) => d.changes.includes('move')).length,
    cardsMoved: r.moves.reduce((n, m) => n + m.count, 0),
    reordered:
      r.decks.filter((d) => d.changes.includes('reorder')).length +
      r.structure.filter((s) => s.changes.includes('reorder')).length,
    deleted: r.deletedCards.length,
    empty: r.emptyDecks.length,
  };
}

export function hasChanges(r: ReorganizeResult) {
  return !!(r.structure.length || r.decks.length || r.moves.length || r.deletedCards.length);
}

export function summaryLine(r: ReorganizeResult) {
  const s = summarize(r);
  const parts = [
    s.created && `${s.created} وحدة/درس جديد`,
    s.renamed && `${s.renamed} إعادة تسمية`,
    s.decksCreated && `${s.decksCreated} مجموعة جديدة`,
    s.decksMoved && `${s.decksMoved} مجموعة منقولة`,
    s.cardsMoved && `${s.cardsMoved} بطاقة منقولة`,
    s.reordered && `${s.reordered} إعادة ترتيب`,
    s.deleted && `${s.deleted} بطاقة للحذف`,
    s.empty && `${s.empty} مجموعة ستصبح فارغة`,
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'لا تغييرات';
}
