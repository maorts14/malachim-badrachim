import type { ApiUser } from '../services/api';
import type { User } from '../types/types';

const roleLabel: Record<ApiUser['role'], string> = {
  manager: 'מנהל',
  emergency_dispatcher: 'מוקדן חירום',
  user: 'מתנדב',
};

const LOCATION_FRESHNESS_MS = 5 * 60 * 1000;

export function isLocationFresh(locationUpdatedAt: string | null): boolean {
  if (!locationUpdatedAt) return false;
  const updatedAt = Date.parse(locationUpdatedAt);
  return Number.isFinite(updatedAt) && Date.now() - updatedAt <= LOCATION_FRESHNESS_MS;
}

export function toDashboardUser(user: ApiUser): User {
  return {
    id: user.id,
    name: user.display_name || user.username,
    lastUpdate: user.location_updated_at ?? '',
    status: user.is_active === false ? 'מושבת' : user.is_available === null ? 'זמינות לא ידועה' : user.is_available && isLocationFresh(user.location_updated_at) ? 'זמין' : 'לא זמין',
    event: null,
    info: [roleLabel[user.role], user.phone || user.email].filter(Boolean).join(' · '),
    dotColor: user.is_active !== false && user.is_available === true && isLocationFresh(user.location_updated_at) ? '#22c55e' : 'grey',
    dotType: 'single',
    unread: 0,
  };
}
