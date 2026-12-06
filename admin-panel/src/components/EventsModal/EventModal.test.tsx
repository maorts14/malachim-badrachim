import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { rescueApi } from '../../services/api';
import EventsModal from './EventModal';

vi.mock('../Map/Map', () => ({
  default: ({ onSelect }: { onSelect: (lat: number, lng: number) => void }) =>
    <button type="button" onClick={() => onSelect(32.1, 34.8)}>Select location</button>,
}));

afterEach(() => { cleanup(); vi.restoreAllMocks(); sessionStorage.clear(); });

it('requires explicit valid coordinates and sends a selected location', async () => {
  const create = vi.spyOn(rescueApi, 'createAlert').mockRejectedValue(new Error('test failure'));
  render(<EventsModal open onClose={() => {}} />);
  fireEvent.change(screen.getByLabelText('כותרת האירוע'), { target: { value: 'QA incident' } });
  const latitude = screen.getByLabelText('קו רוחב') as HTMLInputElement;
  const longitude = screen.getByLabelText('קו אורך') as HTMLInputElement;
  expect(latitude.value).toBe('');
  expect(longitude.value).toBe('');
  fireEvent.click(screen.getByRole('button', { name: 'צור אירוע' }));
  expect(create).not.toHaveBeenCalled();
  fireEvent.change(latitude, { target: { value: '91' } });
  fireEvent.change(longitude, { target: { value: '34' } });
  fireEvent.click(screen.getByRole('button', { name: 'צור אירוע' }));
  expect(create).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Select location' }));
  fireEvent.click(screen.getByRole('button', { name: 'צור אירוע' }));
  await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ latitude: 32.1, longitude: 34.8 }), expect.any(String)));
  expect((await screen.findByRole('alert')).textContent).toContain('לא ניתן לאשר');
});

it('reuses the request key after a lost response and changes it when the draft changes', async () => {
  const create = vi.spyOn(rescueApi, 'createAlert').mockRejectedValue(new TypeError('network failed'));
  render(<EventsModal open onClose={() => {}} />);
  fireEvent.change(screen.getByLabelText('כותרת האירוע'), { target: { value: 'QA incident' } });
  fireEvent.click(screen.getByRole('button', { name: 'Select location' }));
  fireEvent.click(screen.getByRole('button', { name: 'צור אירוע' }));
  await screen.findByRole('alert');
  const firstKey = create.mock.calls[0][1];
  fireEvent.click(screen.getByRole('button', { name: 'צור אירוע' }));
  await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
  expect(create.mock.calls[1][1]).toBe(firstKey);
  await waitFor(() => expect((screen.getByRole('button', { name: 'צור אירוע' }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.change(screen.getByLabelText('כותרת האירוע'), { target: { value: 'Different incident' } });
  fireEvent.click(screen.getByRole('button', { name: 'צור אירוע' }));
  await waitFor(() => expect(create).toHaveBeenCalledTimes(3));
  expect(create.mock.calls[2][1]).not.toBe(firstKey);
});
