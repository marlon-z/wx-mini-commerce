module.exports = {
  login: () => new Promise((resolve, reject) => wx.login({success:resolve, fail:reject})),
  supported: () => typeof wx.requestVirtualPayment === 'function',
  adSupported: () => typeof wx.createRewardedVideoAd === 'function',
  open: options => wx.requestVirtualPayment(options)
}
