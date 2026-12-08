import "./Geography.css";
import Map, { type MapMarker } from "../Map/Map"
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { rescueApi, type ApiAlert, type ApiUser, type DispatchCandidate } from '../../services/api';
import ResourceState from '../ResourceState/ResourceState';
import { useDashboardResource } from '../../hooks/useDashboardResource';

const statusLabels: Record<ApiAlert['status'], string> = {
    OPEN: 'ממתין',
    DISPATCHED: 'נשלח למתנדבים',
    ACCEPTED: 'התקבל',
    IN_PROGRESS: 'בטיפול',
    RESOLVED: 'נפתר',
    CANCELLED: 'בוטל',
};

const availabilityLabel = (available: boolean | null) => available === true ? 'זמין/ה' : available === false ? 'לא זמין/ה' : 'לא ידוע';
const lastLocationLabel = (timestamp: string) => new Date(timestamp).toLocaleString('he-IL');
const alertMarkerColor = (alert: ApiAlert) => {
    if (alert.assignments.some((assignment) => assignment.status === 'ARRIVED')) return '#128A5E';
    if (alert.assignments.some((assignment) => assignment.status === 'ACCEPTED')) return '#84CC16';
    if (alert.assignments.length > 0) return '#F4C542';
    return '#D43A2F';
};
const priorityMarkerColor: Record<ApiAlert['priority'], string> = {
    LOW: '#7994B8', MEDIUM: '#F4C542', HIGH: '#D43A2F', CRITICAL: '#8F1D2C',
};
const priorityLabels: Record<ApiAlert['priority'], string> = { LOW: 'נמוכה', MEDIUM: 'בינונית', HIGH: 'גבוהה', CRITICAL: 'דחופה' };

