// A small, offline linker for this project's named imports and final export lists.
// Each file keeps its lexical scope. No loaders, remote modules or runtime eval.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';

const base = fileURLToPath(new URL('.',import.meta.url));
const src = resolve(base,'src');
const read = path => readFileSync(path,'utf8').trim();
const header = read(resolve(src,'header.txt'));
const out = [header, '\n(() => {\n"use strict";'];
const modules = new Map();
const names = list => list.split(',').map(s => s.trim()).filter(Boolean);

function link(path) {
  if (modules.has(path)) {
    const item = modules.get(path);
    if (!item) throw Error('Circular import: ' + path);
    return item;
  }
  const file = relative(src,path).replaceAll('\\','/');
  if (file.startsWith('..')) throw Error('Outside src: ' + path);
  modules.set(path,null);
  let code = read(path);
  if (file.endsWith('.css')) {
    if (code.includes('`') || code.includes('${')) throw Error('Unexpected interpolation in CSS');
    code = 'const css = `\n' + code + '\n`;\nexport { css };';
  }
  const exp = code.match(/^export \{ ([\w, $]+) \};$/m);
  const item = { id:'_m'+modules.size, exports:names(exp?.[1] || '') };
  code = code.replace(/^import \{ ([\w, $]+) \} from ["'](.+?)["'];$/gm, (_,list,target) => {
    const dep = link(resolve(dirname(path),target));
    for(const key of names(list)) {
      if (!dep.exports.includes(key)) throw Error(file+' missing import '+key+' from '+target);
    }
    return 'const { '+list+' } = '+dep.id+';';
  });
  if (exp) code = code.replace(exp[0], 'return { '+exp[1]+' };');
  if (/^(import|export)\b/m.test(code)) throw Error('Unsupported module syntax in '+file);
  out.push('\n// src/'+file+'\n'+(exp?'const '+item.id+' = ':'')+'(() => {\n'+code+'\n})();');
  modules.set(path,item);
  return item;
}
link(resolve(src,'main.js'));
out.push('})();\n');
const bundle = out.join('\n');
const version = JSON.parse(read(resolve(base,'package.json'))).version;
if (!bundle.includes('@version      '+version+'\n')) throw Error('Header version mismatch');
new Script(bundle);
writeFileSync(resolve(base,'x-timeline-filter.user.js'),bundle);
writeFileSync(resolve(base,'x-timeline-filter.meta.js'),header+'\n');
console.log('Built X-Sieve '+version+' ('+modules.size+' modules)');
