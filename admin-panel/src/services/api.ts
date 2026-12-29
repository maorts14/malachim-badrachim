const baseUrl = (import.meta.env.VITE_API_BASE_URL ?? '/api').replace(/\/$/, '');

export type AlertStatus =
  | 'OPEN'
  | 'DISPATCHED'
  | 'ACCEPTED'
  | 'IN_PROGRESS'
  | 'RESOLVED'
  | 'CANCELLED';

export interface AlertAssignment {
  user_id: number;
  username: string;
  status: 'PENDING' | 'ACCEPTED' | 'DECLINED' | 'ARRIVED';
  dispatched_at: string;
  responded_at: string | null;
}

export interface ApiAlert {
  id: number;
  title: string;
  description: string;
  address?: string;
  latitude: number;
  longitude: number;
  status: AlertStatus;
  priority: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  created_at: string;
  updated_at: string;
  assignments: AlertAssignment[];
  idempotent_replay?: boolean;
}

export interface GeocodingResult {
  id?: string;
  label: string;
  local_label?: string;
  latitude?: number;
  longitude?: number;
}

export interface ReverseGeocodingResult { label: string; distance_metres: number; }

export interface ApiUser {
  /** Profile primary key, used for profile/map presentation. */
  id: number;
  /** Django account primary key, required by POST /alerts/{id}/dispatch/. */
  user_id: number;
  username: string;
  email: string;
  display_name: string;
  phone: string;
  role: 'manager' | 'emergency_dispatcher' | 'user';
  latitude: number | null;
  longitude: number | null;
  location_updated_at: string | null;
  is_available: boolean | null;
  is_active?: boolean;
}

export interface DispatchCandidate extends ApiUser {
  distance_km: number;
}

export interface DispatchCandidatePage {
  count: number;
  page: number;
  page_size: number;
  results: DispatchCandidate[];
}

export interface ApiMessage {
  id: number;
  sender: { id: number; username: string; email: string; role: string | null };
  alert: number | null;
  group: number | null;
  title: string;
  text: string;
  latitude: number | null;
  longitude: number | null;
  timestamp: string;
}

export interface ApiGroup {
  id: number;
  name: string;
  members: number[];
}

export interface PttRoomCredentials {
  url: string;
  room: string;
  token: string;
}

export interface RealtimeMessageEvent {
  type: 'message.created';
  message: ApiMessage;
}

export interface SessionUser {
  id: number;
  username: string;
  email: string;
  name: string;
  role: string | null;
  is_staff: boolean;
}

export interface SessionResponse {
  authenticated: boolean;
  user: SessionUser | null;
}

export class ApiError extends Error {
  readonly status: number;
  readonly fieldErrors: Record<string, string[]>;

  constructor(message: string, status: number, fieldErrors: Record<string, string[]> = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.fieldErrors = fieldErrors;
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

async function errorDetails(response: Response): Promise<{ message: string; fieldErrors: Record<string, string[]> }> {
  const body = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (body?.detail && typeof body.detail === 'string') return { message: body.detail, fieldErrors: {} };
  if (body?.error && typeof body.error === 'string') return { message: body.error, fieldErrors: {} };
  const fieldErrors = Object.fromEntries(Object.entries(body ?? {}).flatMap(([field, value]) => {
    if (typeof value === 'string') return [[field, [value]]];
    if (Array.isArray(value) && value.every((message) => typeof message === 'string')) return [[field, value]];
    return [];
  })) as Record<string, string[]>;
  if (Object.keys(fieldErrors).length > 0) return { message: 'יש לתקן את השדות המסומנים.', fieldErrors };
  return { message: `Request failed (${response.status})`, fieldErrors: {} };
}

let pendingSessionCheck: Promise<void> | null = null;

function checkExpiredSession(): Promise<void> {
  if (!pendingSessionCheck) {
    pendingSessionCheck = fetch(`${baseUrl}/auth/session/`, { credentials: 'include' })
      .then(async (response) => {
        if (!response.ok) return;
        const session = await response.json() as SessionResponse;
        if (!session.authenticated) window.dispatchEvent(new Event('rescue-session-expired'));
      })
      .catch(() => {})
      .finally(() => { pendingSessionCheck = null; });
  }
  return pendingSessionCheck;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method ?? 'GET').toUpperCase();
  const csrfToken = document.cookie.split('; ').find((item) => item.startsWith('csrftoken='))?.split('=')[1];

  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    credentials: 'include',
    headers: {
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(method === 'GET' || method === 'HEAD' || !csrfToken ? {} : { 'X-CSRFToken': decodeURIComponent(csrfToken) }),
      ...init.headers,
    },
  });
  if (!response.ok) {
    if ((response.status === 401 || response.status === 403) && !path.startsWith('/auth/')) {
      void checkExpiredSession();
    }
    const details = await errorDetails(response);
    throw new ApiError(details.message, response.status, details.fieldErrors);
  }
  return response.status === 204 ? (undefined as T) : (response.json() as Promise<T>);
}

async function listAlerts(): Promise<ApiAlert[]> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 20000);
  try {
    return await request<ApiAlert[]>('/alerts/', { signal: controller.signal });
  } catch (error) {
    if (controller.signal.aborted) throw new Error('טעינת האירועים ארכה זמן רב מדי. יש לנסות שוב.', { cause: error });
    throw error;
  } finally {
    window.clearTimeout(timer);
  }
}