export default function Geography() {
    const loadMap = useCallback(async (): Promise<{ alerts: ApiAlert[]; users: ApiUser[] }> => {
        const [alerts, users] = await Promise.all([rescueApi.listMapAlerts(), rescueApi.listMapUsers()]);
        return { alerts, users };
    }, []);
    const mapResource = useDashboardResource(loadMap);
    const alerts = mapResource.data?.alerts ?? [];
    const users = mapResource.data?.users ?? [];
    const [focusedMarkerId, setFocusedMarkerId] = useState<string | null>(null);
    const [scrollTargetId, setScrollTargetId] = useState<string | null>(null);
    const [focusRequest, setFocusRequest] = useState<{ latitude: number; longitude: number; id: number } | null>(null);
    const railListRef = useRef<HTMLDivElement | null>(null);
    const eventCardRefs = useRef<Record<string, HTMLDivElement | null>>({});
    const [detailsOpen, setDetailsOpen] = useState(false);
    const [railWidth, setRailWidth] = useState(390);
    const resizeCleanup = useRef<(() => void) | null>(null);
    const [statusFilter, setStatusFilter] = useState<ApiAlert['status'][]>(['OPEN', 'DISPATCHED', 'ACCEPTED', 'IN_PROGRESS']);
    const [priorityFilter, setPriorityFilter] = useState<ApiAlert['priority'][]>([]);
    const [openedSort, setOpenedSort] = useState<'newest' | 'oldest'>('newest');
    const [search, setSearch] = useState('');
    const [dispatchingAlert, setDispatchingAlert] = useState<ApiAlert | null>(null);
    const [candidates, setCandidates] = useState<DispatchCandidate[]>([]);
    const [selectedIds, setSelectedIds] = useState<number[]>([]);
    const [operationError, setOperationError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        const refreshInterval = window.setInterval(() => {
            void mapResource.refresh();
        }, 30_000);
        return () => window.clearInterval(refreshInterval);
    }, [mapResource.refresh]);

    const markers: MapMarker[] = useMemo(() => [
        ...alerts.filter((alert) =>
            (statusFilter.length === 0 || statusFilter.includes(alert.status))
            && (priorityFilter.length === 0 || priorityFilter.includes(alert.priority))
            && (!search || `${alert.title} ${alert.description}`.toLowerCase().includes(search.toLowerCase()))
        ).map((alert) => ({
            id: `alert-${alert.id}`,
            latitude: alert.latitude,
            longitude: alert.longitude,
            label: alert.title,
            kind: 'alert' as const,
            color: alertMarkerColor(alert),
            priorityColor: priorityMarkerColor[alert.priority],
            popup: {
                title: alert.title,
                lines: [
                    { label: 'אירוע', value: `#${alert.id}` },
                    { label: 'סטטוס', value: statusLabels[alert.status] },
                    { label: 'עדיפות', value: alert.priority },
                    { label: 'תיאור', value: alert.description || 'לא נמסר תיאור' },
                ],
            },
        })),
        ...users.map((user) => ({
            id: `user-${user.id}`,
            latitude: user.latitude!,
            longitude: user.longitude!,
            label: user.display_name || user.username,
            kind: 'volunteer' as const,
            popup: {
                title: user.display_name || user.username,
                lines: [
                    { label: 'טלפון', value: user.phone || 'לא נמסר' },
                    { label: 'זמינות', value: availabilityLabel(user.is_available) },
                    { label: 'עדכון מיקום', value: lastLocationLabel(user.location_updated_at!) },
                ],
            },
        })),
    ], [alerts, users, statusFilter, priorityFilter, search]);

    const focusedAlert = focusedMarkerId?.startsWith('alert-')
        ? alerts.find((alert) => `alert-${alert.id}` === focusedMarkerId) ?? null
        : null;

    const visibleAlerts = alerts
        .filter((alert) =>
            (statusFilter.length === 0 || statusFilter.includes(alert.status))
            && (priorityFilter.length === 0 || priorityFilter.includes(alert.priority))
            && (!search || `${alert.title} ${alert.description}`.toLowerCase().includes(search.toLowerCase()))
        )
        .sort((left, right) => {
            const difference = Date.parse(left.created_at) - Date.parse(right.created_at);
            return openedSort === 'newest' ? -difference : difference;
        });

    const assignmentSummary = (alert: ApiAlert) => {
        if (!alert.assignments.length) return 'טרם שובץ';
        if (alert.assignments.some((assignment) => assignment.status === 'ARRIVED')) return 'מתנדב/ת הגיע/ה';
        if (alert.assignments.some((assignment) => assignment.status === 'ACCEPTED')) return 'מתנדב/ת בדרך';
        return `${alert.assignments.length} מתנדבים שובצו`;
    };

    const focusMarker = (markerId: string, scrollToItem = false) => {
        const marker = markers.find((item) => item.id === markerId);
        if (scrollToItem && marker?.kind === 'alert') setScrollTargetId(markerId);
        if (marker?.kind === 'alert') setFocusRequest((current) => ({ latitude: marker.latitude, longitude: marker.longitude, id: (current?.id ?? 0) + 1 }));
        if (focusedMarkerId === markerId) {
            setDetailsOpen((current) => !current);
            return;
        }
        setFocusedMarkerId(markerId);
        setDetailsOpen(true);
    };

    const toggleFilter = <T extends string>(value: T, current: T[], setFilter: (next: T[]) => void) => {
        setFilter(current.includes(value) ? current.filter((item) => item !== value) : [...current, value]);
    };

    useEffect(() => () => resizeCleanup.current?.(), []);

    useEffect(() => {
        if (!scrollTargetId) return;
        const rail = railListRef.current;
        const card = eventCardRefs.current[scrollTargetId];
        if (!rail || !card) return;
        rail.scrollTo({ top: Math.max(0, card.offsetTop - rail.offsetTop), behavior: 'smooth' });
        setScrollTargetId(null);
    }, [scrollTargetId]);

    const startRailResize = (event: ReactPointerEvent<HTMLDivElement>) => {
        event.preventDefault();
        const startX = event.clientX;
        const startWidth = railWidth;
        const resize = (moveEvent: PointerEvent) => setRailWidth(Math.min(620, Math.max(280, startWidth + startX - moveEvent.clientX)));
        const stop = () => {
            window.removeEventListener('pointermove', resize);
            window.removeEventListener('pointerup', stop);
            resizeCleanup.current = null;
        };
        resizeCleanup.current?.();
        resizeCleanup.current = stop;
        window.addEventListener('pointermove', resize);
        window.addEventListener('pointerup', stop, { once: true });
    };

    const openDispatch = async (alert: ApiAlert) => {
        setOperationError(null);
        setDispatchingAlert(alert);
        setSelectedIds([]);
        try {
            const page = await rescueApi.listDispatchCandidates(alert.id, { search: '', availableOnly: true, radiusKm: '', locationMaxAgeMinutes: '5', page: 1, pageSize: 25 });
            setCandidates(page.results);
        } catch (error) {
            setOperationError(error instanceof Error ? error.message : 'טעינת המתנדבים נכשלה.');
        }
    };

    const updateStatus = async (alert: ApiAlert, status: 'RESOLVED' | 'CANCELLED') => {
        if (!window.confirm(status === 'RESOLVED' ? `לסגור את האירוע "${alert.title}"?` : `לבטל את האירוע "${alert.title}"?`)) return;
        setBusy(true); setOperationError(null);
        try { await rescueApi.updateAlert(alert.id, { status }); setFocusedMarkerId(null); await mapResource.refresh(); }
        catch (error) { setOperationError(error instanceof Error ? error.message : 'עדכון האירוע נכשל.'); }
        finally { setBusy(false); }
    };

    const submitDispatch = async () => {
        if (!dispatchingAlert || selectedIds.length === 0) return;
        setBusy(true); setOperationError(null);
        try {
            await rescueApi.dispatchAlert(dispatchingAlert.id, selectedIds, crypto.randomUUID());
            setDispatchingAlert(null); setSelectedIds([]); await mapResource.refresh();
        } catch (error) { setOperationError(error instanceof Error ? error.message : 'השיבוץ נכשל.'); }
        finally { setBusy(false); }
    };

    const eventDetail = focusedAlert && <section className="incident-detail">
      <div className="incident-detail__title"><span style={{ backgroundColor: alertMarkerColor(focusedAlert) }} /><div><strong>{focusedAlert.title}</strong><small>{statusLabels[focusedAlert.status]} · עדיפות {priorityLabels[focusedAlert.priority]}</small></div><button type="button" className="incident-detail__collapse" aria-label="צמצום פרטי האירוע" onClick={() => setDetailsOpen(false)}>⌃</button></div>
      <p>{focusedAlert.description || 'לא נוסף תיאור לאירוע.'}</p>
      <p className="incident-detail__assignment">{assignmentSummary(focusedAlert)}</p>
      {operationError && <p className="incident-detail__error" role="alert">{operationError}</p>}
      <div className="incident-detail__actions">
        <button type="button" onClick={() => void openDispatch(focusedAlert)} disabled={busy}>שיבוץ מתנדבים</button>
        <button type="button" className="incident-detail__resolve" onClick={() => void updateStatus(focusedAlert, 'RESOLVED')} disabled={busy}>סגירת אירוע</button>
        <button type="button" className="incident-detail__cancel" onClick={() => void updateStatus(focusedAlert, 'CANCELLED')} disabled={busy}>ביטול</button>
      </div>
    </section>;

    return (
        <main className="panelBoardApp geography-workspace" dir="rtl" style={{ '--incident-rail-width': `${railWidth}px` } as CSSProperties}>
            <aside className="incident-rail" aria-label="תור אירועים פעילים">
              <header className="incident-rail__header">
                <div>
                  <p className="eyebrow">ניהול בזמן אמת</p>
                  <h1>אירועים פעילים</h1>
                  <p>{visibleAlerts.length} מתוך {alerts.length} אירועים</p>
                </div>
                <button type="button" className="map-refresh" onClick={() => void mapResource.refresh()} disabled={mapResource.loading || mapResource.refreshing}>
                  {mapResource.refreshing ? 'מתעדכן…' : 'רענון'}
                </button>
              </header>
              <div className="incident-rail__filters">
                <input aria-label="חיפוש אירועים במפה" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="חיפוש…" />
                <details className="incident-filter-menu"><summary>{statusFilter.length ? `סטטוס · ${statusFilter.length}` : 'סטטוס'}</summary><div>{Object.entries(statusLabels).map(([value, label]) => <label key={value}><input type="checkbox" checked={statusFilter.includes(value as ApiAlert['status'])} onChange={() => toggleFilter(value as ApiAlert['status'], statusFilter, setStatusFilter)} />{label}</label>)}</div></details>
                <details className="incident-filter-menu"><summary>{priorityFilter.length ? `דחיפות · ${priorityFilter.length}` : 'דחיפות'}</summary><div>{Object.entries(priorityLabels).map(([value, label]) => <label key={value}><input type="checkbox" checked={priorityFilter.includes(value as ApiAlert['priority'])} onChange={() => toggleFilter(value as ApiAlert['priority'], priorityFilter, setPriorityFilter)} />{label}</label>)}</div></details>
                <button type="button" className="incident-rail__sort" onClick={() => setOpenedSort((current) => current === 'newest' ? 'oldest' : 'newest')}>{openedSort === 'newest' ? 'חדשים' : 'ישנים'}</button>
              </div>
              <div className="incident-rail__list" ref={railListRef}>
                {visibleAlerts.map((alert) => {
                  const markerId = `alert-${alert.id}`;
                  const selected = focusedAlert?.id === alert.id;
                  const goingCount = alert.assignments.filter((assignment) => assignment.status === 'ACCEPTED').length;
                  const arrivedCount = alert.assignments.filter((assignment) => assignment.status === 'ARRIVED').length;
                  return <div key={alert.id} ref={(element) => { eventCardRefs.current[markerId] = element; }} className="incident-card-wrap"><button type="button" className={`incident-card${selected ? ' incident-card--selected' : ''}`} onClick={() => focusMarker(markerId)}>
                    <span className="incident-card__signal" style={{ backgroundColor: alertMarkerColor(alert) }} />
                    <span className="incident-card__body">
                      <strong>{alert.title}</strong>
                      <span>{statusLabels[alert.status]} · {assignmentSummary(alert)}</span>
                      <small>{new Date(alert.created_at).toLocaleString('he-IL')}</small>
                    </span>
                    <span className="incident-card__meta">
                      <span className={`priority-tag priority-tag--${alert.priority.toLowerCase()}`}>{priorityLabels[alert.priority]}</span>
                      {goingCount > 0 && <span className="assignment-tag assignment-tag--going">{goingCount} בדרך</span>}
                      {arrivedCount > 0 && <span className="assignment-tag assignment-tag--arrived">{arrivedCount} הגיעו</span>}
                    </span>
                  </button>{selected && detailsOpen && eventDetail}</div>;
                })}
                {!mapResource.loading && visibleAlerts.length === 0 && <p className="incident-rail__empty">אין אירועים התואמים לסינון.</p>}
              </div>
            </aside>
            <div className="map-rail-resizer" role="separator" aria-orientation="vertical" aria-label="שינוי רוחב רשימת האירועים" onPointerDown={startRailResize}><span /></div>
            <section className="geography-content">
              <div className="map-canvas-header">
                <div><p className="eyebrow">תמונת מצב מבצעית</p><h2>{focusedAlert ? focusedAlert.title : 'מפה חיה'}</h2></div>
                <span className="map-canvas-header__status">מתעדכן כל 30 שניות</span>
              </div>
              <ResourceState error={mapResource.error} loading={mapResource.loading} refreshing={false} empty={markers.length === 0} onRetry={() => void mapResource.refresh()} loadingLabel="טוען מפה…" emptyLabel="אין סמנים להצגה במפה." />
              <div className="map-canvas"><Map markers={markers} focusRequest={focusRequest} onMarkerSelect={(marker) => focusMarker(marker.id, true)} height="100%" /></div>
            </section>
            {dispatchingAlert && <div className="dispatch-map-backdrop" role="presentation" onMouseDown={() => !busy && setDispatchingAlert(null)}><section className="dispatch-map-modal" role="dialog" aria-modal="true" aria-labelledby="map-dispatch-title" onMouseDown={(event) => event.stopPropagation()}>
              <header><div><p className="eyebrow">שיבוץ לאירוע</p><h2 id="map-dispatch-title">{dispatchingAlert.title}</h2></div><button type="button" aria-label="סגירה" onClick={() => setDispatchingAlert(null)}>×</button></header>
              <p>מוצגים מתנדבים זמינים עם מיקום עדכני בחמש הדקות האחרונות.</p>
              {operationError && <p role="alert" className="incident-detail__error">{operationError}</p>}
              <div className="dispatch-map-candidates">{candidates.map((candidate) => <label key={candidate.user_id}><input type="checkbox" checked={selectedIds.includes(candidate.user_id)} onChange={() => setSelectedIds((ids) => ids.includes(candidate.user_id) ? ids.filter((id) => id !== candidate.user_id) : [...ids, candidate.user_id])} /><span><strong>{candidate.display_name || candidate.username}</strong><small>{candidate.distance_km.toFixed(1)} ק״מ מהאירוע · {candidate.phone || 'ללא טלפון'}</small></span></label>)}{!candidates.length && !operationError && <p>לא נמצאו מתנדבים זמינים עם מיקום עדכני.</p>}</div>
              <footer><button type="button" onClick={() => setDispatchingAlert(null)}>חזרה</button><button type="button" className="dispatch-map-submit" onClick={() => void submitDispatch()} disabled={busy || selectedIds.length === 0}>{busy ? 'משבץ…' : `שבץ ${selectedIds.length || ''}`}</button></footer>
            </section></div>}
        </main>
    );
}
