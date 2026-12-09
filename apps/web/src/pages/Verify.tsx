import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { api } from '../lib/api';
import { useSession } from '../lib/session';
import { AuthLayout } from './SignIn';

/** Landing page for the emailed magic link (desktop, or a phone without the app). */
export function VerifyPage() {
  const [params] = useSearchParams();
  const { setUser } = useSession();
  const navigate = useNavigate();
  const [failed, setFailed] = useState(false);
  const started = useRef(false);

  useEffect(() => {
    const token = params.get('token');
    if (!token) {
      setFailed(true);
      return;
    }
    if (started.current) return;
    started.current = true;
    api.auth
      .verifyToken(token)
      .then((result) => {
        setUser(result.user);
        navigate('/', { replace: true });
      })
      .catch(() => setFailed(true));
  }, [params, setUser, navigate]);

  return (
    <AuthLayout>
      <div className="stack" aria-live="polite">
        {failed ? (
          <>
            <h2 style={{ fontSize: '1.6rem' }}>That link has expired</h2>
            <p className="muted">Sign-in links work once and expire after 15 minutes.</p>
            <Link className="btn btn-primary" to="/sign-in">
              Get a new link
            </Link>
          </>
        ) : (
          <p role="status" className="row">
            <span className="spinner" /> Signing you in…
          </p>
        )}
      </div>
    </AuthLayout>
  );
}
