import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { AnnouncerProvider, useAnnouncement } from './Announcer';

/** Alerts `message` while it is set, as a view's derived error does. */
function Alerting({ message }: { message?: string }) {
  useAnnouncement(message, 'assertive');
  return null;
}

const alertText = () => screen.getByRole('alert').textContent;

afterEach(cleanup);

describe('useAnnouncement', () => {
  it('clears the alert once its message goes away', async () => {
    const { rerender } = render(
      <AnnouncerProvider>
        <Alerting message="Forbidden" />
      </AnnouncerProvider>
    );
    await waitFor(() => expect(alertText()).toBe('Forbidden'));

    rerender(
      <AnnouncerProvider>
        <Alerting />
      </AnnouncerProvider>
    );
    expect(alertText()).toBe('');
  });

  it('keeps a newer alert from somewhere else', async () => {
    const view = (first?: string, second?: string) => (
      <AnnouncerProvider>
        <Alerting message={first} />
        <Alerting message={second} />
      </AnnouncerProvider>
    );
    const { rerender } = render(view('Forbidden'));
    await waitFor(() => expect(alertText()).toBe('Forbidden'));
    rerender(view('Forbidden', 'Could not send message to chat.'));
    await waitFor(() =>
      expect(alertText()).toBe('Could not send message to chat.')
    );

    rerender(view(undefined, 'Could not send message to chat.'));
    expect(alertText()).toBe('Could not send message to chat.');
  });
});
