// Writes docs/pine-compatibility.md from the engine's own tables: node scripts/pine-compatibility.mjs [--check]
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {createPineRuntime} from '../lib/pine-runtime.mjs';
const i=createPineRuntime().inventory(),group=list=>{const g=new Map();for(const n of list){const k=n.includes('.')?n.slice(0,n.lastIndexOf('.')):'(global)';g.set(k,[...(g.get(k)??[]),n.slice(n.lastIndexOf('.')+1)]);}return [...g].sort().map(([k,v])=>'- **'+k+'** ('+v.length+'): '+v.join(', ')).join('\n');};
const text=`# Pine Script compatibility inventory

Generated from the engine tables by \`scripts/pine-compatibility.mjs\`. Anything not listed is rejected at compile time with a line and column; no unsupported function returns a substitute value.

## Language

Pine v5 and v6: typed and qualified declarations, \`var\`/\`varip\`, tuples, \`if\`/\`switch\` statements and expressions, \`for\`/\`for…in\`/\`while\`, \`break\`/\`continue\`, user functions with default and named arguments, overloads, methods, user-defined types, enums, generics for arrays, maps and matrices, history on variables and expressions, line wrapping, v5 strict and v6 lazy logical operators, and v5 constant integer division.

## Execution semantics

- Scripts execute bar by bar on at most 5,000 candles. Every call site owns its state and history.
- The open candle is recalculated from a snapshot of the last closed candle; \`varip\` values survive that rollback.
- \`request.security()\` with \`lookahead_off\` publishes a historical value on the chart candle whose close completes the requested candle, and the developing value only on the open chart candle. \`lookahead_on\` and \`gaps_on\` follow the script.
- Requested candles are provider candles. Lower-timeframe history is limited to one 1,000-candle page; missing history returns na with a warning.
- Sessions and dates use IANA time zones. Daily, weekly (Monday) and monthly boundaries follow the provider's UTC candles.
- Pivot functions require the pivot to be strictly beyond every compared bar; equal highs or lows do not form a pivot.
- The provider does not establish traded volume, so \`volume\` and volume-derived values are na with a visible warning.

## Limits

262,144 source characters, 240,000 syntax nodes, 300 million operations, 30 million allocated elements and 20 seconds per calculation, 100,000 elements per collection, 64 plots, 500 lines/boxes/labels, 100 polylines, 40 requested series, 10 instances per chart.

## Functions (${i.functions.length})

${group(i.functions)}

## Variables (${i.variables.length})

${group(i.variables)}

## Constants (${i.constants.length})

${group(i.constants)}

## Refused with a reason (${Object.keys(i.unsupported).length})

${Object.entries(i.unsupported).map(([k,v])=>'- `'+k+'`: '+v).join('\n')}
- \`import\`/\`export\` and \`library()\`: published Pine libraries are not available.
- \`indicator(timeframe=…)\` with a non-empty value: use \`request.security()\`.
- \`calc_on_every_tick\`, \`calc_on_order_fills\`, \`use_bar_magnifier\`: accepted with a warning and not emulated.
`;
const path=new URL('../docs/pine-compatibility.md',import.meta.url);
if(process.argv.includes('--check')){if(await readFile(path,'utf8')!==text)throw Error('docs/pine-compatibility.md is out of date');console.log('Pine compatibility inventory is current');}
else{await mkdir(new URL('../docs/',import.meta.url),{recursive:true});await writeFile(path,text);console.log('written',i.functions.length,i.variables.length,i.constants.length);}
