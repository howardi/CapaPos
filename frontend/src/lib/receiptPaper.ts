/**
 * The A4 paper ramp, quoted in points because points is the unit a print dialog speaks and the unit a
 * printed receipt gets checked against. React inline numbers are CSS px and 1pt is 4/3px, so every size
 * on the paper comes out of `pointsToPx` instead of a hand-typed px value nobody can tie back to a band.
 *
 * Thermal 58mm/80mm deliberately keeps its own ramp and never imports from here: a 58mm roll carries a
 * fixed number of characters per line, so widening its type re-wraps every receipt already in the field.
 */

const PX_PER_PT = 4 / 3;

/** What each A4 line must land on, at the till's Normal font scale. */
export const A4_POINTS = {
  store_name: 17,
  heading: 13,
  body: 10,
  total: 12,
  small_print: 8.5,
} as const;

/**
 * Points to the CSS px React writes into a style. Rounded *up* to the hundredth, because every one of
 * these bands is a readability floor and 13.33px would print a hair under a 10pt promise.
 */
export function pointsToPx(points: number): number {
  return Math.ceil(points * PX_PER_PT * 100) / 100;
}

/** The A4 body size at Normal — the value `BASE_FONT.invoice_a4` is set from. */
export const A4_BODY_PX = pointsToPx(A4_POINTS.body);

/**
 * One band from the ramp, moved by however far the till's font scale has carried the body. Scaling off
 * the body rather than adding a fixed offset is what keeps the store name a store name in Compact, and
 * keeps the whole receipt in step instead of one line frozen at the Normal bands.
 */
export function a4Px(points: number, bodyPx: number): number {
  return Math.ceil(pointsToPx(points) * (bodyPx / A4_BODY_PX) * 100) / 100;
}

/**
 * The room a drawn mark gets above the customer's rule. It is also the height the mark has always
 * printed at, so both signature rules can sit the same distance below their pads; shrinking it would
 * shrink the customer's signature, and growing it would grow the page.
 */
export const SIGNATURE_MARK_PX = 52;
