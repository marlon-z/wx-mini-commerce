'use strict'

// actor is resolved by the host for this invocation. A profile returned to a
// client is only a presentation hint, never an input to this policy.
function permissionsFor(actor, writable, routes) {
  const role = actor.role
  const exportAllowed = role === 'owner' || (role === 'finance' && actor.exportAllowed === true)
  const permissions = []
  for (const [action, route] of routes) {
    if (!route.roles.includes(role) || (route.write && writable !== true)) continue
    if (action === 'finance.export' && !exportAllowed) continue
    permissions.push(action)
  }
  return { permissions, exportAllowed }
}

module.exports = { permissionsFor }
