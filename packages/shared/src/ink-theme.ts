import { adjust, isColour, mix } from './custom-theme'
import { colors, darkColors, originalInk, type InkPalette } from './ink'
import { contrastRatio, relativeLuminance } from './palette'

// Use the resolved page colours, including personal and dark-only themes.
// Keep translucent markers bright, even when the equivalent pen needs darkening.
export function inkTheme(paper: string, ink: string, highContrast = false): InkPalette {
  if (!isColour(paper) || !isColour(ink)) return originalInk
  const dark = relativeLuminance(paper) < relativeLuminance(ink)
  const base = dark ? darkColors : colors
  const pens = base.map((colour, i) =>
    i === 0 ? ink : adjust(colour, ink, (c) => contrastRatio(c, paper) >= (highContrast ? 7 : 4.5))
  )
  return {
    paper,
    guides: mix(paper, ink, highContrast ? 0.22 : 0.11),
    pens,
    markers: [ink, ...base.slice(1)]
  }
}
