'use strict'

// Accept the management service's per-request projection only for this build.
// A catalog target or a cached result from a different client is not proof.
const valid=v=>typeof v==='string'&&/^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/.test(v)
function compare(a,b){
  const x=a.split('.'),y=b.split('.')
  return (+x[0]-y[0])||(+x[1]-y[1])||(+x[2]-y[2])
}
// An older server cannot know the next client-only release. Each new UI
// declares its own minimum compatible cloud here, never in request data.
const clientReleases=Object.freeze([
  ['2.0.4','2.0.4']
].map(Object.freeze))
function resolveNewClient(unknown,releases){
  const {client,server}=unknown
  if(!valid(server)||!valid(client)||compare(client,server)<=0||
    compare(server,releases[0][0])<0||!releases.some(([v])=>v===client))return unknown
  let effective=server
  for(const [v,minimum] of releases){
    if(compare(v,client)>0)break
    if(compare(server,minimum)<0)break
    if(compare(v,effective)>0)effective=v
  }
  return {...unknown,effective,state:effective===client?'active':'pending',needsCloud:effective!==client}
}
function resolveEdition(edition,kitVersion){
  const client=valid(kitVersion)?kitVersion:''
  const unknown={state:'unknown',effective:'',client,server:'',needsClient:false,needsCloud:false}
  if(!client||!edition||edition.client!==client||!valid(edition.server))return unknown
  const {server,state,effective,needsClient,needsCloud}=edition
  const direction=compare(client,server)
  const high=direction>0?client:server,low=direction>0?server:client
  if(state==='active'&&effective===high&&needsClient===false&&needsCloud===false ||
      state==='pending'&&direction!==0&&needsClient===(direction<0)&&needsCloud===(direction>0)&&
      (effective===''||valid(effective)&&compare(effective,low)>=0&&compare(effective,high)<0)){
    return {state,effective,client,server,needsClient,needsCloud}
  }
  if(state==='unknown'&&effective===''&&needsClient===false&&needsCloud===false){
    return resolveNewClient({...unknown,server},clientReleases)
  }
  return {...unknown,server}
}
module.exports={resolveEdition,resolveNewClient,clientReleases}
