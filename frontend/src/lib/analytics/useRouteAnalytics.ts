/**
 * MAGIDA — Route Analytics Hook
 *
 * Fires SCREEN_VIEWED on every meaningful route change.
 * Tracks: screen name, previous screen, navigation method, time spent on previous screen.
 *
 * Also increments the session's screen_count on each navigation.
 */

import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { track } from '../telemetry';
import { MagidaEvent, routeToScreen } from './events';
import { incrementScreenCount } from '../sessionTracker';

export function useRouteAnalytics() {
  const location = useLocation();
  const prevScreen = useRef<string | null>(null);
  const screenEnteredAt = useRef<number>(Date.now());

  useEffect(() => {
    const currentScreen = routeToScreen(location.pathname);

    // Measure time on previous screen
    const now = Date.now();
    const durationOnPrevious = now - screenEnteredAt.current;

    // Fire event (non-blocking)
    track(MagidaEvent.SCREEN_VIEWED, {
      screen: currentScreen,
      previous_screen: prevScreen.current ?? 'none',
      navigation_method: 'route_change',
      duration_on_previous_screen_ms: prevScreen.current ? durationOnPrevious : 0,
      pathname: location.pathname,
    }).catch(() => {});

    // Increment session screen counter
    incrementScreenCount().catch(() => {});

    // Update refs for next navigation
    prevScreen.current = currentScreen;
    screenEnteredAt.current = now;
  }, [location.pathname]);
}
