/**
 * A device is shown as "brand model" wherever the till names it, but stock sheets and hand-entered
 * rows routinely carry the brand inside the model already — "Samsung" + "Galaxy S22 Ultra 256GB"
 * prints as "Samsung Samsung Galaxy S22 Ultra 256GB" on a customer's receipt. Every place that
 * builds one of these labels goes through here so the doubling is decided in one spot.
 */
export function joinBrandModel(brand?: string | null, model?: string | null): string {
  const left = (brand ?? '').trim();
  const right = (model ?? '').trim();
  if (!left) return right;
  if (!right) return left;
  return modelCarriesBrand(right, left) ? right : `${left} ${right}`;
}

/**
 * The brand has to end at a word edge to count as carried: "Tecno" inside "Techno Cam Y18" is a
 * different word, and dropping the brand there would silently rename the product.
 */
function modelCarriesBrand(model: string, brand: string): boolean {
  if (model.length < brand.length) return false;
  if (model.slice(0, brand.length).toLowerCase() !== brand.toLowerCase()) return false;
  const boundary = model[brand.length];
  return boundary === undefined || /[\s\-–—/&,(]/.test(boundary);
}

/**
 * Sale lines keep the name they were rung up with, so receipts printed before the fix still carry the
 * doubled brand. Only a repeat at the head of the name is collapsed, which is where a brand prefix
 * duplication can come from; "2Go 2Go Power Bank" becomes "2Go Power Bank", and a name that merely
 * mentions itself later — "Mikano Oven Mikano 30L" — is left alone.
 */
export function collapseRepeatedBrand(name?: string | null): string {
  const text = (name ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const words = text.split(' ');
  const lower = words.map((word) => word.toLowerCase());
  for (let size = 1; size <= 3 && size * 2 <= words.length; size += 1) {
    const head = lower.slice(0, size).join(' ');
    const next = lower.slice(size, size * 2).join(' ');
    if (head === next) return words.slice(size).join(' ');
  }
  return text;
}
