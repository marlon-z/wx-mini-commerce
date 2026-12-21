'use strict'
const {screen,api}=require('./page')
const {viewResources}=require('./resource-view')

Page(screen({
  title:'云资源',permission:'ops.health',revalidate:true,
  data:{resources:null},
  beforeReveal(){ return {resources:null} },
  async load(commit,forced) {
    const sample=(!forced&&api.recentUsage())||await api.call('ops.health')
    commit({resources:viewResources(sample.resources,sample.asOf,sample.unconfigured)})
  }
}))
