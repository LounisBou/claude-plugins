// hooks/measure.ts
// A surface module that draws nothing: the host lays its region out as tall as the card it stands beside (window.ts),
// and it tells the hooks module that height.
import type { ClientSurface } from './host.ts'

export default function Measure(props: { readonly id: string }, surface: ClientSurface) {
  if (surface.rows > 0) surface.post({ id: props.id, rows: surface.rows })
  return surface.elements.Box({ children: [] })
}
