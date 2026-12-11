import type { AuthResponse, MeDto, NotificationType } from '@lemonfizz/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { webPathFor } from '../src/notifications/processor';
import { notifyUsers } from '../src/rostering/common';
import { api, signIn, startTestEnv, type TestEnv, waitFor } from './helpers';

let env: TestEnv;
let maya: AuthResponse;
let lucy: AuthResponse;
let claire: AuthResponse;
const as = (who: AuthResponse) => ({ token: who.accessToken });

beforeAll(async () => {
  env = await startTestEnv();
  [maya, lucy, claire] = await Promise.all([
    signIn(env, 'maya@example.com'),
    signIn(env, 'lucy@example.com'),
    signIn(env, 'claire@example.com'),
  ]);
});
afterAll(async () => {
  await env.close();
});

const emailed = (who: AuthResponse, title: string) =>
  env.notifyMailer.sent.some((m) => m.to === who.user.email && m.subject === title);
let probes = 0;

/**
 * Sends a notification and waits until it has been dealt with. Jobs run one at a time in tests,
 * so once a later notification to Claire (no app, so emailed) has gone, this one has too.
 */
async function notify(who: AuthResponse, type: NotificationType, title: string) {
  await notifyUsers(env.ctx, [who.user.id], { type, title, body: 'Sat 19 Dec, 10am–2pm at Blackwood.' });
  const probe = `Probe ${++probes}`;
  await notifyUsers(env.ctx, [claire.user.id], { type: 'task.reminder', title: probe, body: 'Probe' });
  await waitFor(() => emailed(claire, probe));
}

describe('notification emails', () => {
  it("emails people who don't have the phone app, with a link to the right page", async () => {
    await notify(lucy, 'shift.published', '2 new shifts published');
    const mail = env.notifyMailer.lastTo('lucy@example.com');
    expect(mail?.subject).toBe('2 new shifts published');
    expect(mail?.text).toContain('Sat 19 Dec, 10am–2pm at Blackwood.');
    expect(mail?.text).toContain('Open Lemon Fizz Hub: http://localhost:5173/shifts');
    expect(mail?.text).toContain("don't have the Lemon Fizz Hub app on a phone");
    expect(mail?.html).toContain('href="http://localhost:5173/profile"');
  });

  it('leaves out people with the app, unless they asked for emails too', async () => {
    const device = await api(env, 'POST', '/devices', {
      ...as(maya),
      body: { platform: 'ios', pushToken: 'ExponentPushToken[email-maya]', appVersion: '1.0.0' },
    });
    expect(device.status).toBeLessThan(300);
    await notify(maya, 'shift.reminder', 'Shift tomorrow');
    expect(emailed(maya, 'Shift tomorrow')).toBe(false);

    const always = await api<MeDto>(env, 'PATCH', '/me', {
      ...as(maya),
      body: { emailNotifications: 'always' },
    });
    expect(always.body.emailNotifications).toBe('always');
    await notify(maya, 'shift.reminder', 'Shift today');
    expect(emailed(maya, 'Shift today')).toBe(true);
    expect(env.notifyMailer.lastTo('maya@example.com')?.text).toContain(
      'You asked for notifications by email',
    );
  });

  it('never emails people who said no, or offers others may take first', async () => {
    await api(env, 'PATCH', '/me', { ...as(lucy), body: { emailNotifications: 'off' } });
    await notify(lucy, 'task.assigned', 'New task: stocktake');
    expect(emailed(lucy, 'New task: stocktake')).toBe(false);
    await api(env, 'PATCH', '/me', { ...as(lucy), body: { emailNotifications: 'auto' } });
    await notify(lucy, 'cover.advertised', 'Paid cover: Sat 19 Dec');
    expect(emailed(lucy, 'Paid cover: Sat 19 Dec')).toBe(false);
    await notify(lucy, 'availability.requested', 'Check your availability for Blackwood');
    expect(emailed(lucy, 'Check your availability for Blackwood')).toBe(true);
  });

  it('links each kind of notification to its page', () => {
    expect(webPathFor('availability.requested', {})).toBe('/shifts?tab=availability');
    expect(webPathFor('cover.requested', {})).toBe('/shifts?tab=cover');
    expect(webPathFor('announcement.published', { announcementId: 'a' })).toBe('/announcements');
    expect(webPathFor('form.assigned', { formAssignmentId: 'f' })).toBe('/forms');
    expect(webPathFor('task.assigned', { taskId: 't' })).toBe('/tasks');
    expect(webPathFor('system', {})).toBe('/notifications');
  });
});
