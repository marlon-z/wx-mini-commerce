'use strict'
// wx-server-sdk reads process.env, where SCF can retain the previous caller's
// WX_* values. Only the second handler argument belongs to this invocation.
// Never substitute event.userInfo, a request payload, or a cached identity.
function invocation(cloud, runtime, target) {
  // Only unbundled local handlers have no pinned CloudBase environment.
  if(runtime===undefined && !target.envId && !process.env.SCF_NAMESPACE) return cloud.getWXContext()
  let env=runtime?.environment
  if(typeof env==='string') {
    try { env=JSON.parse(env) } catch (_) { return {} }
  }
  if(!env || typeof env!=='object' || Array.isArray(env))return {}
  const {TCB_SOURCE,WX_SOURCE,WX_OPENID,WX_APPID,TCB_ENV,SCF_NAMESPACE}=env
  if((TCB_SOURCE && WX_SOURCE && TCB_SOURCE!==WX_SOURCE) ||
     (target.envId && (TCB_ENV||SCF_NAMESPACE)!==target.envId))return {}
  const SOURCE=TCB_SOURCE||WX_SOURCE
  // Preserve the sender for callback validation, but never treat it as a
  // logged-in buyer. Timer authorization also checks its own SCF metadata.
  if(!['wx_client','wx_devtools','wx_localdebug'].includes(SOURCE)) {
    return {SOURCE,APPID:WX_APPID,ENV:TCB_ENV,sender:WX_OPENID}
  }
  if(typeof WX_OPENID!=='string' || !WX_OPENID || WX_APPID!==target.appid)return {}
  const sdk=cloud.getWXContext()
  if(sdk.OPENID!==WX_OPENID || sdk.APPID!==WX_APPID || sdk.SOURCE!==SOURCE ||
     (sdk.ENV && sdk.ENV!==TCB_ENV))return {}
  return {SOURCE,OPENID:WX_OPENID,APPID:WX_APPID,ENV:TCB_ENV}
}

function isTimer(event, source, runtime, target, triggerName) {
  if (event.Type !== 'Timer' || event.TriggerName !== triggerName ||
      Object.hasOwn(event, 'action') || Object.hasOwn(event, 'Event')) return false
  // A warm SCF worker may retain the previous invocation's WeChat source
  // in process.env. Prefer the per-invocation context from the runtime.
  // Never take the trigger source or runtime context from the event body.
  const client = /wx_client|wx_devtools|wx_localdebug/
  let env
  if (runtime && runtime.environment) {
    try {
      env = typeof runtime.environment === 'string' ? JSON.parse(runtime.environment) : runtime.environment
    } catch (_) { return false }
  } else if (runtime && typeof runtime.environ === 'string') {
    // Legacy SCF serializes environment entries as semicolon-delimited pairs.
    env = {}
    for (const pair of runtime.environ.split(';')) {
      const field = /^(TRIGGER_SRC|TCB_SOURCE|WX_SOURCE|TCB_ENV|SCF_NAMESPACE)=(.*)$/.exec(pair)
      if (field) env[field[1]] = field[2]
    }
  }
  if (env && (env.TRIGGER_SRC || env.TCB_SOURCE || env.WX_SOURCE)) {
    if (client.test(env.TCB_SOURCE) || client.test(env.WX_SOURCE) ||
        (env.TCB_SOURCE && env.WX_SOURCE && env.TCB_SOURCE !== env.WX_SOURCE) ||
        (target.envId && (env.TCB_ENV || env.SCF_NAMESPACE) && (env.TCB_ENV || env.SCF_NAMESPACE) !== target.envId)) return false
    return env.TRIGGER_SRC === 'timer' || env.TCB_SOURCE === 'wx_trigger' || env.WX_SOURCE === 'wx_trigger'
  }
  if (runtime != null || target.envId || process.env.SCF_NAMESPACE) return false
  return !client.test(source) && (process.env.TRIGGER_SRC === 'timer' || source === 'wx_trigger')
}

module.exports={invocation,isTimer}
