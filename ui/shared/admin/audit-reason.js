// 仅在需要写审计的表单里调用。操作名取自固定文案，不能带账号、订单或用户内容。
function auditReason(value,operation) {
  const note=(value||'').replace(/[\x00-\x1f\x7f]+/g,' ').trim()
  if(!note)return operation
  // 兼容云端至少两个字符的校验，单字备注也保留。
  return note.length===1?operation+' · '+note:note
}
module.exports=auditReason
