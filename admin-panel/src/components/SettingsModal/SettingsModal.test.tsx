import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import Theme from '../Theme/Theme';
import SettingsModal from './SettingsModal';

afterEach(() => {
  cleanup();
  localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
});

it('saves the theme, syncs the theme button and restores it after remount', () => {
  const onClose = vi.fn();
  const view = render(<><Theme /><SettingsModal open onClose={onClose} /></>);
  fireEvent.change(screen.getByLabelText('עיצוב'), { target: { value: 'dark' } });
  expect(document.documentElement.dataset.theme).toBe('light');
  fireEvent.click(screen.getByRole('button', { name: 'שמור' }));
  expect(onClose).toHaveBeenCalledOnce();
  expect(localStorage.getItem('theme')).toBe('dark');
  expect(document.documentElement.dataset.theme).toBe('dark');
  fireEvent.click(screen.getByRole('button', { name: 'עבור לעיצוב בהיר' }));
  expect(document.documentElement.dataset.theme).toBe('light');
  fireEvent.click(screen.getByRole('button', { name: 'עבור לעיצוב כהה' }));
  view.unmount();
  render(<><Theme /><SettingsModal open onClose={() => {}} /></>);
  expect((screen.getByLabelText('עיצוב') as HTMLSelectElement).value).toBe('dark');
  expect(document.documentElement.dataset.theme).toBe('dark');
});

it('discards unsaved changes and does not offer unsupported controls', () => {
  const view = render(<SettingsModal open onClose={() => {}} />);
  fireEvent.change(screen.getByLabelText('עיצוב'), { target: { value: 'dark' } });
  view.rerender(<SettingsModal open={false} onClose={() => {}} />);
  view.rerender(<SettingsModal open onClose={() => {}} />);
  expect((screen.getByLabelText('עיצוב') as HTMLSelectElement).value).toBe('light');
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(screen.getByText('שינוי שפה והגדרות התראות וצליל אינם זמינים כרגע.')).toBeTruthy();
});
