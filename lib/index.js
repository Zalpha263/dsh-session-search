// dsh-session-search — Host half.
//
// This plugin is UI-only: the whole feature (the header search pill, the
// in-session matching, the highlight and the jump) runs in the Web client
// half (lib/client.js). The Host half exists because a bundle row loads the
// package's main entry as a Cordis plugin; it registers nothing and owns no
// state, so there is nothing to tear down.

/** Bundle row name; kept identical to the package name. */
export const name = 'dsh-session-search'

/** No Host-side behavior, no Host-side service, no remote namespace. */
export function apply() {}
