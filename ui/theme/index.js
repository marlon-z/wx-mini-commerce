'use strict'
// Build-time only. The client gets plain WXSS and the native control colors.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const tokens = require('./tokens.json')
const shared = path.resolve(__dirname, '../shared')
const standalone = path.resolve(__dirname, '../standalone')
const notice = '/* Generated from ui/theme/tokens.json by node ui/theme --write. */\n'

function variables(input) {
  const vars = new Map()
  for (const [group, values] of Object.entries(input)) {
    for (const [key, value] of Object.entries(values)) {
      const name = group === 'colors' ? key : group + '-' + key
      assert.ok(/^[a-z][a-z-]*$/.test(name) && !vars.has(name), 'Invalid theme name ' + name)
      const valid = group === 'colors' ? /^(?:#[\da-f]{6}|rgba\(\d+,\d+,\d+,\.\d+\))$/i : /^\d+(?:rpx|px)$/
      assert.ok(typeof value === 'string' && valid.test(value), 'Invalid theme value ' + name)
      vars.set(name, value)
    }
  }
  return vars
}

function render(input = tokens) {
  const vars = variables(input)
  const lines = [...vars].map(([key, value]) => '  --cm-' + key + ': ' + value + ';').join('\n')
  const sheet = scope => notice + scope + ' {\n' + lines + '\n}\n'
  // Native dialogs, switches and radios expect a concrete color, not var().
  const {primary, danger} = input.colors
  for (const name of ['primary', 'danger']) assert.match(input.colors[name], /^#[a-f0-9]{6}$/i, 'Invalid control color ' + name)
  return {
    'templates/commerce-theme.wxss': sheet('page'),
    'templates/commerce-component-theme.wxss': sheet(':host'),
    'admin/theme.js': notice + 'module.exports = ' + JSON.stringify({primary, danger}) + '\n'
  }
}

const allowed = variables(tokens)
function checkSource(name, text) {
  const css = name.endsWith('.wxss')
  const source = css ? text.replace(/\/\*[\s\S]*?\*\//g, '') : text
  assert.doesNotMatch(source, /#[\da-f]{3,8}\b|\b(?:rgb|hsl)a?\s*\(/i, name + ' must use theme colors')
  if (css) {
    for (const [, value] of source.matchAll(/\b(?:background|color)\s*:\s*([^;}]+)/gi)) {
      assert.match(value, /^(?:transparent|inherit|none|currentColor|var\(--cm-|(?:linear|conic|radial)-gradient\()/i,
        name + ' must use theme colors')
    }
    // Geometry of drawn icons, safe-area offsets and sub-10rpx optical corrections stay local.
    for (const [, value] of source.matchAll(/\b(?:padding|margin|gap|border-radius)(?:-\w+)?\s*:\s*([^;}]+)/gi)) {
      assert.doesNotMatch(value.replace(/calc\([^;]+/g, ''), /(?:^|\s)\d{2,}r?px\b/, name + ' must use theme spacing and radii')
    }
    assert.doesNotMatch(source, /\bfont(?:-size)?\s*:\s*\d+(?:rpx|px)/i, name + ' must use theme fonts')
  }
  assert.doesNotMatch(source, /--cm-[a-z-]+\s*:/i, name + ' overrides theme tokens')
  for (const [,key] of source.matchAll(/var\(\s*--cm-([\w-]+)/g)) {
    assert.ok(allowed.has(key), name + ' uses unknown theme token ' + key)
  }
}

function check() {
  const output = render()
  for (const [name, expected] of Object.entries(output)) {
    const file = path.join(shared, name)
    assert.ok(fs.existsSync(file) && fs.readFileSync(file, 'utf8') === expected,
      'Stale theme file ' + name + '. Run node ui/theme --write')
  }
  for (const dir of [shared, standalone]) {
    for (const local of fs.readdirSync(dir, {recursive:true})) {
      const name = local.split(path.sep).join('/')
      if ((dir === shared && Object.hasOwn(output, name)) || !/\.(wxss|wxml|js)$/.test(name)) continue
      checkSource(name, fs.readFileSync(path.join(dir, local), 'utf8'))
    }
  }
  const app = JSON.parse(fs.readFileSync(path.join(standalone, 'app.json'), 'utf8'))
  assert.equal(app.window.backgroundColor, tokens.colors.page, 'Align the standalone window backdrop with colors.page')
}

if (require.main === module) {
  if (process.argv[2] === '--write') {
    for (const [name, source] of Object.entries(render())) fs.writeFileSync(path.join(shared, name), source)
  }
  check()
}
module.exports = {render, check, checkSource}
