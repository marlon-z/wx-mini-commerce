const cmTheme = require('../theme')
const scope='live'
const note='仅导出所选期间的脱敏明细。发送前请确认接收人有权查看，临时文件将在发送结束后清理。'
const caption='导出当前明细'
async function show({filePath,content,valid}){
  if(!wx.shareFileMessage)throw Error('当前微信不支持发送文件')
  const count=content.split('\r\n').length-1
  return new Promise((resolve,reject)=>wx.showModal({
    title:'发送脱敏明细？',
    content:'共 '+count+' 条。只发送给有权查看的接收人，已发送的副本不会随本机临时文件一起删除。',
    confirmText:'选择接收人',confirmColor:cmTheme.primary,
    success(r){
      if(!r.confirm)return resolve(false)
      if(!valid())return reject(Error('导出已过期，请重新生成'))
      try{
        wx.shareFileMessage({filePath,fileName:'收支明细.csv',success(){resolve(true)},fail(e){
          if(/cancel/i.test(e.errMsg))resolve(false)
          else reject(Error('文件发送失败'))
        }})
      }catch(_){reject(Error('文件发送失败'))}
    },fail(){reject(Error('未能确认发送'))}
  }))
}
module.exports={scope,note,caption,show}
