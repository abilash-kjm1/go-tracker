/**
 * Notifications put up by the page itself, in the same words and under the same
 * tags as the server's. For news the open app comes across first, and for a
 * rider whose server never took the alert.
 */
export async function notify(n: {
  title: string;
  body: string;
  tag: string;
  url: string;
  icon?: string;
  /** The tag of the one this makes out of date. */
  replaces?: string;
}) {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  try {
    const registration = await navigator.serviceWorker?.getRegistration();
    await registration?.showNotification(n.title, {
      body: n.body,
      tag: n.tag,
      renotify: true,
      icon: n.icon ?? '/icons/icon-192.png?v=2',
      badge: '/icons/icon-192.png?v=2',
      data: { url: n.url },
    } as NotificationOptions);
    if (n.replaces) await putAway(n.replaces);
  } catch {
    // The pop-up is up regardless.
  }
}

/** Takes a notification down once the rider has answered it on the app. */
export async function putAway(tag: string) {
  try {
    const registration = await navigator.serviceWorker?.getRegistration();
    for (const shown of (await registration?.getNotifications({ tag })) ?? []) shown.close();
  } catch {
    // Left in the tray, which does no harm.
  }
}
