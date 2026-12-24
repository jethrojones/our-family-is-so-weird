import { build } from 'esbuild'
import { cp, copyFile, mkdir } from 'node:fs/promises'
await mkdir('dist', { recursive: true })
await cp('public', 'dist', { recursive: true })
for (const [name, pkg, file] of [
  ['fredoka', '@fontsource/fredoka', 'fredoka-latin-700-normal.woff2'],
  ['nunito', '@fontsource-variable/nunito', 'nunito-latin-wght-normal.woff2'],
]) {
  await copyFile('node_modules/' + pkg + '/files/' + file, 'dist/' + name + '.woff2')
  await copyFile('node_modules/' + pkg + '/LICENSE', 'dist/' + name + '-license.txt')
}
await build({
  entryPoints: ['src/app.js'],
  bundle: true,
  minify: true,
  outfile: 'dist/app.js',
  legalComments: 'linked',
  target: 'es2020',
})

for (const [pkg, file] of [
  ['qrcode', 'license'],
  ['morphdom', 'LICENSE'],
  ['dijkstrajs', 'LICENSE.md'],
]) {
  await copyFile('node_modules/' + pkg + '/' + file, 'dist/' + pkg + '-license.txt')
}
