'use strict'

// A bounded owner request goes to a single GitHub workflow. Never follow a
// redirect with the authorization header. Do not echo the response or inputs.
function dispatcher(env=process.env,send=globalThis.fetch){
  const {COMMERCE_CI_ENABLED: enabled, COMMERCE_GITHUB_REPO: repo,
    COMMERCE_GITHUB_REF: ref, COMMERCE_GITHUB_TOKEN: token}=env
  if(enabled!=='on'||typeof send!=='function'||!repo||!ref||
     !/^[a-zA-Z0-9][\w.-]{0,99}\/[a-zA-Z0-9][\w.-]{0,99}$/.test(repo)||
     !/^[a-zA-Z0-9][\w.-]{0,99}$/.test(ref)||ref.includes('..')||
     typeof token!=='string'||!token||/\s/.test(token))return null
  return async ({id,operation,scope,base,baseHash,target})=>{
    const response=await send('https://api.github.com/repos/'+repo+'/actions/workflows/commerce-upgrade.yml/dispatches',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(6000),
      headers:{Accept:'application/vnd.github+json','Content-Type':'application/json',
        'User-Agent':'wx-mini-commerce','X-GitHub-Api-Version':'2022-11-28',Authorization:'Bearer '+token},
      body:JSON.stringify({ref,inputs:{id,operation,scope,base,baseHash,target:target||''}})
    })
    if(response.status!==204&&response.status!==200)throw Error('Dispatch unconfirmed')
  }
}

module.exports={dispatcher}
