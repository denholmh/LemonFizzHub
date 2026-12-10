import {
  type AnnouncementDto,
  buildTodo,
  type CoverListDto,
  type MyFormDto,
  type MyTaskDto,
  type ShiftDto,
} from '@lemonfizz/shared';
import { describe, expect, it } from 'vitest';

const NOW = Date.parse('2026-12-10T00:00:00Z');
const inHours = (h: number) => new Date(NOW + h * 3_600_000).toISOString();

const shift = (id: string, startsInHours: number, acknowledged: boolean) =>
  ({
    id,
    date: '2026-12-12',
    start: '10:00',
    end: '14:00',
    startsAt: inHours(startsInHours),
    endsAt: inHours(startsInHours + 4),
    shop: { id: 's1', name: 'Blackwood' },
    assignee: { acknowledgedAt: acknowledged ? inHours(-1) : null },
  }) as unknown as ShiftDto;

const form = (id: string, closesInHours: number | null, answered = false) =>
  ({
    id,
    title: `Form ${id}`,
    business: null,
    open: true,
    closesAt: closesInHours === null ? null : inHours(closesInHours),
    submittedAt: answered ? inHours(-1) : null,
  }) as unknown as MyFormDto;

const task = (id: string, dueInHours: number | null, done = false) =>
  ({
    id,
    title: `Task ${id}`,
    business: null,
    items: [],
    done: [],
    dueAt: dueInHours === null ? null : inHours(dueInHours),
    completedAt: done ? inHours(-1) : null,
  }) as unknown as MyTaskDto;

describe('things to do', () => {
  it('gathers what is waiting, most pressing first, and leaves out what is done', () => {
    const items = buildTodo(
      {
        shifts: [
          shift('a', 30, false),
          shift('b', 100, false),
          shift('c', 10, true),
          shift('old', -10, false),
        ],
        cover: { mine: [], forMe: [], toManage: [], advertised: [] } as CoverListDto,
        forms: [form('f1', 200), form('f2', 20), form('f3', 5, true)],
        tasks: [task('t1', null), task('t2', 300, true)],
        announcements: [
          { id: 'n1', title: 'Read me', requiresAck: true, acknowledgedAt: null } as AnnouncementDto,
          { id: 'n2', title: 'Done', requiresAck: true, acknowledgedAt: inHours(-2) } as AnnouncementDto,
        ],
      },
      NOW,
    );
    expect(items.map((i) => i.key)).toEqual(['form:f2', 'shifts', 'form:f1', 'task:t1', 'announcement:n1']);
    expect(items[1]).toMatchObject({ title: 'Confirm 2 new shifts', urgent: true });
    expect(items[1]?.detail).toContain('at Blackwood');
    expect(items[0]?.urgent).toBe(true);
    expect(items[2]?.urgent).toBe(false);
  });

  it('is empty when there is nothing to do', () => {
    expect(buildTodo({}, NOW)).toEqual([]);
  });
});
