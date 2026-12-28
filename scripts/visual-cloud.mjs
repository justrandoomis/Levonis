/** Local config only. Safe to run without credentials. No API calls, builds
 * or deployments. The existing release workflow remains the sole publisher. */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

const line = '      "services": [{ "binding": "VISUAL_CPU", "service": "levonis-visual-cpu" }],';
const anchor = /^ {6}"name": "levonis-staging",\r?$/m;
function parse(source) {
  const {config,error} = ts.parseConfigFileTextToJson('wrangler.jsonc',source);
  if (error || config?.env?.staging?.name !== 'levonis-staging') throw Error('Unexpected storefront config');
  return config;
}

export function configure(source, connected) {
  const original = parse(source);
  const live = original.env.staging;
  const existing = live.services?.find(s=>s.binding==='VISUAL_CPU');
  if (existing && existing.service !== 'levonis-visual-cpu') throw Error('Conflicting CPU binding');
  if (!!existing===connected) return source;
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  if (connected && live.services !== undefined) throw Error('Storefront services changed. Merge the VISUAL_CPU binding explicitly.');
  if (!connected && (live.services.length !== 1 || !source.includes(line+eol))) throw Error('Unrecognized binding. Refusing to overwrite.');
  const next = connected ? source.replace(anchor, match=>match.trimEnd()+eol+line+(eol==='\r\n'?'\r':''))
    : source.replace(line+eol,'');
  const updated = parse(next);
  if (connected) live.services = [{binding:'VISUAL_CPU',service:'levonis-visual-cpu'}];
  else delete live.services;
  // Services may appear in different property order. Everything outside
  // this one binding must be identical, including routes and shared secrets.
  const actual = updated.env.staging.services;
  if (JSON.stringify(actual)!==JSON.stringify(live.services)) throw Error('Could not select the intended binding');
  delete live.services;
  delete updated.env.staging.services;
  if (JSON.stringify(original)!==JSON.stringify(updated)) throw Error('Refusing unrelated config changes');
  return next;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  const action=process.argv[2] ?? 'check';
  if (!['check','connect','disconnect'].includes(action)) throw Error('Use check, connect or disconnect');
  const path = new URL('../wrangler.jsonc',import.meta.url);
  const before=readFileSync(path,'utf8');
  const after=configure(before,action!=='disconnect');
  if (action==='check') {
    const bound=before===after;
    if(!bound && configure(after,false)!==before) throw Error('Binding is not reversible');
    console.log('Local CPU binding',bound?'connected':'off', 'validated. No Cloudflare changes.');
  } else {
    if (before!==after) writeFileSync(path,after);
    console.log('Local storefront config',action,'only. Review the diff before a separately authorized release.');
  }
}
