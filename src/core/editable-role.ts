// Treat every ASCII-whitespace-delimited textbox role as potentially editable,
// including fallback roles: privacy takes precedence over role resolution.
export function hasTextboxRole(el: Element): boolean {
  return /(?:^|[\t\n\f\r ])textbox(?=$|[\t\n\f\r ])/i.test(el.getAttribute('role') ?? '');
}
