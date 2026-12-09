import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { api } from '../lib/api';
import { useSession } from '../lib/session';

/** Landing page for the emailed magic link (when the app isn't installed, or on desktop). */
export function VerifyPage() {
  const [params] = useSearchParams();
  const { setUser } = useSession();
  const navigate = useNavigate();
  const [failed, setFailed] = useState(false);
  const started = useRef(false);

  useEffect(() => {
    const token = params.get('token');
    if (!token || started.current) {
      if (!token) setFailed(true);
      return;
    }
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
    <div className="auth-screen">
      <div className="auth-card" aria-live="polite">
        {failed ? (
          <>
            <h1>That link has expired</h1>
            <p>Sign-in links work once and expire after 15 minutes.</p>
            <Link className="button primary" to="/sign-in">
              Get a new link
            </Link>
          </>
        ) : (
          <p role="status">Signing you in…</p>
        )}
      </div>
    </div>
  );
}
