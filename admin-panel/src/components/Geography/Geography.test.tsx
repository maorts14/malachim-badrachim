import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { rescueApi, type ApiUser } from '../../services/api';
import Geography from './Geography';

vi.mock('../Map/Map', () => ({
  default: ({ markers }: { markers: { label: string }[] }) =>
    <div>{markers.map(marker => <span key={marker.label}>{marker.label}</span>)}</div>,
}));
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('renders only the server-filtered map users', async () => {
  const user = (id: number, is_active: boolean): ApiUser => ({
    id, user_id: id, username: `person-${id}`, display_name: '', email: '', phone: '', role: 'user',
    latitude: 32, longitude: 34, location_updated_at: null, is_available: true, is_active,
  });
  vi.spyOn(rescueApi, 'listMapAlerts').mockResolvedValue([]);
  vi.spyOn(rescueApi, 'listMapUsers').mockResolvedValue([user(1, true)]);
  render(<Geography />);
  expect(await screen.findByText('person-1')).toBeTruthy();
  expect(screen.queryByText('person-2')).toBeNull();
});
