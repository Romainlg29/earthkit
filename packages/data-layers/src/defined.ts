/**
 * The settings that were given: one passed as undefined (an optional prop left out) must not erase the value held.
 *
 * @internal
 */
export const defined = <Settings extends object>(settings: Settings): Partial<Settings> =>
  Object.fromEntries(Object.entries(settings).filter(([, value]) => value !== undefined)) as Partial<Settings>
