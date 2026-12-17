const XLSX = require('xlsx');
const { TextDecoder } = require('node:util');
const fields = [
  ['name', '姓名', ['姓名','中文姓名','客人姓名','游客姓名','name']],
  ['documentNumber', '证件号码', ['身份证号','身份证号码','身份证字号','身分证字号','居民身份证号码','证件号','证件号码','documentnumber','护照号码','护照号','护照','passportnumber']],
  ['documentType', '证件类型', ['证件类型','证件类型代码','documenttype']],
  ['documentIssuer','证件签发国家/地区',['签发国家','签发国家/地区','发证国家','证件签发地','documentissuer']],
  ['phone', '联系电话', ['手机','手机号','手机号码','电话','联系电话','联络电话','phone']],
  ['gender', '性别', ['性别','gender']], ['birthDate','出生日期',['出生日期','生日','birthdate']],
  ['nationality','国籍/地区',['国籍','国籍/地区','国家/地区','nationality']], ['notes','客户备注',['备注','备注/日期','客户备注','notes']]
].map(([key,label,aliases])=>({key,label,aliases}));
function error(code,message) { return Object.assign(new Error(message),{code}); }
const normalized = value => String(value || '').normalize('NFKC').trim().replace(/\s+/g,'').replace(/[證號臺別備註護國聯電話類碼絡]/g,c=>({'證':'证','號':'号','臺':'台','別':'别','備':'备','註':'注','護':'护','國':'国','聯':'联','電':'电','話':'话','類':'类','碼':'码','絡':'络'}[c])).toLowerCase();
function decodeCsv(buffer) {
  try { return new TextDecoder('utf-8',{fatal:true}).decode(buffer); } catch {}
  const candidates=[];
  for(const encoding of ['gb18030','big5']) {
    try {
      const text=new TextDecoder(encoding,{fatal:true}).decode(buffer);
      const book=XLSX.read(text,{type:'string',raw:true,sheetRows:30,dense:true});
      const rows=XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]],{header:1,raw:true});
      const score=Math.max(0,...rows.map(row=>fields.filter(f=>row.some(v=>f.aliases.includes(normalized(v)))).length));
      if(!text.includes('\0')&&!text.includes('\uFFFD'))candidates.push({text,score,encoding});
    }catch{}
  }
  candidates.sort((a,b)=>b.score-a.score);
  if(!candidates.length||candidates[0].score<2||(candidates[1]?.score===candidates[0].score&&candidates[1].text!==candidates[0].text))throw error('CSV_ENCODING_REVIEW','无法可靠识别这份CSV的文字编码，请在Excel中另存为CSV UTF-8后重新上传');
  return candidates[0].text;
}
function parseWorkbook(buffer,name) {
  if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length>20*1024*1024) throw error('INVALID_FILE','文件为空或超过20MB');
  const extension = name.split('.').pop().toLowerCase();
  let input=buffer, options={type:'buffer',cellDates:false,cellNF:true,cellFormula:true,sheetRows:5033,dense:true};
  if (extension==='csv') {
    input=decodeCsv(buffer);
    if (input.includes('\0')) throw error('INVALID_FILE','CSV编码或内容不正确，请另存为UTF-8 CSV');
    options={...options,type:'string',raw:true};
  } else if (extension==='xlsx') {
    if (buffer.length<2 || buffer.readUInt16LE(0)!==0x4b50) throw error('INVALID_FILE','XLSX文件内容与扩展名不符');
    try{require('./zip-check').checkXlsxZip(buffer);}catch{throw error('INVALID_FILE','XLSX结构损坏、加密或展开内容过大，请重新另存或拆分文件');}
  } else if (extension==='xls') {
    if (!buffer.subarray(0,8).equals(Buffer.from('d0cf11e0a1b11ae1','hex'))) throw error('INVALID_FILE','XLS文件须为Excel二进制格式，请重新另存');
  } else throw error('INVALID_FILE','仅支持XLSX、XLS、CSV');
  let book;
  try { book=XLSX.read(input,options); } catch { throw error('PARSE_FAILED','无法解析文件，请检查是否损坏、加密或格式不匹配'); }
  if (book.SheetNames.length>50) throw error('WORKBOOK_COMPLEX','工作表过多，请拆分文件后重试');
  let totalCells=0, totalText=0;
  const sheets=book.SheetNames.map((name,index)=>{
    const sheet=book.Sheets[name]; const range=XLSX.utils.decode_range(sheet['!ref'] || 'A1');
    if (range.e.c>99) throw error('WORKBOOK_COMPLEX','工作表超过100列，请去掉无关列或多余格式');
    const data=[];
    for(let r=0;r<=Math.min(range.e.r,5032);r++) {
      const row=[];
      for(let c=0;c<=range.e.c;c++) {
        const cell=sheet['!data'] ? sheet['!data'][r]?.[c] : sheet[XLSX.utils.encode_cell({r,c})];
        if(!cell || (cell.v==null&&!cell.f)) { row.push(null); continue; }
        const value=cell.v==null?'':cell.t==='n' && XLSX.SSF.is_date(cell.z || '') ? XLSX.SSF.format('yyyy-mm-dd',cell.v,{date1904:book.Workbook?.WBProps?.date1904===true}) : String(cell.v);
        if(++totalCells>300000 || (totalText+=value.length)>8*1024*1024 || value.length>4096) throw error('WORKBOOK_COMPLEX','文件内容过于复杂，请拆分后重试');
        row.push({value,numeric:cell.t==='n',formula:!!cell.f||/^\s*=/.test(value),error:cell.t==='e'});
      }
      data.push(row);
    }
    const candidates=data.slice(0,30).map((row,r)=>{
      const mapping={};
      for(const field of fields) { const matches=row.map((v,c)=>({column:c,rank:field.aliases.indexOf(normalized(v?.value))})).filter(c=>c.rank>=0).sort((a,b)=>a.rank-b.rank); if(matches.length && (matches.length===1 || matches[0].rank<matches[1].rank)) mapping[field.key]=matches[0].column; }
      return {r,mapping,score:Object.keys(mapping).length+(mapping.documentNumber!=null?5:0)+(mapping.name!=null?3:0)};
    }).sort((a,b)=>b.score-a.score || a.r-b.r);
    const header=candidates[0] || {r:0,mapping:{},score:0};
    const rows=data.slice(header.r+1).map((cells,i)=>({rowNumber:header.r+i+2,cells})).filter(row=>row.cells.some(v=>v && v.value.trim())).filter(row=>{
      const name=fields.find(f=>f.key==='name'),document=fields.find(f=>f.key==='documentNumber');
      return !(header.mapping.name!=null && header.mapping.documentNumber!=null && name.aliases.includes(normalized(row.cells[header.mapping.name]?.value)) && document.aliases.includes(normalized(row.cells[header.mapping.documentNumber]?.value)));
    });
    const fullRange=XLSX.utils.decode_range(sheet['!fullref'] || sheet['!ref'] || 'A1');
    const truncated=fullRange.e.r>5032;
    const suggestions={};
    for(const [key,labels] of [['tripName',['团期名称','团名','团期']],['departureDate',['出发日期','出团日期']]]) {
      const found=[];
      for(const row of data.slice(0,30)) for(let c=0;c<row.length;c++) {
        const value=row[c]?.value || '';const match=value.match(/^(.+?)[：:]\s*(.+)$/);
        if(labels.includes(value.trim()) && row[c+1]?.value)found.push(row[c+1].value.trim());
        else if(match && labels.includes(match[1].trim()))found.push(match[2].trim());
      }
      if(new Set(found).size===1)suggestions[key]=found[0];
    }
    return {id:String(index),name,headerRow:header.r+1,headers:(data[header.r]||[]).map((v,c)=>({column:c,label:v?.value?.slice(0,120) || `第${c+1}列`})),mapping:header.mapping,recognized:header.mapping.name!=null || header.mapping.documentNumber!=null,rows,truncated,suggestions};
  });
  return {sheets};
}
module.exports={parseWorkbook,fields,error};
