import type { MailMessage } from './mailer';

const escapeHtml = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c,
  );

export function magicLinkEmail(params: {
  to: string;
  name: string;
  link: string;
  code: string;
  ttlMinutes: number;
}): MailMessage {
  const { to, name, link, code, ttlMinutes } = params;
  const first = name.split(' ')[0] ?? name;
  const text = [
    `Hi ${first},`,
    '',
    'Tap the link below to sign in to Lemon Fizz Hub:',
    link,
    '',
    `Or enter this code in the app: ${code}`,
    '',
    `The link and code expire in ${ttlMinutes} minutes and can be used once.`,
    "If you didn't ask to sign in, you can ignore this email.",
  ].join('\n');

  const html = `<!doctype html>
<html lang="en"><body style="margin:0;background:#FFF9E6;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#23262B">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
    <table role="presentation" width="100%" style="max-width:480px;background:#fff;border-radius:18px;padding:28px">
      <tr><td>
        <h1 style="margin:0 0 8px;font-size:24px">Sign in to Lemon Fizz Hub</h1>
        <p style="font-size:16px;line-height:1.5">Hi ${escapeHtml(first)}, tap the button to sign in.</p>
        <p style="margin:24px 0"><a href="${escapeHtml(link)}" style="display:inline-block;background:#FFD84D;color:#23262B;font-weight:700;font-size:17px;padding:14px 22px;border-radius:14px;text-decoration:none">Sign in</a></p>
        <p style="font-size:16px;line-height:1.5">Or enter this code in the app:</p>
        <p style="font-size:32px;font-weight:700;letter-spacing:6px;margin:8px 0 24px" aria-label="Sign-in code ${code.split('').join(' ')}">${code}</p>
        <p style="font-size:14px;color:#6B6F76;line-height:1.5">The link and code expire in ${ttlMinutes} minutes and can be used once. If you didn't ask to sign in, you can ignore this email.</p>
      </td></tr>
    </table>
  </td></tr></table>
</body></html>`;

  return { to, subject: `Your Lemon Fizz Hub sign-in code: ${code}`, text, html };
}

/**
 * A notification by email, for people without the phone app (or who asked for emails): the
 * notification's own words, a button to open the right page, and how to change it.
 */
export function notificationEmail(params: {
  to: string;
  name: string;
  title: string;
  body: string;
  link: string;
  settingsLink: string;
  reason: 'no_app' | 'asked';
}): MailMessage {
  const { to, name, title, body, link, settingsLink, reason } = params;
  const first = name.split(' ')[0] ?? name;
  const why =
    reason === 'no_app'
      ? "You're getting this by email because you don't have the Lemon Fizz Hub app on a phone yet."
      : 'You asked for notifications by email as well as in the app.';
  const text = [
    `Hi ${first},`,
    '',
    title,
    body,
    '',
    `Open Lemon Fizz Hub: ${link}`,
    '',
    why,
    `Change how you hear from us on your profile: ${settingsLink}`,
  ].join('\n');

  const paragraphs = body
    .split(/\n{2,}/)
    .map(
      (p) =>
        `<p style="font-size:16px;line-height:1.5;margin:0 0 12px">${escapeHtml(p).replace(/\n/g, '<br>')}</p>`,
    )
    .join('');
  const html = `<!doctype html>
<html lang="en"><body style="margin:0;background:#FFF9E6;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#23262B">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
    <table role="presentation" width="100%" style="max-width:480px;background:#fff;border-radius:18px;padding:28px">
      <tr><td>
        <p style="font-size:16px;margin:0 0 12px">Hi ${escapeHtml(first)},</p>
        <h1 style="margin:0 0 12px;font-size:22px">${escapeHtml(title)}</h1>
        ${paragraphs}
        <p style="margin:24px 0"><a href="${escapeHtml(link)}" style="display:inline-block;background:#FFD84D;color:#23262B;font-weight:700;font-size:17px;padding:14px 22px;border-radius:14px;text-decoration:none">Open Lemon Fizz Hub</a></p>
        <p style="font-size:14px;color:#6B6F76;line-height:1.5">${escapeHtml(why)} <a href="${escapeHtml(settingsLink)}" style="color:#1F7A4D">Change how you hear from us</a>.</p>
      </td></tr>
    </table>
  </td></tr></table>
</body></html>`;

  return { to, subject: title, text, html };
}
