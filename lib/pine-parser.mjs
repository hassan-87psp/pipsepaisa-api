// Pine Script v5/v6 lexer and parser. Produces a plain syntax tree; never evaluates source as JavaScript.
// Keep this function self-contained: renderWorkspace embeds it in the chart sandbox.
export function parsePine(source){
 const MAX_SOURCE=262144,MAX_NODES=240000,MAX_DEPTH=400;
 if(typeof source!=='string'||source.length>MAX_SOURCE)throw Error('Script exceeds 262,144-character runtime limit.');
 const fail=(line,col,message)=>{const e=Error('Line '+line+', column '+col+': '+message);e.line=line;e.column=col;throw e;};
 const lines=source.replace(/^﻿/,'').replace(/\r\n?/g,'\n').split('\n');
 let version=0;for(let i=0;i<lines.length;i++){const m=/^\s*\/\/\s*@version\s*=\s*(\d+)\s*$/.exec(lines[i]);if(m){version=Number(m[1]);break;}if(lines[i].trim()&&!lines[i].trim().startsWith('//'))break;}
 if(version!==5&&version!==6)throw Error('Line 1: Expected //@version=5 or //@version=6');

 // ---- Lexer: logical lines, indentation blocks and wrapped-line continuation.
 const tokens=[],rx=/([ \t]+)|(\/\/.*)|((?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|(#[0-9a-fA-F]{8}(?![0-9a-fA-F])|#[0-9a-fA-F]{6}(?![0-9a-fA-F]))|([A-Za-z_]\w*)|(=>|==|!=|<=|>=|:=|\+=|-=|\*=|\/=|%=|[-+*/%<>=?:(),[\].!])/y;
 const OPENERS=new Set(['if','for','while','switch','else','type','enum']),TRAIL=new Set(['+','-','*','/','%','<','>','==','!=','<=','>=','?',':',',','=',':=','+=','-=','*=','/=','%=','and','or','not','(','[','.']),LEAD=new Set(['?',':','*','/','%','<','>','==','!=','<=','>=','and','or',')',']','.',',','+','-','=']);
 const indents=[0];let depth=0,last=null,opener=false,lineStart=0,lineIndent=0;
 const push=(k,v,line,col)=>{tokens.push({k,v,line,col});};
 for(let index=0;index<lines.length;index++){
  const raw=lines[index],line=index+1,found=[];let p=0;
  while(p<raw.length){rx.lastIndex=p;const m=rx.exec(raw);if(!m)fail(line,p+1,raw[p]==='"'||raw[p]==="'"?'Unterminated string':'Unsupported syntax near '+JSON.stringify(raw[p]));
   if(m[2])break;const col=p+1;p=rx.lastIndex;if(m[1])continue;
   if(m[3]!==undefined)found.push({k:'num',v:Number(m[3]),int:/^\d+$/.test(m[3]),line,col});
   else if(m[4]!==undefined){if(m[4].length>8192)fail(line,col,'String literal length limit exceeded');found.push({k:'str',v:m[4].slice(1,-1).replace(/\\([\s\S])/g,(_,c)=>c==='n'?'\n':c==='t'?'\t':c==='r'?'\r':c),line,col});}
   else if(m[5]!==undefined)found.push({k:'color',v:m[5].toLowerCase(),line,col});
   else if(m[6]!==undefined){if(m[6].length>512)fail(line,col,'Identifier length limit exceeded');found.push({k:['and','or','not'].includes(m[6])?'op':'id',v:m[6],line,col});}
   else found.push({k:'op',v:m[7],line,col});
  }
  if(!found.length)continue;
  let width=0;for(const c of raw){if(c===' ')width++;else if(c==='\t')width+=4;else break;}
  const first=found[0];let wrapped=depth>0;
  if(!wrapped&&last){
   const trailing=last.k==='op'&&TRAIL.has(last.v),leading=first.k==='op'&&LEAD.has(first.v)&&!(first.v==='['&&!trailing);
   if(width>lineIndent&&(trailing||!opener||leading&&!((first.v==='-'||first.v==='+')&&width%4===0)))wrapped=true;
  }
  if(!wrapped){
   if(last)push('nl','',last.line,last.col);
   if(width>indents.at(-1)){if(!opener)fail(line,first.col,'Unexpected indentation');indents.push(width);push('in','',line,first.col);}
   else{while(width<indents.at(-1)){indents.pop();push('out','',line,first.col);}if(width!==indents.at(-1))fail(line,first.col,'Inconsistent block indentation');}
   lineStart=tokens.length;lineIndent=width;opener=false;
  }
  for(const t of found){if(t.k==='op'){if(t.v==='('||t.v==='[')depth++;else if(t.v===')'||t.v===']')depth=Math.max(0,depth-1);}tokens.push(t);}
  last=found.at(-1);
  if(last.k==='op'&&last.v==='=>')opener=true;else if(depth===0)for(let i=lineStart;i<tokens.length;i++){const t=tokens[i],q=tokens[i-1];if(t.k==='id'&&OPENERS.has(t.v)&&(i===lineStart||q.k==='op'&&['=',':=','=>'].includes(q.v)||t.v==='if'&&q.v==='else'||q.v==='export')&&!(tokens[i+1]?.k==='op'&&['=',':=','(','.'].includes(tokens[i+1].v)&&(t.v==='type'||t.v==='enum'))){opener=true;break;}}
 }
 if(last)push('nl','',last.line,last.col);while(indents.length>1){indents.pop();push('out','',last.line,last.col);}
 push('end','',lines.length,1);

 // ---- Parser.
 let i=0,nodes=0,nesting=0;
 const at=(v,k='op')=>tokens[i].k===k&&tokens[i].v===v,word=v=>tokens[i].k==='id'&&tokens[i].v===v;
 const error=(message,t=tokens[i])=>fail(t.line,t.col,message);
 const describe=t=>t.k==='nl'?'end of line':t.k==='in'?'indented block':t.k==='out'?'end of block':t.k==='end'?'end of script':JSON.stringify(String(t.v));
 const eat=v=>{if(!at(v))error('Expected '+v+' but found '+describe(tokens[i]));return tokens[i++];};
 const ident=what=>{if(tokens[i].k!=='id')error('Expected '+what);return tokens[i++];};
 const make=(t,type,fields)=>{if(++nodes>MAX_NODES)error('Expression complexity limit exceeded',t);return {type,line:t.line,col:t.col,...fields};};
 const BLOCK=new Set(['if','switch','for','while']),KEYWORD=new Set(['if','else','for','while','switch','in','to','by','true','false','break','continue','var','varip','import','export','method']),QUALIFIER=new Set(['const','input','simple','series']);
 // Type annotation: returns a canonical name ("float", "float[]", "map<string,float>") or null without consuming.
 function typeName(){
  const start=i;while(tokens[i].k==='id'&&QUALIFIER.has(tokens[i].v)&&tokens[i+1].k==='id')i++;
  if(tokens[i].k!=='id'||KEYWORD.has(tokens[i].v)){i=start;return null;}
  let name=tokens[i++].v;while(at('.')&&tokens[i+1].k==='id'){name+='.'+tokens[i+1].v;i+=2;}
  if(['array','map','matrix'].includes(name)&&at('<')){i++;const args=[];do{if(args.length)i++;const a=typeName();if(!a){i=start;return null;}args.push(a);}while(at(','));if(!at('>')){i=start;return null;}i++;name=name==='array'?args[0]+'[]':name+'<'+args.join(',')+'>';}
  if(at('[')&&tokens[i+1].k==='op'&&tokens[i+1].v===']'){i+=2;name+='[]';}
  return name;
 }
 function args(){const list=[];eat('(');const seen=new Set();while(!at(')')){const t=tokens[i];let name=null;if(t.k==='id'&&tokens[i+1].k==='op'&&tokens[i+1].v==='='){name=t.v;i+=2;if(seen.has(name))error('Duplicate parameter '+name,t);seen.add(name);}else if(seen.size)error('Positional arguments must precede named arguments');list.push({name,value:expression()});if(list.length>1000)error('Argument limit exceeded');if(!at(','))break;i++;}eat(')');return list;}
 function primary(){
  const t=tokens[i++];
  if(t.k==='num')return make(t,'num',{value:t.v,int:t.int});if(t.k==='str')return make(t,'str',{value:t.v});if(t.k==='color')return make(t,'color',{value:t.v});
  if(t.k==='id'){
   if(t.v==='true'||t.v==='false')return make(t,'bool',{value:t.v==='true'});
   if(BLOCK.has(t.v))error('Expected expression but found '+t.v,t);
   return make(t,'id',{name:t.v});
  }
  if(t.k==='op'&&t.v==='('){const e=expression();eat(')');return e;}
  if(t.k==='op'&&t.v==='['){const items=[];while(!at(']')){items.push(expression());if(items.length>1000)error('Tuple length limit');if(!at(','))break;i++;}eat(']');return make(t,'tuple',{items});}
  i--;error(t.k==='op'?'Unexpected '+describe(t):'Expected expression but found '+describe(t));
 }
 function postfix(){
  let e=primary();
  while(tokens[i].k==='op'){
   const t=tokens[i];
   if(t.v==='.'){i++;const k=ident('member name');e=make(e,'member',{object:e,name:k.v});}
   else if(t.v==='('){e=make(e,'call',{callee:e,generic:null,args:args()});}
   else if(t.v==='['){i++;const index=expression();eat(']');e=make(e,'index',{object:e,index});}
   else if(t.v==='<'&&e.type==='member'&&e.name==='new'&&e.object.type==='id'&&['array','map','matrix'].includes(e.object.name)){const start=i;i++;const generic=[];let ok=true;do{if(generic.length)i++;const a=typeName();if(!a){ok=false;break;}generic.push(a);}while(at(','));if(ok&&at('>')&&tokens[i+1].k==='op'&&tokens[i+1].v==='('){i++;e=make(e,'call',{callee:e,generic,args:args()});}else{i=start;break;}}
   else break;
  }
  return e;
 }
 function unary(){const t=tokens[i];if(t.k==='op'&&['-','+','not','!'].includes(t.v)){i++;if(++nesting>MAX_DEPTH)error('Expression nesting limit exceeded');const a=unary();nesting--;return make(t,'unary',{op:t.v==='!'?'not':t.v,a});}return postfix();}
 const LEVELS=[['or'],['and'],['==','!='],['<','>','<=','>='],['+','-'],['*','/','%']];
 function binary(level){if(level===LEVELS.length)return unary();let a=binary(level+1),chain=0;while(tokens[i].k==='op'&&LEVELS[level].includes(tokens[i].v)){const t=tokens[i++];if(++chain>MAX_DEPTH)error('Expanded expression nesting limit',t);const b=binary(level+1);a=make(t,'binary',{op:t.v,a,b});}return a;}
 function expression(){if(tokens[i].k==='id'&&BLOCK.has(tokens[i].v))return structure();if(++nesting>MAX_DEPTH)error('Expression nesting limit exceeded');const e=binary(0);let r=e;if(at('?')){const t=tokens[i++],yes=expression();eat(':');r=make(t,'cond',{test:e,yes,no:expression()});}nesting--;return r;}
 function endLine(){if(tokens[i].k==='nl'){i++;return;}if(tokens[i].k==='end'||tokens[i].k==='out')return;error('Unexpected '+describe(tokens[i]));}
 function block(){if(tokens[i].k==='nl')i++;if(tokens[i].k!=='in')error('Expected an indented block');i++;const body=[];while(tokens[i].k!=='out'&&tokens[i].k!=='end')statementLine(body);if(tokens[i].k==='out')i++;if(!body.length)error('Empty block');return body;}
 function structure(){
  const t=tokens[i++];if(++nesting>MAX_DEPTH)error('Block nesting limit exceeded');let r;
  if(t.v==='if'){const test=expression(),body=block();let other=null;if(word('else')){i++;other=word('if')?[make(tokens[i],'expr',{value:structure()})]:block();}r=make(t,'if',{test,body,other});}
  else if(t.v==='while'){const test=expression();r=make(t,'while',{test,body:block()});}
  else if(t.v==='switch'){let subject=null;if(tokens[i].k!=='nl')subject=expression();if(tokens[i].k==='nl')i++;if(tokens[i].k!=='in')error('Expected switch cases');i++;const cases=[];while(tokens[i].k!=='out'&&tokens[i].k!=='end'){const c=tokens[i];let test=null;if(!at('=>'))test=expression();eat('=>');let body;if(tokens[i].k==='nl')body=block();else{body=[];statementLine(body);}cases.push({line:c.line,col:c.col,test,body});if(test===null&&tokens[i].k!=='out'&&tokens[i].k!=='end')error('Default switch case must be last');}if(tokens[i].k==='out')i++;if(!cases.length)error('Empty switch',t);r=make(t,'switch',{subject,cases});}
  else{
   if(at('[')){i++;const a=ident('loop variable').v;eat(',');const b=ident('loop variable').v;eat(']');if(!word('in'))error('Expected in');i++;const list=expression();r=make(t,'forin',{index:a,name:b,list,body:block()});}
   else{const name=ident('loop variable').v;if(word('in')){i++;const list=expression();r=make(t,'forin',{index:null,name,list,body:block()});}
    else{eat('=');const from=expression();if(!word('to'))error('Expected to');i++;const to=expression();let by=null;if(word('by')){i++;by=expression();}r=make(t,'for',{name,from,to,by,body:block()});}}
  }
  nesting--;return r;
 }
 function params(){const list=[];eat('(');while(!at(')')){const t=tokens[i],start=i;let type=typeName();if(tokens[i].k!=='id'){i=start;type=null;while(tokens[i].k==='id'&&QUALIFIER.has(tokens[i].v)&&tokens[i+1].k==='id')i++;}const name=ident('parameter name').v;let def=null;if(at('=')){i++;def=expression();}if(list.some(p=>p.name===name))error('Duplicate function parameter '+name,t);list.push({name,type,def});if(list.length>64)error('Function parameter limit');if(!at(','))break;i++;}eat(')');return list;}
 function isFunction(){let j=i;if(tokens[j].k!=='id')return false;j++;if(tokens[j].k!=='op'||tokens[j].v!=='(')return false;let d=0;for(;;j++){const t=tokens[j];if(t.k==='nl'||t.k==='end')return false;if(t.k==='op'){if(t.v==='(')d++;else if(t.v===')'&&--d===0)break;}}return tokens[j+1].k==='op'&&tokens[j+1].v==='=>';}
 function statementLine(body){body.push(statement());while(at(',')){i++;body.push(statement());}const s=body.at(-1);if(['fn','typedef','enumdef'].includes(s.type)||hasBlock(s)){if(tokens[i].k==='nl')i++;return;}endLine();}
 const hasBlock=s=>{const v=s.type==='expr'||s.type==='decl'||s.type==='assign'||s.type==='tupledecl'?s.value:null;return !!v&&['if','for','forin','while','switch'].includes(v.type);};
 const nested=()=>tokens[i].k==='out';
 function statement(){
  const t=tokens[i];
  if(t.k==='id'){
   if(t.v==='export'||t.v==='import')error('Pine libraries ('+t.v+') are unsupported');
   if((t.v==='break'||t.v==='continue')&&tokens[i+1].k!=='op'){i++;return make(t,t.v,{});}
   if(t.v==='type'&&tokens[i+1].k==='id'&&tokens[i+2].k==='nl')return typedef(t);
   if(t.v==='enum'&&tokens[i+1].k==='id'&&tokens[i+2].k==='nl')return enumdef(t);
   if(t.v==='method'&&tokens[i+1].k==='id'){i++;if(!isFunction())error('Invalid method declaration');return fn(t,true);}
   if(isFunction())return fn(t,false);
   let mode=null;const start=i;if((t.v==='var'||t.v==='varip')&&tokens[i+1].k==='id'){mode=t.v;i++;}
   const mark=i;if(tokens[i].k==='id'&&tokens[i+1].k==='op'&&tokens[i+1].v==='='){const name=tokens[i].v;i+=2;return make(t,'decl',{mode,declared:null,name,value:expression()});}
   const declared=typeName();if(declared&&tokens[i].k==='id'&&tokens[i+1].k==='op'&&tokens[i+1].v==='='){const name=tokens[i].v;i+=2;return make(t,'decl',{mode,declared,name,value:expression()});}
   i=mark;if(mode){i=start+1;error('Expected '+mode+' variable declaration');}i=start;
  }
  if(at('[')){let j=i+1,names=[];while(tokens[j].k==='id'){names.push(tokens[j].v);j++;if(tokens[j].k==='op'&&tokens[j].v===',')j++;else break;}if(names.length&&tokens[j].k==='op'&&tokens[j].v===']'&&tokens[j+1].k==='op'&&tokens[j+1].v==='='){i=j+2;return make(t,'tupledecl',{names,value:expression()});}}
  const e=expression();
  if(tokens[i].k==='op'&&[':=','+=','-=','*=','/=','%='].includes(tokens[i].v)){const op=tokens[i++].v;if(!['id','member'].includes(e.type))error('Invalid assignment target',t);const value=expression();return make(t,'assign',{target:e,value:op===':='?value:make(t,'binary',{op:op[0],a:e,b:value}),op});}
  return make(t,'expr',{value:e});
 }
 function fn(t,method){const name=ident('function name').v,list=params();eat('=>');let body;if(tokens[i].k==='nl')body=block();else{body=[];body.push(statement());while(at(',')){i++;body.push(statement());}}return make(t,'fn',{name,params:list,body,method});}
 function typedef(t){i++;const name=ident('type name').v;i++;if(tokens[i].k!=='in')error('Empty type');i++;const fields=[];while(tokens[i].k!=='out'&&tokens[i].k!=='end'){const f=tokens[i];if(word('varip'))i++;const type=typeName();if(!type||tokens[i].k!=='id')error('Invalid type field',f);const key=ident('field name').v;let def=null;if(at('=')){i++;def=expression();}if(fields.some(x=>x.name===key))error('Unsupported or duplicate type field '+key,f);if(fields.length>=256)error('Type field limit');fields.push({name:key,type,def,line:f.line,col:f.col});endLine();}if(tokens[i].k==='out')i++;return make(t,'typedef',{name,fields});}
 function enumdef(t){i++;const name=ident('enum name').v;i++;if(tokens[i].k!=='in')error('Empty enum');i++;const fields=[];while(tokens[i].k!=='out'&&tokens[i].k!=='end'){const key=ident('enum field');let title=key.v;if(at('=')){i++;if(tokens[i].k!=='str')error('Enum title must be a constant string');title=tokens[i++].v;}if(fields.some(x=>x.name===key.v))error('Duplicate enum field',key);fields.push({name:key.v,title});endLine();}if(tokens[i].k==='out')i++;return make(t,'enumdef',{name,fields});}
 const body=[];while(tokens[i].k!=='end'){if(tokens[i].k==='nl'){i++;continue;}if(nested())error('Unexpected end of block');statementLine(body);}
 return {version,body,nodes,lineCount:lines.length};
}
