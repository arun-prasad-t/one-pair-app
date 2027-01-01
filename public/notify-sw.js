// Opens (or focuses) OnePair when a notification is tapped and hands over the screen to show.
self.addEventListener('notificationclick', event => {
  event.notification.close()
  const route = event.notification.data && event.notification.data.route
  event.waitUntil(
    self.clients.matchAll({type: 'window', includeUncontrolled: true}).then(async list => {
      const client = list[0] || (await self.clients.openWindow(self.registration.scope))
      if (!client) return
      if (client.focus) await client.focus().catch(() => {})
      if (route) client.postMessage({openRoute: route})
    })
  )
})
