const OpenCC=require('opencc-js'),{pinyin}=require('pinyin-pro');
const simplify=OpenCC.Converter({from:'tw',to:'cn'});
const plain=value=>String(value||'').normalize('NFKC').replace(/[\s\-·.]/g,'').toUpperCase();
function tokens(value){const original=plain(value),name=simplify(original),chinese=/[\u3400-\u9fff]/.test(name);return {original,name,pinyin:chinese?plain(pinyin(name,{toneType:'none',mode:'surname',v:true})):name,initials:chinese?plain(pinyin(name,{toneType:'none',pattern:'first',mode:'surname'})):name};}
function oneEdit(a,b){if(Math.abs(a.length-b.length)>1||a===b)return false;let i=0,j=0,n=0;while(i<a.length&&j<b.length){if(a[i]===b[j]){i++;j++;continue;}if(++n>1)return false;if(a.length>=b.length)i++;if(b.length>=a.length)j++;}return n+(i<a.length||j<b.length?1:0)===1;}
function similarity(a,b){if(!a.name||!b.name)return null;if(a.original===b.original)return {score:100,reason:'姓名相同，仍需核实身份'};if(a.name===b.name)return {score:95,reason:'姓名简繁体对应，仍需核实身份'};if(a.pinyin===b.pinyin)return {score:85,reason:'姓名拼音相同，不代表同一人'};if(a.initials.length>=2&&a.initials===b.initials)return {score:60,reason:'姓名首字母相同，仅作候选'};if(a.name.length>=3&&b.name.length>=3&&a.name[0]===b.name[0]&&oneEdit(a.name,b.name))return {score:50,reason:'姓名相近，可能为错字或不同客人'};return null;}
function nameSearch(query,value){const a=tokens(query),b=tokens(value);return !!a.name&&(b.name.includes(a.name)||/^[A-ZVÜ]+$/.test(a.name)&&a.name.length>=2&&(b.pinyin.includes(a.name)||b.initials===a.name));}
module.exports={tokens,similarity,nameSearch};
