'use strict'

const isRecord = v => v && typeof v === 'object' && !Array.isArray(v)
const isVersion = v => typeof v === 'string' && v.length <= 48 &&
  /^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(v)
const validTime = (v, now) => Number.isSafeInteger(v) && v > 0 && v <= now

// Accept both the version map and a list for stores that reserve dots in field
// names. Keep versions local to an artifact even when another uses the same module.
function moduleVersions(modules) {
  const rows = Array.isArray(modules) ? modules :
    isRecord(modules) ? Object.entries(modules).map(([id,version]) => ({id,version})) : []
  const seen = new Map()
  for (const row of rows) {
    const id = row?.id
    if (typeof id !== 'string' || id.length > 80 || !/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)*$/.test(id)) continue
    const version = isVersion(row.version) ? row.version : ''
    seen.set(id, seen.has(id) && seen.get(id) !== version ? '' : version)
  }
  return Array.from(seen, ([id,version]) => ({id,version})).filter(x => x.version)
}

// Caller already authenticated. The manifest is read from the application’s
// private release record, never supplied by a client. Times are UTC milliseconds.
function deploymentEvidence({appid,scope,now}, manifest, servicesToRead) {
  const record = appid && scope && manifest?.appid === appid && manifest?.scope === scope ? manifest : {}
  const verified = row => isRecord(row) && validTime(row.verifiedAt, now) &&
    (row.appid === undefined || row.appid === appid) && (row.scope === undefined || row.scope === scope)
  const services = []
  for (const id of servicesToRead) {
    const row = record.services?.[id]
    if (!verified(row) || !isVersion(row.version) || typeof row.sha256 !== 'string' ||
        !/^[0-9a-f]{64}$/i.test(row.sha256)) continue
    services.push({id, version:row.version, at:row.verifiedAt, modules:moduleVersions(row.modules)})
  }
  // Old evidence remains available as such. It cannot certify a split service.
  const functions = ['membership','share','client','rules'].map(id => {
    const row = record[id]
    if (!verified(row) || typeof row.version !== 'string' || !/^[\w.+-]{1,32}$/.test(row.version)) {
      return {id,version:'',at:0}
    }
    return {id,version:row.version,at:row.verifiedAt}
  })
  return { services, functions, admin:services.find(x => x.id === 'admin')?.version || '' }
}

module.exports = { deploymentEvidence }
