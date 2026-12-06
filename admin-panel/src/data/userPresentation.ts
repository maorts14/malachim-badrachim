import type { ApiUser } from '../services/api';
import type { User } from '../types/types';

const roleLabel: Record<ApiUser['role'], string> = {
  manager: 'מנהל',
  emergency_dispatcher: 'מוקדן חירום',
  user: 'מתנדב',
};

export function toDashboardUser(user: ApiUser): User {
  return {
    id: user.id,
    name: user.display_name || user.username,
    lastUpdate: user.location_updated_at ?? '',
    status: user.is_active === false ? 'מושבת' : user.is_available === null ? 'זמינות לא ידועה' : user.is_available ? 'זמין' : 'לא זמין',
    event: null,
    info: [roleLabel[user.role], user.phone || user.email].filter(Boolean).join(' · '),
    dotColor: user.is_active !== false && user.is_available === true ? '#22c55e' : 'grey',
    dotType: 'single',
    unread: 0,
  };
}
