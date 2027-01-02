const COLOR = '#ffffff'

export function roomManifest(roomName: string) {
  return {
    id: '/',
    start_url: '/',
    scope: '/',
    name: roomName,
    short_name: roomName,
    display: 'standalone',
    background_color: COLOR,
    theme_color: COLOR,
    icons: [
      {
        src: '/icon-192.png',
        sizes: '192x192',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: '/icon-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: '/icon-maskable-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      },
    ],
  }
}
