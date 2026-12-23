import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import './EventTable.css';
import { type ApiAlert, type DispatchCandidate, isApiError, rescueApi } from '../../services/api';
import ResourceState from '../ResourceState/ResourceState';
import { useDashboardResource } from '../../hooks/useDashboardResource';

const statusLabel: Record<ApiAlert['status'], string> = {
  OPEN: 'ממתין', DISPATCHED: 'שובץ', ACCEPTED: 'התקבל',
  IN_PROGRESS: 'בטיפול', RESOLVED: 'טופל', CANCELLED: 'בוטל',
};
const priorityLabel: Record<ApiAlert['priority'], string> = {
  LOW: 'נמוך', MEDIUM: 'בינוני', HIGH: 'גבוה', CRITICAL: 'דחוף',
};
const emptyAlerts: ApiAlert[] = [];
const pendingDispatchKey = 'pending-incident-dispatch-v1';
const assignmentLabels = { PENDING: 'ממתין למענה', ACCEPTED: 'אישר הגעה', ARRIVED: 'דיווח הגעה', DECLINED: 'סירב — ניתן לשבץ מחדש' } as const;

function locationIsStale(user: DispatchCandidate): boolean {
  if (user.latitude === null || user.longitude === null || !user.location_updated_at) return true;
  const updated = Date.parse(user.location_updated_at);
  return !Number.isFinite(updated) || Date.now() - updated > 5 * 60 * 1000;
}

