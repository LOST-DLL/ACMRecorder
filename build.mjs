import { build } from 'esbuild'
import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
const bundle = (name, platform, external = []) =>
  build({
    entryPoints: ['src/' + name + '.ts'],
    outfile: 'dist/' + name + '.js',
    bundle: true,
    platform,
    mainFields: platform === 'node' ? ['module', 'main'] : undefined,
    external,
    target: 'es2022',
    metafile: true,
    minify: platform === 'browser',
  })
const extension = await bundle('extension', 'node', ['vscode'])
await bundle('launcher', 'node')
await bundle('take', 'node')
const web = await bundle('practice', 'browser')
const packages = new Set(
  [...Object.keys(web.metafile.inputs), ...Object.keys(extension.metafile.inputs)]
    .map((p) => p.match(/^node_modules\/(?:@[^/]+\/)?[^/]+/)?.[0])
    .filter(Boolean),
)
const notices = [...packages].map((dir) => {
  const file = readdirSync(dir).find((name) => /^license(\.\w+)?$/i.test(name))
  if (!file) throw Error('Missing license ' + dir)
  return dir.slice(13) + '\n' + readFileSync(dir + '/' + file, 'utf8')
})
writeFileSync('dist/NOTICE.txt', notices.join('\n\n'))
