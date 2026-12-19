/** The `input` types that are pressed or dragged rather than typed in. */
const PRESSED_INPUTS: ReadonlySet<string> = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

/** Whether an element takes what is typed: a field, a picker, an editor, or a web page in a frame. Not
 * a button or a checkbox, nor a field that is disabled or read-only: a click leaves those focused
 * without anything being typed there. */
export const takesTyping = (element: Element): boolean => {
  if (element instanceof HTMLElement && element.isContentEditable) return true;
  if (element instanceof HTMLInputElement && PRESSED_INPUTS.has(element.type)) return false;
  return element.matches(
    ":is(input, textarea):not(:disabled, [readonly]), select:not(:disabled), iframe, webview",
  );
};
