import "./Geography.css";
import Map from "../Map/Map"
import { useCallback, useEffect } from 'react';
import { rescueApi, type ApiAlert, type ApiUser } from '../../services/api';
import ResourceState from '../ResourceState/ResourceState';
import { useDashboardResource } from '../../hooks/useDashboardResource';

const statusLabels: Record<ApiAlert['status'], string> = {
    OPEN: 'פתוח',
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

export default function Geography() {
    const loadMap = useCallback(async (): Promise<{ alerts: ApiAlert[]; users: ApiUser[] }> => {
        const [alerts, users] = await Promise.all([rescueApi.listMapAlerts(), rescueApi.listMapUsers()]);
        return { alerts, users };
    }, []);
    const mapResource = useDashboardResource(loadMap);
    const alerts = mapResource.data?.alerts ?? [];
    const users = mapResource.data?.users ?? [];

    useEffect(() => {
        const refreshInterval = window.setInterval(() => {
            void mapResource.refresh();
        }, 30_000);
        return () => window.clearInterval(refreshInterval);
    }, [mapResource.refresh]);

    const markers = [
        ...alerts.map((alert) => ({
            id: `alert-${alert.id}`,
            latitude: alert.latitude,
            longitude: alert.longitude,
            label: alert.title,
            kind: 'alert' as const,
            color: alertMarkerColor(alert),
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
    ];

    return (
        <div className="panelBoardApp">
            <section className="geography-content">
              <button type="button" onClick={() => void mapResource.refresh()} disabled={mapResource.loading || mapResource.refreshing}>רענן מפה</button>
              <ResourceState error={mapResource.error} loading={mapResource.loading} refreshing={mapResource.refreshing} empty={markers.length === 0} onRetry={() => void mapResource.refresh()} loadingLabel="טוען מפה…" emptyLabel="אין סמנים להצגה במפה." />
              <Map markers={markers}/>
            </section>

        </div>
    );
}
