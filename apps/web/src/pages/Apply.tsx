import { useQuery } from '@tanstack/react-query';
import { CircleCheck } from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
import { Link } from 'react-router';
import { Button, FormError, Spinner } from '../components/ui';
import { api } from '../lib/api';
import { errorMessage } from '../lib/rostering';
import { AuthLayout } from './SignIn';

/** The public form to apply to join the collective; the website can link here. */
export function ApplyPage() {
  const id = useId();
  const options = useQuery({ queryKey: ['apply-options'], queryFn: api.applications.options });
  const [form, setForm] = useState({
    businessName: '',
    craft: '',
    contactName: '',
    email: '',
    phone: '',
    shopIds: [] as string[],
    agreementTypeId: '',
    startsOn: '',
    links: '',
    message: '',
    website: '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.applications.apply({
        ...form,
        agreementTypeId: form.agreementTypeId || null,
        startsOn: form.startsOn || null,
      });
      setDone(true);
    } catch (err) {
      setError(errorMessage(err, 'Could not send your application. Please try again.'));
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <AuthLayout>
        <div className="stack" role="status">
          <CircleCheck aria-hidden className="apply-done" />
          <h2>Thanks for applying</h2>
          <p>
            We've got your application and sent you an email to say so. Someone from the team will be in
            touch.
          </p>
        </div>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout>
      <form className="stack" onSubmit={submit} aria-labelledby={`${id}-title`}>
        <div>
          <h2 id={`${id}-title`}>Apply to join Lemon Fizz</h2>
          <p className="muted">
            Tell us about your business. Already part of the collective? <Link to="/sign-in">Sign in</Link>.
          </p>
        </div>
        <div className="field">
          <label htmlFor={`${id}-business`}>Business name</label>
          <input
            id={`${id}-business`}
            className="input"
            required
            maxLength={120}
            value={form.businessName}
            onChange={set('businessName')}
          />
        </div>
        <div className="field">
          <label htmlFor={`${id}-craft`}>
            What you make <span className="muted">(optional)</span>
          </label>
          <input
            id={`${id}-craft`}
            className="input"
            maxLength={120}
            value={form.craft}
            onChange={set('craft')}
          />
        </div>
        <div className="field">
          <label htmlFor={`${id}-name`}>Your name</label>
          <input
            id={`${id}-name`}
            className="input"
            required
            autoComplete="name"
            maxLength={120}
            value={form.contactName}
            onChange={set('contactName')}
          />
        </div>
        <div className="field">
          <label htmlFor={`${id}-email`}>Email</label>
          <input
            id={`${id}-email`}
            className="input"
            type="email"
            required
            autoComplete="email"
            maxLength={200}
            value={form.email}
            onChange={set('email')}
          />
        </div>
        <div className="field">
          <label htmlFor={`${id}-phone`}>
            Phone <span className="muted">(optional)</span>
          </label>
          <input
            id={`${id}-phone`}
            className="input"
            type="tel"
            autoComplete="tel"
            maxLength={40}
            value={form.phone}
            onChange={set('phone')}
          />
        </div>
        {options.isPending ? (
          <Spinner />
        ) : options.data ? (
          <>
            <fieldset className="field">
              <legend>Which shops?</legend>
              <div className="row wrap">
                {options.data.shops.map((s) => (
                  <label key={s.id} className="check">
                    <input
                      type="checkbox"
                      checked={form.shopIds.includes(s.id)}
                      onChange={(e) =>
                        setForm((f) => ({
                          ...f,
                          shopIds: e.target.checked
                            ? [...f.shopIds, s.id]
                            : f.shopIds.filter((x) => x !== s.id),
                        }))
                      }
                    />
                    <span>{s.name}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            {options.data.agreementTypes.length ? (
              <div className="field">
                <label htmlFor={`${id}-type`}>What you're after</label>
                <select
                  id={`${id}-type`}
                  className="select"
                  value={form.agreementTypeId}
                  onChange={set('agreementTypeId')}
                >
                  <option value="">Not sure yet</option>
                  {options.data.agreementTypes.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
          </>
        ) : null}
        <div className="field">
          <label htmlFor={`${id}-start`}>
            When you'd like to start <span className="muted">(optional)</span>
          </label>
          <input
            id={`${id}-start`}
            className="input"
            type="date"
            value={form.startsOn}
            onChange={set('startsOn')}
          />
        </div>
        <div className="field">
          <label htmlFor={`${id}-links`}>
            Website or social media <span className="muted">(optional)</span>
          </label>
          <input
            id={`${id}-links`}
            className="input"
            maxLength={500}
            value={form.links}
            onChange={set('links')}
          />
        </div>
        <div className="field">
          <label htmlFor={`${id}-message`}>
            Anything else? <span className="muted">(optional)</span>
          </label>
          <textarea
            id={`${id}-message`}
            className="textarea"
            rows={4}
            maxLength={2000}
            value={form.message}
            onChange={set('message')}
          />
        </div>
        {/* Left empty by people; filled in by bots. */}
        <div className="apply-trap" aria-hidden="true">
          <label htmlFor={`${id}-website`}>Leave this empty</label>
          <input
            id={`${id}-website`}
            tabIndex={-1}
            autoComplete="off"
            value={form.website}
            onChange={set('website')}
          />
        </div>
        <FormError message={error} />
        <Button type="submit" variant="primary" busy={busy}>
          Send application
        </Button>
        <p className="small muted">
          We use these details to consider your application and get in touch about it.
        </p>
      </form>
    </AuthLayout>
  );
}
