'use strict'
// Static build input. Only the host's own build may opt into its CloudBase
// environment. Never take an environment or a function name from launch data.
module.exports=Object.freeze({mode:'offline',env:'',cloudName:'commerce'})
