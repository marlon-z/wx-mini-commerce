'use strict'
const {dev}=require('./cloud-target').target()
module.exports=dev?{supported:()=>false,adSupported:()=>false}:require('./commerce-sdk/cashier')
