const {fail}=require('../platform/errors');
function resolveFields(original,rows,choices,limits,normalizeBirthDate){
 if(!choices||typeof choices!=='object'||Array.isArray(choices))fail(400,'INVALID_REVIEW','请选择字段处理方式');
 if(Object.keys(choices).some(key=>!Object.hasOwn(limits,key)))fail(400,'INVALID_REVIEW','不支持的客户字段');
 const profile={...original};let deferred=false;
 for(const key of Object.keys(limits)){
  const choice=choices[key],incoming=String(rows[0]?.profile?.[key]||'').trim();
  if(!choice){if(!profile[key])profile[key]=key==='birthDate'?(normalizeBirthDate(incoming)??incoming):incoming;continue;}
  if(!['old','new','input','defer'].includes(choice.mode))fail(400,'INVALID_REVIEW','字段处理方式无效');
  if(choice.mode==='defer'){deferred=true;continue;}
  let value;
  if(choice.mode==='old')value=String(original[key]||'');
  if(choice.mode==='input'){if(typeof choice.value!=='string')fail(400,'INVALID_REVIEW','请输入字段内容');value=choice.value.trim();}
  if(choice.mode==='new'){
   const values=new Set(rows.map(r=>String(r.profile?.[key]||'').trim()));
   if(values.size>1&&!Number.isInteger(choice.sourceIndex))fail(400,'INVALID_REVIEW','多份名单内容不同，请明确选择来源行');
   const index=choice.sourceIndex??0;
   if(!Number.isInteger(index)||index<0||index>=rows.length)fail(400,'INVALID_REVIEW','来源行无效');
   value=String(rows[index].profile?.[key]||'').trim();
  }
  if(value.length>limits[key])fail(400,'INVALID_REVIEW','字段内容过长');
  if(key==='birthDate'&&choice.mode!=='old'){const date=normalizeBirthDate(value);if(date===null)fail(400,'INVALID_REVIEW','出生日期请填写完整有效年月日');value=date;}
  profile[key]=value;
 }
 return {profile,deferred};
}
module.exports={resolveFields};
