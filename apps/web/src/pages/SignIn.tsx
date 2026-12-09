import { ApiError } from '@lemonfizz/client';
import { LOGIN_CODE_LENGTH } from '@lemonfizz/shared';
import { BellRing, CalendarCheck, Citrus, Mail, MessagesSquare, Users } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Navigate, useNavigate } from 'react-router';
import { Button } from '../components/ui';
import { api } from '../lib/api';
import { useSession } from '../lib/session';

export function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="auth">
      <section className="auth-hero" aria-label="About Lemon Fizz Hub">
        <div className="brand">
          <span className="brand-mark">
            <Citrus aria-hidden />
          </span>
          Lemon Fizz Hub
        </div>
        <h1>Everything for the shops, in one place.</h1>
        <ul>
          <li>
            <CalendarCheck aria-hidden /> Rosters, shifts and cover across every shop
          </li>
          <li>
            <MessagesSquare aria-hidden /> Shop, business and private chats
          </li>
          <li>
            <BellRing aria-hidden /> Notifications on your phone and computer
          </li>
          <li>
            <Users aria-hidden /> Vendor directory and Knowledge Hub
          </li>
        </ul>
      </section>
      <main className="auth-panel">
        <div className="auth-card">{children}</div>
      </main>
    </div>
  );
}

export function SignInPage() {
  const { state, setUser } = useSession();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (state.status === 'signed-in') return <Navigate to="/" replace />;

  async function requestLink(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.auth.requestMagicLink(email.trim());
      setStep('code');
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 429
          ? 'Too many attempts. Please wait a few minutes and try again.'
          : 'We could not send the email. Please try again.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function verifyCode(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await api.auth.verifyCode(email.trim(), code);
      setUser(result.user);
      navigate('/', { replace: true });
    } catch {
      setError('That code did not work. Check the latest email, or send a new one.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthLayout>
      {step === 'email' ? (
        <form className="stack" onSubmit={requestLink}>
          <div className="stack" style={{ '--gap': '0.4rem' } as React.CSSProperties}>
            <h2 style={{ fontSize: '1.6rem' }}>Sign in</h2>
            <p className="muted">Use the email on your Lemon Fizz account. No password needed.</p>
          </div>
          <div className="field">
            <label htmlFor="email">Email</label>
            <input
              id="email"
              className="input"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <Button type="submit" variant="primary" icon={<Mail />} busy={busy} disabled={!email}>
            Email me a sign-in link
          </Button>
        </form>
      ) : (
        <form className="stack" onSubmit={verifyCode}>
          <div className="stack" style={{ '--gap': '0.4rem' } as React.CSSProperties}>
            <h2 style={{ fontSize: '1.6rem' }}>Check your email</h2>
            <p role="status" className="muted">
              If <strong>{email}</strong> has an account, we've sent a sign-in link and a {LOGIN_CODE_LENGTH}
              -digit code. Open the link, or enter the code here.
            </p>
          </div>
          <div className="field">
            <label htmlFor="code">{LOGIN_CODE_LENGTH}-digit code</label>
            <input
              id="code"
              className="input code-input"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="\d*"
              maxLength={LOGIN_CODE_LENGTH}
              required
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
            />
          </div>
          <Button type="submit" variant="primary" busy={busy} disabled={code.length !== LOGIN_CODE_LENGTH}>
            Sign in
          </Button>
          <button type="button" className="link-button" onClick={() => setStep('email')}>
            Use a different email
          </button>
        </form>
      )}
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
    </AuthLayout>
  );
}
