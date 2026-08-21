import { useRef, useState, type FormEvent } from 'react';
import type { UserDto } from '../../../types/src/index';
import { formatDate, roleLabel } from '../../../utils/src/index';
import { api, ApiError } from '../api';
import { useAuth } from '../auth';
import { Avatar } from '../components/Avatar';
import { Drawer } from '../components/Drawer';
import { PageHeader } from '../components/PageHeader';
import { RoleChip, UserStatusChip } from '../components/chips';
import { useToast } from '../components/Toast';
import { Icon } from '../icons';

/** Downscales a picked photo to a small centre-cropped JPEG data URL. */
function processPhoto(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const SIZE = 128;
      const canvas = document.createElement('canvas');
      canvas.width = SIZE;
      canvas.height = SIZE;
      const ctx = canvas.getContext('2d');
      if (!ctx) return reject(new Error('Canvas unavailable'));
      const side = Math.min(img.width, img.height);
      ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, SIZE, SIZE);
      resolve(canvas.toDataURL('image/jpeg', 0.85));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not read the image'));
    };
    img.src = url;
  });
}

/**
 * The signed-in user's own profile — mounted in all three portals.
 *
 * Editable here: the details a person owns (name, designation, phone, photo).
 * Role, department, status and the reporting line are administrator-managed
 * and shown read-only; the server enforces that regardless of what is sent.
 */
