const ESCAPES = new Map([
  ['&', '&amp;'],
  ['<', '&lt;'],
  ['>', '&gt;'],
  ['"', '&quot;'],
  // A parser turns a bare carriage return into a line feed
  ['\r', '&#13;'],
])

/** Text safe inside an element or a quoted attribute, without the characters XML cannot hold.
 * @internal */
export const escapeXml = (text: string): string =>
  // oxlint-disable-next-line no-control-regex -- the control characters are what is removed
  text.replaceAll(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '').replaceAll(/[&<>"\r]/g, character => ESCAPES.get(character)!)
