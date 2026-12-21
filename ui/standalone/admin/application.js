'use strict'
// UI registration is owned by the consuming app. Replace this adapter in the
// host, never edit shared routes, permissions or generated files.
module.exports={
  supportsPermanent:false,
  versionLabels:{client:'微信已发布版本',rules:'业务规则'},
  moduleLabels:{}, auditGroups:{}, searchScopes:[], configPage:'', pinHint:'',
  nav:[], navTargets:()=>({}), memberFallback:()=>'', markers:()=>({}),
  shortcutsAfter:{}, shortcutAliases:{}, overviewPanel:()=>null,
  more:[], settings:[], page:()=>'', extensionPage:()=>'', morePermission:''
}
