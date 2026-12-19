const labels = {
  payment:'支付服务', order:'订单服务', member:'会员服务',
  admin:'管理服务'
}

// Older responses have only combined functions. Do not infer deployments of
// individual services from those fields or from a local application version.
function serviceVersions(records) {
  const rows = Array.isArray(records) ? records : []
  return Object.keys(labels).map(id => {
    const row = rows.find(x => x && x.id === id && x.at > 0 && x.version)
    return {id,label:labels[id],version:row ? row.version : '',at:row ? row.at : 0,
      modules:row && Array.isArray(row.modules) ? row.modules : []}
  })
}

module.exports = { serviceVersions }