export const rescueApi = {
  getSession: () => request<SessionResponse>('/auth/session/'),
  login: (username: string, password: string) =>
    request<SessionResponse>('/auth/session/login/', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
  logout: () => request<void>('/auth/session/logout/', { method: 'POST' }),
  listAlerts,
  listUsers: () => request<ApiUser[]>('/user/'),
  listMapAlerts: () => request<ApiAlert[]>('/alerts/map/'),
  listMapUsers: () => request<ApiUser[]>('/user/map/'),
  listDispatchCandidates: (alertId: number, filters: {
    search: string;
    availableOnly: boolean;
    radiusKm: string;
    locationMaxAgeMinutes: string;
    page: number;
    pageSize: number;
  }) => {
    const params = new URLSearchParams({
      search: filters.search,
      available_only: String(filters.availableOnly),
      page: String(filters.page),
      page_size: String(filters.pageSize),
    });
    if (filters.radiusKm) params.set('radius_km', filters.radiusKm);
    if (filters.locationMaxAgeMinutes) {
      params.set('location_max_age_seconds', String(Number(filters.locationMaxAgeMinutes) * 60));
    }
    return request<DispatchCandidatePage>(`/alerts/${alertId}/dispatch-candidates/?${params}`);
  },
  updateUserRole: (profileId: number, role: ApiUser['role']) =>
    request<ApiUser>(`/user/${profileId}/`, { method: 'PATCH', body: JSON.stringify({ role }) }),
  setUserActive: (profileId: number, is_active: boolean) =>
    request<ApiUser>(`/user/${profileId}/account-status/`, { method: 'POST', body: JSON.stringify({ is_active }) }),
  createAccount: (payload: { email: string; password: string; display_name: string; role: ApiUser['role'] }) =>
    request<ApiUser>('/user/accounts/', { method: 'POST', body: JSON.stringify(payload) }),
  createAlert: (payload: Pick<ApiAlert, 'title' | 'description' | 'address' | 'latitude' | 'longitude' | 'priority'>, requestId: string) =>
    request<ApiAlert>('/alerts/', { method: 'POST', headers: { 'Idempotency-Key': requestId }, body: JSON.stringify(payload) }),
  searchAddress: (query: string, sessionToken: string) => request<{ results: GeocodingResult[] }>(`/alerts/geocode/?${new URLSearchParams({ query, session_token: sessionToken })}`),
  retrieveAddress: (mapboxId: string, sessionToken: string) => request<{ result: Required<GeocodingResult> }>(`/alerts/geocode/?${new URLSearchParams({ mapbox_id: mapboxId, session_token: sessionToken })}`),
  reverseAddress: (latitude: number, longitude: number) => request<{ result: ReverseGeocodingResult | null }>(`/alerts/geocode/?${new URLSearchParams({ latitude: String(latitude), longitude: String(longitude) })}`),
  updateAlert: (id: number, payload: Partial<ApiAlert>) =>
    request<ApiAlert>(`/alerts/${id}/`, { method: 'PATCH', body: JSON.stringify(payload) }),
  dispatchAlert: (id: number, userIds: number[], requestId: string) =>
    request<ApiAlert>(`/alerts/${id}/dispatch/`, { method: 'POST', headers: { 'Idempotency-Key': requestId }, body: JSON.stringify({ user_ids: userIds }) }),
  remindPending: (id: number) => request<{ pending_count: number }>(`/alerts/${id}/remind-pending/`, { method: 'POST' }),
  listMessages: (alertId: number) => request<ApiMessage[]>(`/message/?alert=${alertId}`),
  createAlertMessage: (alertId: number, text: string, clientMessageId: string) =>
    request<ApiMessage>('/message/', {
      method: 'POST',
      body: JSON.stringify({ alert: alertId, title: 'Dispatcher update', text, client_message_id: clientMessageId }),
    }),
  listGroups: () => request<ApiGroup[]>('/group/'),
  createGroup: (payload: Pick<ApiGroup, 'name' | 'members'>) =>
    request<ApiGroup>('/group/', { method: 'POST', body: JSON.stringify(payload) }),
  updateGroup: (id: number, payload: Partial<Pick<ApiGroup, 'name' | 'members'>> & { expected?: Pick<ApiGroup, 'name' | 'members'> }) =>
    request<ApiGroup>(`/group/${id}/`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteGroup: (id: number) => request<void>(`/group/${id}/`, { method: 'DELETE' }),
  getPttRoomCredentials: (groupId: number) =>
    request<PttRoomCredentials>(`/group/${groupId}/ptt-token/`, { method: 'POST' }),
};

/**
 * The browser attaches the Django session cookie to the same-origin socket.
 */
export async function openMessageSocket(
  onEvent: (event: RealtimeMessageEvent) => void,
): Promise<WebSocket> {
  const apiUrl = new URL(baseUrl, window.location.origin);
  const protocol = apiUrl.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = new WebSocket(`${protocol}//${apiUrl.host}/ws/messages/`);
  socket.addEventListener('message', (messageEvent) => {
    try {
      const event = JSON.parse(messageEvent.data) as RealtimeMessageEvent;
      if (event.type === 'message.created' && event.message) onEvent(event);
    } catch {
      // A malformed server event must not take down the dispatcher screen.
    }
  });
  return socket;
}
