import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { rescueApi, type ApiUser } from '../../services/api';
import Situation from './Situation';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('shows reported availability and filters exact states', async () => {
  const person = (id: number, name: string, is_available: boolean | null): ApiUser => ({
    id, user_id: id, username: name, display_name: name, email: '', phone: '', role: 'user',
    latitude: 32, longitude: 34, location_updated_at: new Date().toISOString(), is_available,
  });
  vi.spyOn(rescueApi, 'listUsers').mockResolvedValue([
    person(1, 'Available', true), person(2, 'Unavailable', false), person(3, 'Unknown', null),
  ]);
  render(<Situation />);
  const availableRow = (await screen.findByText('Available')).closest('tr')!;
  expect(within(availableRow).getByText('זמין')).toBeTruthy();
  expect(within(availableRow).getByText('מתנדב')).toBeTruthy();
  expect(screen.getByText(/עדכון מיקום אחרון/)).toBeTruthy();
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'זמין' } });
  expect(screen.getByText('Available')).toBeTruthy();
  expect(screen.queryByText('Unavailable')).toBeNull();
  expect(screen.queryByText('Unknown')).toBeNull();
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'לא זמין' } });
  expect(screen.getByText('Unavailable')).toBeTruthy();
  expect(screen.queryByText('Available')).toBeNull();
});
