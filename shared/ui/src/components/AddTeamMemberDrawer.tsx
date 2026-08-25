import { useEffect, useState, type FormEvent } from 'react';
import { ApiError, api } from '../api';
import { useAuth } from '../auth';
import { Icon } from '../icons';
import { Drawer } from './Drawer';
import { useToast } from './Toast';

const BLANK = {
  name: '',
  email: '',
  password: '',
  title: '',
  phone: '',
  joiningDate: '',
  skills: '',
  notes: '',
};

/**
 * A team lead adding somebody to their own team.
 *
 * The same route the CEO and managers use — `POST /employees` — so a person
 * added here is a person like any other, not a second kind of record. What a
 * lead does not get to decide is simply not asked for: role, department and
 * whose team they join are settled by the server, and pay is not theirs to
 * set at all.
 */
export function AddTeamMemberDrawer({
  open,
  onClose,
  onAdded,
}: {
  open: boolean;
  onClose: () => void;
  onAdded: () => void;
}) {
  const { user } = useAuth();
  const { toast } = useToast();
  const [form, setForm] = useState(BLANK);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setForm(BLANK);
    setError(null);
  }, [open]);

  const set = (patch: Partial<typeof BLANK>) => setForm((f) => ({ ...f, ...patch }));

  const canSubmit =
    !saving && form.name.trim().length >= 2 && /\S+@\S+\.\S+/.test(form.email.trim());

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setError(null);
    setSaving(true);
    try {
      await api.post('/employees', {
        name: form.name.trim(),
        email: form.email.trim().toLowerCase(),
        password: form.password || undefined,
        title: form.title.trim() || undefined,
        phone: form.phone.trim() || undefined,
        joiningDate: form.joiningDate
          ? new Date(form.joiningDate).toISOString()
          : undefined,
        skills: form.skills.trim() || undefined,
        notes: form.notes.trim() || undefined,
      });
      toast('success', `${form.name.trim()} added to your team.`);
      onAdded();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not add them. Try again.');
    } finally {
      setSaving(false);
    }
  };

  if (!open) return null;

  return (
    <Drawer
      open
      title="Add team member"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button
            type="submit"
            form="add-team-member"
            className="btn btn-primary"
            disabled={!canSubmit}
          >
            {saving ? 'Adding…' : 'Add member'}
          </button>
        </>
      }
    >
      <form id="add-team-member" onSubmit={submit}>
        <div className="form-note" role="note">
          <Icon name="users" size={16} />
          <span>
            They join {user?.department?.name ?? 'your department'} as an employee and
            report to you. Your manager can move them later.
          </span>
        </div>

        {error && (
          <div className="form-error" role="alert">
            {error}
          </div>
        )}

        <div className="form-grid-2">
          <div className="field">
            <label htmlFor="atm-name">Full name</label>
            <input
              id="atm-name"
              className="input"
              required
              value={form.name}
              onChange={(e) => set({ name: e.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor="atm-title">Designation</label>
            <input
              id="atm-title"
              className="input"
              placeholder="e.g. Developer"
              value={form.title}
              onChange={(e) => set({ title: e.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor="atm-email">Work email</label>
            <input
              id="atm-email"
              className="input"
              type="email"
              required
              value={form.email}
              onChange={(e) => set({ email: e.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor="atm-phone">Phone</label>
            <input
              id="atm-phone"
              className="input"
              value={form.phone}
              onChange={(e) => set({ phone: e.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor="atm-pass">Temporary password</label>
            <input
              id="atm-pass"
              className="input"
              type="text"
              placeholder="Leave blank for the default"
              value={form.password}
              onChange={(e) => set({ password: e.target.value })}
            />
            <span className="hint">
              They can change it from their profile. Blank means the standard
              welcome password.
            </span>
          </div>
          <div className="field">
            <label htmlFor="atm-joined">Joining date</label>
            <input
              id="atm-joined"
              className="input"
              type="date"
              value={form.joiningDate}
              onChange={(e) => set({ joiningDate: e.target.value })}
            />
          </div>
        </div>

        <div className="field">
          <label htmlFor="atm-skills">Skills (comma separated)</label>
          <input
            id="atm-skills"
            className="input"
            value={form.skills}
            onChange={(e) => set({ skills: e.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor="atm-notes">Notes</label>
          <textarea
            id="atm-notes"
            className="input"
            rows={3}
            value={form.notes}
            onChange={(e) => set({ notes: e.target.value })}
          />
        </div>
      </form>
    </Drawer>
  );
}
