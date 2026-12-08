import { useCallback, useEffect, useState, type FormEvent } from "react";
import "./Situation.css";
import { toDashboardUser } from "../../data/userPresentation";
import { isApiError, rescueApi, type ApiUser } from "../../services/api";
import { useAuth } from '../../context/AuthContext';
import type { User } from "../../types/types";
import Avatar from "../Avatar/Avatar";
import { Timestamp, StatusCell } from "../../utils/utils";
import ResourceState from '../ResourceState/ResourceState';
import { useDashboardResource } from '../../hooks/useDashboardResource';

type SortOrder = "asc" | "desc" | null;

export default function Situation() {
  const [contactSearch, setContactSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("הכל");
  const [sortOrder, setSortOrder] = useState<SortOrder>(null);
  const [, setFreshnessClock] = useState(0);
  const { user } = useAuth();
  const [draftRoles, setDraftRoles] = useState<Record<number, ApiUser['role']>>({});
  const [savingId, setSavingId] = useState<number | null>(null);
  const [saveError, setSaveError] = useState('');
  const [creating, setCreating] = useState(false);
  const [accountFieldErrors, setAccountFieldErrors] = useState<Record<string, string[]>>({});
  const [newAccount, setNewAccount] = useState<{ email: string; password: string; display_name: string; role: ApiUser['role'] }>({ email: '', password: '', display_name: '', role: 'user' });
  const loadUsers = useCallback(async (): Promise<ApiUser[]> => rescueApi.listUsers(), []);
  const usersResource = useDashboardResource(loadUsers);
  const accounts = usersResource.data ?? [];
  const rows: User[] = accounts.map(toDashboardUser);

  useEffect(() => {
    const timer = window.setInterval(() => setFreshnessClock((current) => current + 1), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const saveRole = async (account: ApiUser) => {
    const role = draftRoles[account.id] ?? account.role;
    if (role === account.role || savingId !== null) return;
    if (account.role !== 'user' && role === 'user' && !window.confirm('שינוי התפקיד עשוי לנתק שיחות קשר של קבוצות. להמשיך?')) return;
    setSavingId(account.id);
    setSaveError('');
    try {
      const updated = await rescueApi.updateUserRole(account.id, role);
      usersResource.update(current => (current ?? []).map(item => item.id === updated.id ? updated : item));
      setDraftRoles(current => { const next = { ...current }; delete next[account.id]; return next; });
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : 'לא ניתן לעדכן תפקיד כרגע.');
    } finally {
      setSavingId(null);
    }
  };

  const createAccount = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (creating) return;
    const needsUserReload = usersResource.data === undefined;
    setCreating(true);
    setSaveError('');
    setAccountFieldErrors({});
    try {
      const created = await rescueApi.createAccount(newAccount);
      usersResource.update(current => [...(current ?? []).filter(item => item.id !== created.id), created]);
      if (needsUserReload) void usersResource.refresh();
      setNewAccount({ email: '', password: '', display_name: '', role: 'user' });
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : 'לא ניתן ליצור חשבון כרגע.');
      if (isApiError(error)) setAccountFieldErrors(error.fieldErrors);
    } finally {
      setCreating(false);
    }
  };

  const clearAccountFieldError = (field: string) => {
    setAccountFieldErrors(current => { const next = { ...current }; delete next[field]; return next; });
    setSaveError('');
  };

  const changeActive = async (account: ApiUser) => {
    const active = account.is_active === false;
    const question = active ? 'להפעיל את החשבון מחדש?' : 'להשבית את החשבון? המשתמש ינותק, ושיחות קשר עשויות להתנתק.';
    if (savingId !== null || !window.confirm(question)) return;
    setSavingId(account.id);
    setSaveError('');
    try {
      const updated = await rescueApi.setUserActive(account.id, active);
      usersResource.update(current => (current ?? []).map(item => item.id === updated.id ? updated : item));
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : 'לא ניתן לעדכן חשבון כרגע.');
    } finally {
      setSavingId(null);
    }
  };

  // Robust parser: handles Date object, ISO string, or "DD/MM/YYYY HH:mm"
  const parseDate = (value: unknown) => {
    if (!value) return 0;

    if (value instanceof Date) return value.getTime();
    if (typeof value === "number") return value;

    if (typeof value === "string") {
      // ISO format
      const isoDate = new Date(value).getTime();
      if (!isNaN(isoDate)) return isoDate;

      // DD/MM/YYYY HH:mm format
      const [datePart, timePart = "00:00"] = value.split(" ");
      const [day, month, year] = datePart.split("/").map(Number);
      const [hours, minutes] = timePart.split(":").map(Number);
      const d = new Date(year, month - 1, day, hours, minutes).getTime();
      if (!isNaN(d)) return d;

      // fallback
      return 0;
    }

    return 0;
  };

  // Filter rows
  const filtered = rows.filter((row) => {
    const cq = contactSearch.toLowerCase();
    const matchesContact = cq === "" || row.name.toLowerCase().includes(cq);
    const matchesStatus =
      statusFilter === "הכל" || row.status === statusFilter;
    return matchesContact && matchesStatus;
  });

  // Sort rows by lastUpdate
  const sorted = [...filtered].sort((a, b) => {
    if (!sortOrder) return 0;
    const dateA = parseDate(a.lastUpdate);
    const dateB = parseDate(b.lastUpdate);
    return sortOrder === "asc" ? dateA - dateB : dateB - dateA;
  });

  // Toggle sort order
  const toggleSort = () => {
    if (sortOrder === "asc") setSortOrder("desc");
    else if (sortOrder === "desc") setSortOrder(null);
    else setSortOrder("asc");
  };

  const getSortSymbol = () =>
    sortOrder === "asc" ? "▲" : sortOrder === "desc" ? "▼" : "";

  return (
    <div className="situation">
      {/* Header */}
      <div className="situation__header">
        <span className="situation__title">סטטוס</span>
        <span className="situation__count">{usersResource.loading ? 'טוען…' : `${rows.length} משתמשים`}</span>
        <button type="button" onClick={() => void usersResource.refresh()} disabled={usersResource.loading || usersResource.refreshing}>רענן</button>
      </div>

      <ResourceState error={usersResource.error} loading={usersResource.loading} refreshing={usersResource.refreshing} empty={rows.length === 0} onRetry={() => void usersResource.refresh()} loadingLabel="טוען משתמשים…" emptyLabel="אין משתמשים להצגה." />
      {saveError && <p role="alert">{saveError}</p>}
      {user?.role === 'manager' && <details className="situation__account-create">
        <summary>יצירת חשבון</summary>
        <form onSubmit={event => void createAccount(event)}>
          <div className="situation__account-field"><label>שם <input required value={newAccount.display_name} aria-invalid={!!accountFieldErrors.display_name} aria-describedby={accountFieldErrors.display_name ? 'account-name-error' : undefined} onChange={event => { clearAccountFieldError('display_name'); setNewAccount(current => ({ ...current, display_name: event.target.value })); }} /></label>{accountFieldErrors.display_name && <small id="account-name-error">{accountFieldErrors.display_name.join(' ')}</small>}</div>
          <div className="situation__account-field"><label>דוא״ל <input type="email" required value={newAccount.email} aria-invalid={!!accountFieldErrors.email} aria-describedby={accountFieldErrors.email ? 'account-email-error' : undefined} onChange={event => { clearAccountFieldError('email'); setNewAccount(current => ({ ...current, email: event.target.value })); }} /></label>{accountFieldErrors.email && <small id="account-email-error">{accountFieldErrors.email.join(' ')}</small>}</div>
          <div className="situation__account-field"><label>סיסמה ראשונית <input type="password" minLength={8} required autoComplete="new-password" value={newAccount.password} aria-invalid={!!accountFieldErrors.password} aria-describedby={accountFieldErrors.password ? 'account-password-error' : undefined} onChange={event => { clearAccountFieldError('password'); setNewAccount(current => ({ ...current, password: event.target.value })); }} /></label>{accountFieldErrors.password && <small id="account-password-error">{accountFieldErrors.password.join(' ')}</small>}</div>
          <div className="situation__account-field"><label>תפקיד <select value={newAccount.role} aria-invalid={!!accountFieldErrors.role} aria-describedby={accountFieldErrors.role ? 'account-role-error' : undefined} onChange={event => { clearAccountFieldError('role'); setNewAccount(current => ({ ...current, role: event.target.value as ApiUser['role'] })); }}>
            <option value="user">מתנדב</option><option value="emergency_dispatcher">מוקדן חירום</option><option value="manager">מנהל</option>
          </select></label>{accountFieldErrors.role && <small id="account-role-error">{accountFieldErrors.role.join(' ')}</small>}</div>
          {Object.entries(accountFieldErrors).filter(([field]) => !['display_name', 'email', 'password', 'role'].includes(field)).map(([field, messages]) => <p key={field}>{messages.join(' ')}</p>)}
          <p>יש להעביר את פרטי ההתחברות למשתמש בצורה מאובטחת.</p>
          <button type="submit" disabled={creating}>{creating ? 'יוצר…' : 'צור חשבון'}</button>
        </form>
      </details>}

      {/* Table */}
      <div className="situation__table-scroll">
        <table className="situation__table">
          <thead>
            <tr className="situation__filters">
              <th className="situation__filter-th situation__filter-th--search">
                <div className="situation__col-cell">
                  <input
                    type="text"
                    placeholder="חפש איש קשר"
                    className="situation__col-input"
                    value={contactSearch}
                    onChange={(e) => setContactSearch(e.target.value)}
                  />
                </div>
              </th>
              <th className="situation__filter-th situation__filter-th--sort">
                <div
                  className="situation__col-cell situation__col-cell--sort"
                  style={{ cursor: "pointer" }}
                  onClick={toggleSort}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      toggleSort();
                    }
                  }}
                  role="button"
                  tabIndex={0}
                >
                  עדכון מיקום אחרון {getSortSymbol()}
                </div>
              </th>
              <th className="situation__filter-th situation__filter-th--status">
                <div className="situation__col-cell">
                  <select
                    value={statusFilter}
                    className="situation__col-select"
                    onChange={(e) => setStatusFilter(e.target.value)}
                  >
                    <option>הכל</option>
                    <option>זמין</option>
                    <option>לא זמין</option>
                    <option>זמינות לא ידועה</option>
                    <option>מושבת</option>
                  </select>
                </div>
              </th>
              <th className="situation__filter-th situation__filter-th--label-only">
                <div className="situation__col-cell">אירועים</div>
              </th>
              <th className="situation__filter-th situation__filter-th--label-only">
                <div className="situation__col-cell">מידע</div>
              </th>
            </tr>
          </thead>

          <tbody>
            {!usersResource.loading && !usersResource.error && sorted.length === 0 && <tr><td colSpan={5}>אין משתמשים להצגה</td></tr>}
            {sorted.map((row) => (
              <tr key={row.id} className="situation__row">
                <td className="situation__cell" data-label="איש קשר">
                  <span className="situation__cell-cluster">
                    <Avatar row={row} />
                    <span className="situation__contact-name">{row.name}</span>
                    {(row.unread ?? 0) > 0 && (
                      <span className="situation__unread">{row.unread}</span>
                    )}
                  </span>
                </td>
                <td className="situation__cell" data-label="עדכון מיקום אחרון">
                  <Timestamp value={row.lastUpdate ?? ''} />
                </td>
                <td className="situation__cell" data-label="סטטוס">
                  <StatusCell status={row.status ?? ''} />
                </td>
                <td className="situation__cell" data-label="אירועים">
                  {row.event && (
                    <div className="situation__event">
                      <span className="situation__event-label">
                        {row.event.label}
                      </span>
                    </div>
                  )}
                </td>
                <td className="situation__cell situation__cell--info" data-label="מידע">
                  <div className="situation__info-value">
                    {row.event?.badge && (
                      <span className="situation__badge--done">
                        {row.event.badge}
                      </span>
                    )}
                    <span>{row.info}</span>
                    {user?.role === 'manager' && (() => {
                      const account = accounts.find(item => item.id === row.id);
                      if (!account || account.user_id === user.id) return null;
                      const role = draftRoles[account.id] ?? account.role;
                      return <div className="situation__account-actions">
                        <span>{account.is_active === false ? 'חשבון מושבת' : 'חשבון פעיל'}</span>
                        <select aria-label={`תפקיד של ${row.name}`} value={role} disabled={savingId !== null} onChange={event => setDraftRoles(current => ({ ...current, [account.id]: event.target.value as ApiUser['role'] }))}>
                          <option value="user">מתנדב</option>
                          <option value="emergency_dispatcher">מוקדן חירום</option>
                          <option value="manager">מנהל</option>
                        </select>
                        <button type="button" disabled={savingId !== null || role === account.role} onClick={() => void saveRole(account)}>שמירת תפקיד</button>
                        <button type="button" disabled={savingId !== null} onClick={() => void changeActive(account)}>{account.is_active === false ? 'הפעלת חשבון' : 'השבתת חשבון'}</button>
                      </div>;
                    })()}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
