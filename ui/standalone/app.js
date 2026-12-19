'use strict'
const {initialize}=require('./utils/cloud-target')
const {isTimelineScene}=require('./utils/timeline')
App({
  onLaunch(entry){
    if(!isTimelineScene(entry))initialize()
  }
})
