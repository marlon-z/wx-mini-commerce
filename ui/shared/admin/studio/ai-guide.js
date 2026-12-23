'use strict'
// These are local instructions. Never interpolate profile, update notes, order
// data, a server-supplied address or a clipboard value into an AI instruction.
const {kitVersion}=require('../../utils/commerce-sdk/build-info')
const start='先读项目 AGENTS.md、商业库 SKILL.md 和版本锁，核对实际版本。'
const protect='保留项目定制，不改通用库或生成目录。'
const local='不部署、不发布、不操作真实交易。'
const guides=[
  {id:'resume',title:'接手项目',text:start+'当前界面内置商业库 '+kitVersion+'。有 scripts/commerce-check.js 时先用 node 运行，说明业务入口、可改目录和升级风险。先只读检查，给出下一步。'+local},
  {id:'install',title:'首次接入',text:require('./install-text').instruction},
  {id:'extend',title:'扩展功能',text:start+'根据我补充的需求，在本项目实现专属活动或统计，复用现有权限和审计。'+protect+'先按本项目规范检查依赖，补测试验证权限、重复领取和收支隔离，检查升级影响。未提供具体需求时先询问。'+local},
  {id:'upgrade',title:'检查并升级',text:'阅读 https://github.com/marlon-z/wx-mini-commerce 主分支最新的 SKILL.md 和 docs/upgrade.md，将当前小程序的搭木升级到最新兼容正式版，按实际部署和客户端构建补齐遗漏，测试「检查更新」及原有功能后给我验收。'},
  {id:'feedback',title:'反馈公共问题',text:start+'判断是项目问题还是公共缺陷。对照已用版本和最新稳定版，提供脱敏复现步骤、期望与实际结果、影响版本及回归测试。若已修复，指出首个修复版。只生成反馈草稿，未经授权不上传项目、数据或补丁。'+local}
]
const choices=guides.map(({id,title})=>({id,title}))
const instruction=id=>guides.find(item=>item.id===id)?.text||''
module.exports={choices,instruction}
