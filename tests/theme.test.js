'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {collect} = require('../tools/client-files')
const {check, checkSource, render} = require('../ui/theme')
const tokens = require('../ui/theme/tokens.json')

test('the dashboard has one palette, shared by native controls, pages and isolated components', () => {
  check()
  const files = collect()
  const read = key => fs.readFileSync(files.get(key), 'utf8')
  for (const [name, value] of Object.entries({
    primary:'#214bc1', header:'#1b419f', income:'#08735d', refund:'#bc243d',
    surface:'#ffffff', page:'#f4f6fa', text:'#151e32'
  })) assert.equal(tokens.colors[name], value)
  const native = require(files.get('admin/theme.js'))
  assert.equal(native.primary, tokens.colors.primary)
  assert.equal(native.danger, tokens.colors.danger)
  assert.match(read('admin/base.wxss'), /@import "\.\.\/templates\/commerce-theme.wxss"/)
  for (const file of ['admin/components/nav/index.wxss', 'components/page-nav/page-nav.wxss']) {
    assert.match(read(file), /@import ".*commerce-component-theme.wxss"/)
  }
  assert.match(read('admin/base.wxss'), /background-color:\s*var\(--cm-primary\)/)
  assert.match(read('admin/base.wxss'), /border-radius:\s*var\(--cm-radius-card\)/)
  const home = read('admin/index.wxss')
  assert.match(home, /\.hero\s*\{[^}]*background:\s*var\(--cm-surface\)/)
  assert.match(home, /\.hero-head\s*\{[^}]*background:\s*var\(--cm-header\)/)
  assert.match(home, /\.metric\.income\s*\{[^}]*color:\s*var\(--cm-income\)/)
  assert.match(home, /\.metric\.returned\s*\{[^}]*color:\s*var\(--cm-refund\)/)
  assert.match(home, /\.lifetime\s*\{[^}]*background:\s*var\(--cm-total-soft\)/)
  assert.match(read('admin/studio/resources.wxss'), /\.quota-ring\.near\s*\{[^}]*var\(--cm-meter-near\)/)
  assert.match(read('templates/membership.wxss'), /\.is-chosen\s*\{[^}]*var\(--cm-primary\)/)
  assert.match(read('templates/payment-confirm.wxss'), /var\(--cm-primary\)/)
  assert.match(read('pages/orders/index.wxss'), /var\(--cm-primary\)/)
  assert.match(read('admin/commerce/editor.wxml'), /color="{{cmTheme.primary}}"/)
})

test('one token change reaches the page, isolated components and native controls without a host override', () => {
  const copy = structuredClone(tokens)
  copy.colors.primary = '#345678'
  const generated = render(copy)
  for (const text of Object.values(generated)) assert.match(text, /#345678/)
  // The generic top navigation also appears on non-commerce routes.
  assert.equal(copy.colors['nav-action'], '#254ddc')
  for (const [file, text] of Object.entries(generated)) {
    if (!file.endsWith('.wxss')) continue
    // Do not inject host-wide typography, sizing or background rules.
    const selectors = text.replace(/\/\*[^*]*\*\//g, '').replace(/--cm-[a-z-]+:[^;]+;/g, '')
    const expectedRoot = file.includes('component-') ? ':host' : 'page'
    assert.equal(selectors.replace(/\s+/g, ''), expectedRoot + '{}')
  }
  copy.colors.primary = 'red; display:none'
  assert.throws(() => render(copy), /primary/)
})

test('shared commerce surfaces reject hardcoded colors, undeclared styles and local theme overrides', () => {
  for (const [file, sample] of [
    ['index.wxss', '.x {color:#18375E}'],
    ['index.wxss', '.x {background:rgba(1,2,3,.12)}'],
    ['index.wxss', '.x {background:white}'],
    ['index.wxml', '<switch color="#fff"/>'],
    ['index.js', "wx.showModal({confirmColor:'#abcdef'})"],
    ['index.wxss', '.x {--cm-primary:inherit}'],
    ['index.wxss', '.x {color:var(--cm-unknown)}'],
    ['index.wxss', '.x {font-size:23rpx}'],
    ['index.wxss', '.x {padding:0 28rpx}'],
    ['index.wxss', '.x {border-radius:24rpx}']
  ]) assert.throws(() => checkSource(file, sample), /index\./)
  assert.doesNotThrow(() => checkSource('index.wxss', '.x {color:var(--cm-primary); background:transparent}'))
})

test('new theme files are present and all shared stylesheet import chains resolve', () => {
  const files = collect({standalone:true})
  function themeFor(key, visited=new Set()) {
    assert.ok(files.has(key), key)
    assert.ok(!visited.has(key), 'Circular style import in ' + key)
    if (key === 'templates/commerce-theme.wxss' || key === 'templates/commerce-component-theme.wxss') return true
    const source = fs.readFileSync(files.get(key), 'utf8')
    return [...source.matchAll(/@import\s+["']([^"']+)["']/g)].some(([, ref]) =>
      themeFor(path.posix.join(path.posix.dirname(key), ref), new Set([...visited, key])))
  }
  for (const key of files.keys()) {
    if (!key.endsWith('.wxss') || !files.has(key.replace(/\.wxss$/, '.json'))) continue
    assert.ok(themeFor(key), 'Missing token import on ' + key)
  }
})
