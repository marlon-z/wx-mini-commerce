'use strict'

// Runtime evidence is deliberately independent of GitHub and the update plan.
// One entry per compatible release, in order. Stop at the first unmet change.
const steps=Object.freeze([
  ['2.0.0','both'],
  ['2.0.1','client'],
  ['2.0.2','both'],
  ['2.0.3','cloud'],
  ['2.0.4','both']
].map(Object.freeze))

const valid=v=>typeof v==='string'&&/^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/.test(v)
function measure(client,server,history=steps){
  const view={state:'unknown',effective:'',client:valid(client)?client:'',server:valid(server)?server:'',
    needsClient:false,needsCloud:false}
  const c=history.findIndex(([v])=>v===view.client)
  const s=history.findIndex(([v])=>v===view.server)
  if(c<0||s<0)return view
  const last=Math.max(c,s)
  for(let i=Math.min(c,s)+1;i<=last;i++){
    const [,side]=history[i]
    if(i>c&&side!=='cloud'||i>s&&side!=='client'){
      return {...view,state:'pending',effective:history[i-1][0],needsClient:i>c,needsCloud:i>s}
    }
  }
  return {...view,state:'active',effective:history[last][0]}
}
function runtimeEdition(pin,client){
  const known=pin&&pin.channel!=='development'&&typeof pin.sha256==='string'&&/^[a-f0-9]{64}$/.test(pin.sha256)&&
    (pin.commit===undefined||typeof pin.commit==='string'&&/^[a-f0-9]{40}$/.test(pin.commit))
  return measure(client,known?pin.version:'')
}
module.exports={runtimeEdition,steps,measure}