export default function EventTable() {
  const loadAlerts = useCallback(() => rescueApi.listAlerts(), []);
  const alertsResource = useDashboardResource(loadAlerts);
  const { loading: alertsLoading, refreshing: alertsRefreshing, refresh: refreshAlerts } = alertsResource;
  const alerts = alertsResource.data ?? emptyAlerts;
  const [title, setTitle] = useState('');
  const [status, setStatus] = useState<'ALL' | ApiAlert['status']>('ALL');
  const [priority, setPriority] = useState<'ALL' | ApiAlert['priority']>('ALL');
  const [createdFrom, setCreatedFrom] = useState('');
  const [createdTo, setCreatedTo] = useState('');
  const [sortBy, setSortBy] = useState<'created_at' | 'updated_at' | 'priority' | 'status'>('created_at');
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('desc');
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [closingId, setClosingId] = useState<number | null>(null);
  const [dispatchTargetId, setDispatchTargetId] = useState<number | null>(null);
  const dispatchTarget = alerts.find((alert) => alert.id === dispatchTargetId) ?? null;
  const [responders, setResponders] = useState<DispatchCandidate[]>([]);
  const [responderTotal, setResponderTotal] = useState(0);
  const [responderPage, setResponderPage] = useState(1);
  const [responderSearch, setResponderSearch] = useState('');
  const [availableOnly, setAvailableOnly] = useState(false);
  const [radiusKm, setRadiusKm] = useState('');
  const [locationMaxAgeMinutes, setLocationMaxAgeMinutes] = useState('5');
  const [selectedResponderIds, setSelectedResponderIds] = useState<number[]>([]);
  const [loadingResponders, setLoadingResponders] = useState(false);
  const [responderError, setResponderError] = useState<string | null>(null);
  const responderRequest = useRef(0);
  const [submittingDispatch, setSubmittingDispatch] = useState(false);
  const [dispatchError, setDispatchError] = useState<string | null>(null);
  const [remindFeedback, setRemindFeedback] = useState<string | null>(null);
  const [remindError, setRemindError] = useState<string | null>(null);
  const eligibleResponderIds = selectedResponderIds.filter((id) => !dispatchTarget?.assignments.some((item) => item.user_id === id && item.status !== 'DECLINED'));

  useEffect(() => {
    const refreshVisible = () => {
      if (document.visibilityState === 'visible' && !alertsLoading && !alertsRefreshing) {
        void refreshAlerts();
      }
    };
    const timer = window.setInterval(refreshVisible, 10000);
    document.addEventListener('visibilitychange', refreshVisible);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', refreshVisible); };
  }, [alertsLoading, alertsRefreshing, refreshAlerts]);

  const filteredAlerts = useMemo(() => alerts
    .filter((alert) => {
      const createdAt = Date.parse(alert.created_at);
      const afterStart = !createdFrom || createdAt >= Date.parse(`${createdFrom}T00:00:00`);
      const beforeEnd = !createdTo || createdAt <= Date.parse(`${createdTo}T23:59:59.999`);
      return (!title || alert.title.toLowerCase().includes(title.toLowerCase()))
        && (status === 'ALL' || alert.status === status)
        && (priority === 'ALL' || alert.priority === priority)
        && afterStart && beforeEnd;
    })
    .sort((left, right) => {
      const value = sortBy === 'priority'
        ? ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].indexOf(left.priority) - ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].indexOf(right.priority)
        : sortBy === 'status'
          ? statusLabel[left.status].localeCompare(statusLabel[right.status], 'he')
          : Date.parse(left[sortBy]) - Date.parse(right[sortBy]);
      return sortDirection === 'asc' ? value : -value;
    }), [alerts, createdFrom, createdTo, priority, sortBy, sortDirection, status, title]);

  const resetFilters = () => {
    setTitle('');
    setStatus('ALL');
    setPriority('ALL');
    setCreatedFrom('');
    setCreatedTo('');
    setSortBy('created_at');
    setSortDirection('desc');
  };

  const finishAlert = async (alert: ApiAlert, status: 'RESOLVED' | 'CANCELLED') => {
    const verb = status === 'RESOLVED' ? 'לסגור' : 'לבטל';
    if (closingId !== null || !window.confirm(`${verb} את האירוע "${alert.title}"?`)) return;
    setClosingId(alert.id);
    setActionError(null);
    setActionNotice(null);
    try {
      const updated = await rescueApi.updateAlert(alert.id, { status });
      alertsResource.update((current) => (current ?? []).map((item) => item.id === updated.id ? updated : item));
      await alertsResource.refresh();
    } catch (updateError) {
      setActionError(updateError instanceof Error ? updateError.message : 'עדכון האירוע נכשל.');
    } finally {
      setClosingId(null);
    }
  };

  const refreshResponders = useCallback(async () => {
    const requestId = ++responderRequest.current;
    setLoadingResponders(true);
    setResponderError(null);
    try {
      if (dispatchTargetId === null) return;
      const result = await rescueApi.listDispatchCandidates(dispatchTargetId, {
        search: responderSearch,
        availableOnly,
        radiusKm,
        locationMaxAgeMinutes,
        page: responderPage,
        pageSize: 25,
      });
      if (requestId === responderRequest.current) {
        setResponders(result.results);
        setResponderTotal(result.count);
      }
    } catch (loadError) {
      if (requestId === responderRequest.current) setResponderError(loadError instanceof Error ? loadError.message : 'טעינת המתנדבים נכשלה.');
    } finally {
      if (requestId === responderRequest.current) setLoadingResponders(false);
    }
  }, [availableOnly, dispatchTargetId, locationMaxAgeMinutes, radiusKm, responderPage, responderSearch]);

  useEffect(() => {
    if (dispatchTargetId === null) return;
    const refreshVisible = () => {
      if (document.visibilityState === 'visible' && !loadingResponders && !submittingDispatch) {
        void refreshResponders();
      }
    };
    const timer = window.setInterval(refreshVisible, 15000);
    document.addEventListener('visibilitychange', refreshVisible);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', refreshVisible); };
  }, [dispatchTargetId, loadingResponders, submittingDispatch, refreshResponders]);

  useEffect(() => {
    // Start the request immediately so closing and reopening invalidates the old request.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (dispatchTargetId !== null && !submittingDispatch) void refreshResponders();
  }, [availableOnly, dispatchTargetId, locationMaxAgeMinutes, radiusKm, responderPage, responderSearch, refreshResponders, submittingDispatch]);

  const closeDispatcher = () => {
    responderRequest.current++;
    setDispatchTargetId(null);
  };

  const openDispatcher = (alert: ApiAlert) => {
    setActionError(null);
    setActionNotice(null);
    setDispatchError(null);
    setRemindFeedback(null);
    setRemindError(null);
    setDispatchTargetId(alert.id);
    setResponderSearch('');
    setAvailableOnly(false);
    setRadiusKm('');
    setLocationMaxAgeMinutes('5');
    setResponderPage(1);
    setSelectedResponderIds([]);
    setResponders([]);
  };

  const toggleResponder = (userId: number) => {
    setSelectedResponderIds((current) => current.includes(userId)
      ? current.filter((id) => id !== userId)
      : [...current, userId]);
  };

  const dispatchAlert = async () => {
    if (!dispatchTarget || alertsResource.error || dispatchTarget.status === 'RESOLVED' || dispatchTarget.status === 'CANCELLED') return;
    if (!eligibleResponderIds.length) return;
    setSubmittingDispatch(true);
    setDispatchError(null);
    try {
      const fingerprint = JSON.stringify({ alertId: dispatchTarget.id, userIds: [...eligibleResponderIds].sort((a, b) => a - b) });
      const saved = sessionStorage.getItem(pendingDispatchKey);
      const pending = saved ? JSON.parse(saved) as { fingerprint: string; requestId: string } : null;
      const requestId = pending?.fingerprint === fingerprint ? pending.requestId : crypto.randomUUID();
      sessionStorage.setItem(pendingDispatchKey, JSON.stringify({ fingerprint, requestId }));
      const result = await rescueApi.dispatchAlert(dispatchTarget.id, eligibleResponderIds, requestId);
      sessionStorage.removeItem(pendingDispatchKey);
      closeDispatcher();
      setActionNotice(result.idempotent_replay
        ? 'הבקשה הקודמת לשיבוץ כבר טופלה. יש לבדוק את מצב המתנדבים המעודכן לפני שיבוץ מחדש.'
        : 'המתנדבים שובצו. לא התקבל אישור שההתראה הוצגה במכשיריהם; יש לוודא מענה.');
      await alertsResource.refresh();
    } catch (error) {
      setDispatchError(isApiError(error) && error.status < 500
        ? error.message
        : 'לא ניתן לאשר אם השיבוץ בוצע. אפשר לנסות שוב עם אותם מתנדבים או לבדוק את מצבם לפני שינוי הבחירה.');
    } finally {
      setSubmittingDispatch(false);
    }
  };

  const remindPending = async () => {
    if (!dispatchTarget || alertsResource.error || dispatchTarget.status === 'RESOLVED' || dispatchTarget.status === 'CANCELLED') return;
    setSubmittingDispatch(true);
    setRemindError(null);
    setRemindFeedback(null);
    try {
      const result = await rescueApi.remindPending(dispatchTarget.id);
      setRemindFeedback(`התבקשה שליחת תזכורת ל-${result.pending_count} ממתינים. הצגה במכשיר אינה מאושרת.`);
    } catch (error) {
      setRemindError(error instanceof Error ? error.message : 'שליחת התזכורת נכשלה.');
    } finally {
      setSubmittingDispatch(false);
    }
  };

  const selectedWithoutAvailability = responders.filter((user) => eligibleResponderIds.includes(user.user_id) && user.is_available !== true);
  const selectedOutsidePageCount = eligibleResponderIds.filter((id) => !responders.some((user) => user.user_id === id)).length;
  const responderPageCount = Math.max(1, Math.ceil(responderTotal / 25));

  return (
    <div className="table-wrapper" dir="rtl">
      <header className="event-table__header">
        <div><p className="event-table__eyebrow">שליטה ותיעדוף</p><h1>כל האירועים</h1><p>סינון ומיון מתבצעים על הרשימה הטעונה, ומתרעננים אוטומטית.</p></div>
        <button type="button" className="clear-btn event-table__refresh" onClick={() => void alertsResource.refresh()} disabled={alertsResource.loading || alertsResource.refreshing}>
          {alertsResource.refreshing ? 'מתעדכן…' : 'רענון נתונים'}
        </button>
      </header>
      <section className="event-filter-bar" aria-label="סינון אירועים">
        <label className="event-filter event-filter--search"><span>חיפוש</span><input aria-label="חיפוש אירוע" value={title} placeholder="כותרת אירוע…" onChange={(event) => setTitle(event.target.value)} /></label>
        <label className="event-filter"><span>סטטוס</span><select className="event-filter__dark" value={status} onChange={(event) => setStatus(event.target.value as typeof status)}><option value="ALL">כל הסטטוסים</option>{Object.entries(statusLabel).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
        <label className="event-filter"><span>עדיפות</span><select className="event-filter__dark" value={priority} onChange={(event) => setPriority(event.target.value as typeof priority)}><option value="ALL">כל העדיפויות</option>{Object.entries(priorityLabel).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
        <label className="event-filter"><span>נפתח מתאריך</span><input aria-label="נפתח מתאריך" type="date" value={createdFrom} onChange={(event) => setCreatedFrom(event.target.value)} /></label>
        <label className="event-filter"><span>נפתח עד תאריך</span><input aria-label="נפתח עד תאריך" type="date" value={createdTo} onChange={(event) => setCreatedTo(event.target.value)} /></label>
        <label className="event-filter"><span>מיון לפי</span><select className="event-filter__dark" value={sortBy} onChange={(event) => setSortBy(event.target.value as typeof sortBy)}><option value="created_at">מועד פתיחה</option><option value="updated_at">עדכון אחרון</option><option value="priority">עדיפות</option><option value="status">סטטוס</option></select></label>
        <button type="button" className="event-filter__direction" onClick={() => setSortDirection((current) => current === 'asc' ? 'desc' : 'asc')} aria-label="החלפת כיוון מיון">{sortDirection === 'desc' ? 'החדש ביותר' : 'הישן ביותר'}</button>
        <button type="button" className="event-filter__reset" onClick={resetFilters}>נקה סינון</button>
      </section>
      <ResourceState error={alertsResource.error} loading={alertsResource.loading} refreshing={alertsResource.refreshing} empty={alerts.length === 0} onRetry={() => void alertsResource.refresh()} loadingLabel="טוען אירועים…" emptyLabel="אין אירועים להצגה." />
      {!alertsResource.loading && !alertsResource.error && alerts.length > 0 && filteredAlerts.length === 0 && <p role="status">לא נמצאו אירועים התואמים לסינון.</p>}
      {alertsResource.error && alertsResource.data && <p role="status">ייתכן שרשימת האירועים אינה מעודכנת.</p>}
      {actionError && <p role="alert">{actionError}</p>}
      {actionNotice && <p role="status">{actionNotice}</p>}
      <table className="event-table">
        <thead>
            <tr><th>אירוע</th><th>מיקום</th><th>סטטוס</th><th>עדיפות</th><th>נפתח</th><th>עודכן</th><th>מתנדבים</th><th>פעולות</th></tr>
        </thead>
        <tbody>
          {filteredAlerts.map((alert) => (
            <tr key={alert.id}>
              <td data-label="אירוע"><strong>{alert.title}</strong>{alert.description && <small className="event-table__description">{alert.description}</small>}</td>
              <td data-label="מיקום"><a className="event-table__map-link" href={`https://www.openstreetmap.org/?mlat=${alert.latitude}&mlon=${alert.longitude}#map=16/${alert.latitude}/${alert.longitude}`} target="_blank" rel="noreferrer">{alert.latitude.toFixed(5)}, {alert.longitude.toFixed(5)}</a></td>
              <td data-label="סטטוס"><span className={`badge status status--${alert.status.toLowerCase()}`}>{statusLabel[alert.status]}</span></td>
              <td data-label="עדיפות"><span className={`badge priority priority--${alert.priority.toLowerCase()}`}>{priorityLabel[alert.priority]}</span></td>
              <td data-label="נפתח">{new Date(alert.created_at).toLocaleString('he-IL')}</td>
              <td data-label="עודכן">{new Date(alert.updated_at).toLocaleString('he-IL')}</td>
              <td data-label="מתנדבים">{alert.assignments.length ? alert.assignments.map((assignment) => <div key={assignment.user_id}>{assignment.username} — {assignmentLabels[assignment.status]}</div>) : 'טרם שובץ'}</td>
              <td className="actions">
                <button type="button" className="action-btn view" disabled={!!alertsResource.error || closingId !== null || alert.status === 'RESOLVED' || alert.status === 'CANCELLED'} onClick={() => void openDispatcher(alert)}>שבץ</button>
                <button type="button" className="action-btn close" disabled={!!alertsResource.error || closingId !== null || alert.status === 'RESOLVED' || alert.status === 'CANCELLED'} onClick={() => void finishAlert(alert, 'RESOLVED')}>סגור</button>
                <button type="button" className="action-btn cancel-incident" disabled={!!alertsResource.error || closingId !== null || alert.status === 'RESOLVED' || alert.status === 'CANCELLED'} onClick={() => void finishAlert(alert, 'CANCELLED')}>בטל אירוע</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {dispatchTarget && (
        <div className="dispatch-modal-backdrop" role="presentation" onMouseDown={() => !submittingDispatch && closeDispatcher()}>
          <section className="dispatch-modal" role="dialog" aria-modal="true" aria-labelledby="dispatch-title" onMouseDown={(event) => event.stopPropagation()}>
            <div className="dispatch-modal__header">
              <div><h2 id="dispatch-title">שיבוץ מתנדבים</h2><p>{dispatchTarget.title}</p></div>
              <button type="button" aria-label="סגירה" onClick={closeDispatcher} disabled={submittingDispatch}>×</button>
            </div>
            <label className="dispatch-modal__search">חיפוש מתנדב
              <input autoFocus value={responderSearch} onChange={(event) => { setResponderSearch(event.target.value); setResponderPage(1); }} placeholder="שם או דוא״ל" />
            </label>
            <label className="dispatch-modal__search">מרחק מרבי בקו אווירי
              <select value={radiusKm} onChange={(event) => { setRadiusKm(event.target.value); setResponderPage(1); }}>
                <option value="">כל המרחקים</option><option value="1">1 ק״מ</option><option value="5">5 ק״מ</option><option value="10">10 ק״מ</option><option value="25">25 ק״מ</option><option value="50">50 ק״מ</option>
              </select>
            </label>
            <label className="dispatch-modal__search">מיקום שעודכן במהלך
              <select value={locationMaxAgeMinutes} onChange={(event) => { setLocationMaxAgeMinutes(event.target.value); setResponderPage(1); }}>
                <option value="">כל זמן</option><option value="1">דקה אחרונה</option><option value="5">5 דקות אחרונות</option><option value="15">15 דקות אחרונות</option><option value="60">שעה אחרונה</option>
              </select>
            </label>
            <label><input type="checkbox" checked={availableOnly} onChange={(event) => { setAvailableOnly(event.target.checked); setResponderPage(1); }} /> רק מי שסימנו שהם זמינים</label>
            <small>המרחק והסינון מחושבים בשרת לפי המיקום האחרון שדווח; המרחק אינו זמן נסיעה.</small>
            <button type="button" className="clear-btn" onClick={() => void refreshResponders()} disabled={loadingResponders || submittingDispatch}>רענון מתנדבים</button>
            {responderError && <p role="alert">טעינת המתנדבים נכשלה. יש לרענן לפני השיבוץ. {responderError}</p>}
            {alertsResource.error && <div role="alert">טעינת האירועים נכשלה. יש לרענן לפני השיבוץ. <button type="button" className="clear-btn" onClick={() => void alertsResource.refresh()} disabled={alertsResource.refreshing || alertsResource.loading}>רענון אירועים</button></div>}
            {dispatchError && <p role="alert">{dispatchError}</p>}
            <div className="dispatch-modal__summary">נבחרו {eligibleResponderIds.length} לשיבוץ חדש{selectedOutsidePageCount > 0 && ` (${selectedOutsidePageCount} בדף אחר או מוסתרים על ידי הסינון)`}</div>
            {selectedWithoutAvailability.length > 0 && <p role="status">זמינות אינה מסומנת כפעילה עבור {selectedWithoutAvailability.length} מהנבחרים. בדקו לפני השיבוץ.</p>}
            <small>שיבוצים קיימים מוצגים לקריאה בלבד. בחירת מתנדב שסירב שולחת אליו בקשה מחדש.</small>
            {dispatchTarget.assignments.some((item) => item.status === 'PENDING') && <button type="button" className="clear-btn" onClick={() => void remindPending()} disabled={submittingDispatch || !!alertsResource.error || dispatchTarget.status === 'RESOLVED' || dispatchTarget.status === 'CANCELLED'}>שליחת תזכורת לכל הממתינים</button>}
            {remindFeedback && <p role="status">{remindFeedback}</p>}
            {remindError && <p role="alert">{remindError}</p>}
            <div className="dispatch-modal__responders" aria-busy={loadingResponders}>
              {loadingResponders && <p>מעדכן מתנדבים…</p>}
              {!loadingResponders && responders.length === 0 && <p>לא נמצאו מתנדבים.</p>}
              {responders.map((user) => {
                const assignment = dispatchTarget.assignments.find((item) => item.user_id === user.user_id);
                const alreadyAssigned = assignment != null && assignment.status !== 'DECLINED';
                const assignmentLabel = assignment == null ? '' : assignmentLabels[assignment.status];
                return (
                <label className="responder-option" key={user.user_id}>
                  <input type="checkbox" checked={alreadyAssigned || selectedResponderIds.includes(user.user_id)} disabled={alreadyAssigned || loadingResponders} onChange={() => toggleResponder(user.user_id)} />
                  <span><strong>{user.display_name || user.username}</strong><small>{user.email || 'ללא כתובת דוא״ל'}</small>
                    {assignmentLabel && <small>{assignmentLabel}</small>}
                    <small>{user.distance_km.toFixed(1)} ק״מ בקו אווירי</small>
                    <small>{user.location_updated_at ? `מיקום עודכן: ${new Date(user.location_updated_at).toLocaleString('he-IL')}` : 'זמן עדכון מיקום לא ידוע'} · {user.is_available === null ? 'זמינות לא ידועה' : user.is_available ? 'זמין/ה' : 'לא זמין/ה'}</small>
                    {locationIsStale(user) && <small className="responder-option__stale">מיקום ישן או לא ידוע — יש לאמת לפני שיבוץ</small>}
                  </span>
                </label>
              ); })}
            </div>
            {responderTotal > 25 && <div className="dispatch-modal__pagination">
              <button type="button" className="clear-btn" disabled={loadingResponders || responderPage === 1} onClick={() => setResponderPage((current) => current - 1)}>הקודם</button>
              <span>עמוד {responderPage} מתוך {responderPageCount} · {responderTotal} מתנדבים</span>
              <button type="button" className="clear-btn" disabled={loadingResponders || responderPage === responderPageCount} onClick={() => setResponderPage((current) => current + 1)}>הבא</button>
            </div>}
            <div className="dispatch-modal__actions">
              <button type="button" className="clear-btn" onClick={closeDispatcher} disabled={submittingDispatch}>ביטול</button>
              <button type="button" className="action-btn view" onClick={() => void dispatchAlert()} disabled={submittingDispatch || loadingResponders || responderError !== null || alertsResource.error !== null || dispatchTarget.status === 'RESOLVED' || dispatchTarget.status === 'CANCELLED' || eligibleResponderIds.length === 0}>{submittingDispatch ? 'משבץ…' : 'שיבוץ נבחרים'}</button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
