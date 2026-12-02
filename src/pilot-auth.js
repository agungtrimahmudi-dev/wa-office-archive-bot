// Baileys 6.7.24 socket handshake selects login by creds.me, not registered.
export function hasLoginIdentity(state) {
 return typeof state?.creds?.me?.id === 'string' && state.creds.me.id.length > 0;
}
