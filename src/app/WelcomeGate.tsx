import { useState } from 'react';
import { Navigate } from 'react-router-dom';
import { useAppSettings } from './AppSettingsProvider';

export function WelcomeGate({ children }: { children: React.ReactNode }) {
  const { onboarded } = useAppSettings();
  // Just set up here: straight to the first entry, as an empty Dashboard has
  // nothing to show yet. Already set up: the Dashboard.
  const [alreadySetUp] = useState(onboarded);
  if (onboarded) return <Navigate to={alreadySetUp ? '/dashboard' : '/add'} replace />;
  // No book on this device (new, reset, or its data cleared): it isn't a
  // returning one any more, so the landing page shows again instead of
  // sending it on to the app and back here.
  try {
    localStorage.removeItem('copper-returning');
  } catch {
    /* storage blocked: nothing was remembered either */
  }
  return <>{children}</>;
}