export function ProfilePage() {
  const { user, setUser } = useAuth();
  const { toast } = useToast();
  const photoInput = useRef<HTMLInputElement>(null);

  const [open, setOpen] = useState(false);

  // ---- Change password ----
  const [pwOpen, setPwOpen] = useState(false);
  const [pw, setPw] = useState({ current: '', next: '', confirm: '' });
  const [pwShown, setPwShown] = useState({ current: false, next: false, confirm: false });
  const [pwError, setPwError] = useState<string | null>(null);
  const [pwSaving, setPwSaving] = useState(false);

  const openPassword = () => {
    setPw({ current: '', next: '', confirm: '' });
    setPwShown({ current: false, next: false, confirm: false });
    setPwError(null);
    setPwOpen(true);
  };

  const submitPassword = async (e: FormEvent) => {
    e.preventDefault();
    // Confirmation is a client-side check — the server only needs the two.
    if (pw.next !== pw.confirm) {
      setPwError('The new password and its confirmation do not match.');
      return;
    }
    if (pw.next.length < 8) {
      setPwError('The new password must be at least 8 characters.');
      return;
    }
    setPwError(null);
    setPwSaving(true);
    try {
      await api.post('/my/password', {
        currentPassword: pw.current,
        newPassword: pw.next,
      });
      toast('success', 'Password changed.');
      setPwOpen(false);
    } catch (err) {
      setPwError(err instanceof ApiError ? err.message : 'Could not change your password.');
    } finally {
      setPwSaving(false);
    }
  };

  /** Password field with the same reveal toggle the login page uses. */
  const passwordField = (
    key: 'current' | 'next' | 'confirm',
    label: string,
    autoComplete: string,
  ) => (
    <div className="field">
      <label htmlFor={`pw-${key}`}>{label}</label>
      <div className="input-with-action">
        <input
          id={`pw-${key}`}
          className="input"
          type={pwShown[key] ? 'text' : 'password'}
          autoComplete={autoComplete}
          required
          value={pw[key]}
          onChange={(e) => setPw({ ...pw, [key]: e.target.value })}
        />
        <button
          type="button"
          className="input-action"
          onClick={() => setPwShown({ ...pwShown, [key]: !pwShown[key] })}
          aria-label={pwShown[key] ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
          aria-pressed={pwShown[key]}
          tabIndex={-1}
        >
          <Icon name={pwShown[key] ? 'eye-off' : 'eye'} size={18} />
        </button>
      </div>
    </div>
  );
  const [form, setForm] = useState({ name: '', title: '', phone: '', avatarUrl: '' });
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  if (!user) return null;

  const isCeo = user.role === 'SUPER_ADMIN';
  // One level up the chain — employees report to a lead, leads to a manager.
  // A member can report to several leads; the profile line names them all.
  const reportsTo =
    user.teamLeads.length > 0
      ? { name: user.teamLeads.map((t) => t.name).join(', ') }
      : (user.manager ?? null);
  const reportsToRole =
    user.teamLeads.length > 1
      ? 'Team Leads'
      : user.teamLeads.length === 1
        ? 'Team Lead'
        : user.manager
          ? 'Manager'
          : null;
  const skills = (user.skills ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const openEdit = () => {
    setForm({
      name: user.name,
      title: user.title ?? '',
      phone: user.phone ?? '',
      avatarUrl: user.avatarUrl ?? '',
    });
    setFormError(null);
    setOpen(true);
  };

  const onPhotoPick = async (file: File | undefined) => {
    if (!file) return;
    if (!['image/png', 'image/jpeg'].includes(file.type)) {
      setFormError('Photo must be a JPG or PNG image.');
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setFormError('Photo must be smaller than 2MB.');
      return;
    }
    try {
      const dataUrl = await processPhoto(file);
      setForm((f) => ({ ...f, avatarUrl: dataUrl }));
      setFormError(null);
    } catch {
      setFormError('Could not process the photo. Try a different image.');
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSaving(true);
    try {
      const res = await api.patch<{ item: UserDto }>('/my/profile', {
        name: form.name,
        title: form.title || null,
        phone: form.phone || null,
        avatarUrl: form.avatarUrl || null,
      });
      setUser(res.item);
      toast('success', 'Profile updated.');
      setOpen(false);
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : 'Could not save your profile.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <PageHeader
        title="My Profile"
        subtitle="Your account details and where you sit in the organisation."
        actions={
          <>
            <button type="button" className="btn" onClick={openPassword}>
              <Icon name="lock" size={16} />
              Change Password
            </button>
            <button type="button" className="btn btn-primary" onClick={openEdit}>
              <Icon name="edit" size={16} />
              Edit Profile
            </button>
          </>
        }
      />

      <div className="card profile-hero">
        <Avatar name={user.name} src={user.avatarUrl} size={84} />
        <div className="profile-identity">
          <h2>{user.name}</h2>
          <div className="profile-role">{user.title ?? roleLabel(user.role)}</div>
          <div className="row" style={{ gap: 8, marginTop: 10 }}>
            <RoleChip role={user.role} />
            <span className="chip accent">
              {isCeo ? 'All Departments' : (user.department?.name ?? 'No department')}
            </span>
            <UserStatusChip status={user.status} />
          </div>
        </div>
        <div className="profile-since">
          <div className="info-label">Member since</div>
          <div className="profile-since-value">{formatDate(user.joinedAt ?? user.createdAt)}</div>
        </div>
      </div>

      <div className="two-col even">
        <div className="card">
          <div className="card-title">
            <span className="row" style={{ gap: 8 }}>
              <Icon name="mail" size={16} /> Contact
            </span>
          </div>
          <dl className="kv">
            <dt>Email</dt>
            <dd>{user.email}</dd>
            <dt>Phone</dt>
            <dd>{user.phone ?? <span className="muted">Not added</span>}</dd>
          </dl>
        </div>

        <div className="card">
          <div className="card-title">
            <span className="row" style={{ gap: 8 }}>
              <Icon name="building" size={16} /> Organisation
            </span>
          </div>
          <dl className="kv">
            <dt>Role</dt>
            <dd>{roleLabel(user.role)}</dd>
            <dt>Department</dt>
            <dd>{isCeo ? 'All Departments' : (user.department?.name ?? '—')}</dd>
            <dt>Reports to</dt>
            <dd>
              {reportsTo ? (
                <span className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
                  <Avatar name={reportsTo.name} size={24} />
                  <span>
                    {reportsTo.name}
                    <span className="muted" style={{ fontSize: 12 }}> · {reportsToRole}</span>
                  </span>
                </span>
              ) : (
                <span className="muted">{isCeo ? 'Top of the organisation' : '—'}</span>
              )}
            </dd>
          </dl>
        </div>
      </div>

      <div className="card">
        <div className="card-title">
          <span className="row" style={{ gap: 8 }}>
            <Icon name="briefcase" size={16} /> Employment
          </span>
        </div>
        <dl className="kv">
          <dt>Designation</dt>
          <dd>{user.title ?? <span className="muted">Not set</span>}</dd>
          <dt>Joining date</dt>
          <dd>
            {user.joinedAt ? formatDate(user.joinedAt) : <span className="muted">Not recorded</span>}
          </dd>
          <dt>Skills</dt>
          <dd>
            {skills.length > 0 ? (
              <span className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                {skills.map((s) => (
                  <span key={s} className="tech-tag">
                    {s}
                  </span>
                ))}
              </span>
            ) : (
              <span className="muted">None listed</span>
            )}
          </dd>
        </dl>
        <span className="hint" style={{ marginTop: 10 }}>
          Role, department, status and your reporting line are managed by an administrator.
        </span>
      </div>

      <Drawer
        open={pwOpen}
        title="Change Password"
        onClose={() => setPwOpen(false)}
        footer={
          <>
            <button
              type="button"
              className="btn"
              onClick={() => setPwOpen(false)}
              disabled={pwSaving}
            >
              Cancel
            </button>
            <button
              type="submit"
              form="password-form"
              className="btn btn-primary"
              disabled={pwSaving}
            >
              {pwSaving ? 'Saving…' : 'Change Password'}
            </button>
          </>
        }
      >
        <form id="password-form" onSubmit={submitPassword}>
          {pwError && (
            <div className="form-error" role="alert">
              {pwError}
            </div>
          )}
          <p className="muted" style={{ margin: '0 0 16px', fontSize: 13.5 }}>
            Prove your current password first, then pick a new one of at least 8 characters.
            You stay signed in on this device.
          </p>
          {passwordField('current', 'Current password', 'current-password')}
          {passwordField('next', 'New password', 'new-password')}
          {passwordField('confirm', 'Confirm new password', 'new-password')}
        </form>
      </Drawer>

      <Drawer
        open={open}
        title="Edit Profile"
        onClose={() => setOpen(false)}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setOpen(false)} disabled={saving}>
              Cancel
            </button>
            <button type="submit" form="profile-form" className="btn btn-primary" disabled={saving}>
              {saving ? 'Saving…' : 'Save Changes'}
            </button>
          </>
        }
      >
        <form id="profile-form" onSubmit={submit}>
          {formError && (
            <div className="form-error" role="alert">
              {formError}
            </div>
          )}

          <div className="section-label">Photo</div>
          <div className="upload-box">
            <button
              type="button"
              className="upload-tile"
              onClick={() => photoInput.current?.click()}
              aria-label="Upload photo"
            >
              {form.avatarUrl ? (
                <img src={form.avatarUrl} alt="Selected profile" />
              ) : (
                <Icon name="camera" size={20} />
              )}
            </button>
            <div className="upload-meta">
              <div className="t1">Upload Photo</div>
              <div className="t2">JPG or PNG, max 2MB.</div>
            </div>
            {form.avatarUrl && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setForm({ ...form, avatarUrl: '' })}
              >
                Remove
              </button>
            )}
            <input
              ref={photoInput}
              type="file"
              accept="image/png,image/jpeg"
              style={{ display: 'none' }}
              onChange={(e) => {
                onPhotoPick(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
          </div>

          <div className="section-label">Personal Information</div>
          <div className="field">
            <label htmlFor="p-name">Full name *</label>
            <input
              id="p-name"
              className="input"
              required
              minLength={2}
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
          </div>
          <div className="form-grid-2">
            <div className="field">
              <label htmlFor="p-title">Designation</label>
              <input
                id="p-title"
                className="input"
                placeholder="e.g. Senior Developer"
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
              />
            </div>
            <div className="field">
              <label htmlFor="p-phone">Phone</label>
              <input
                id="p-phone"
                className="input"
                type="tel"
                placeholder="e.g. +91 98100 11111"
                value={form.phone}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
              />
            </div>
          </div>

          <div className="field">
            <label>Email, role &amp; department</label>
            <span className="hint">
              These are managed by administrators and cannot be changed here.
            </span>
          </div>
        </form>
      </Drawer>
    </>
  );
}
