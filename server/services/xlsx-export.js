const XLSX = require('xlsx');
const {fail} = require('../platform/errors');
const columns = {
 name:'姓名',typeCode:'证件类型',number:'证件号码',phone:'联系电话',gender:'性别',birthDate:'出生日期',nationalityRegion:'国籍/地区',notes:'备注',
 fileName:'来源文件',sheetName:'工作表',rowNumber:'原表行号',duplicate:'本批重复',history:'历史记录',status:'处理状态',reason:'待处理原因',
 tripName:'团期名称',departureDate:'出发日期',tripCount:'有效参团次数',joinedAt:'首次列入时间',removedAt:'移除时间',customerId:'客户档案编号'
};
function workbook(kind, rows, defaults, selected) {
 const fields=selected===undefined?defaults:selected;
 if(!Array.isArray(fields)||!fields.length||fields.length>defaults.length||new Set(fields).size!==fields.length||fields.some(f=>!defaults.includes(f)))fail(400,'INVALID_EXPORT_FIELDS','请选择此类导出支持的字段，至少保留一项');
 if(rows.length>10000)fail(400,'EXPORT_TOO_LARGE','超过单次10000行导出限制，请按团期或客户分别导出');
 // Every source value is a string cell: no Excel formula or numeric ID conversion.
 const data=[fields.map(f=>columns[f]),...rows.map(r=>fields.map(f=>String(r[f]??'')))];
 const ws=XLSX.utils.aoa_to_sheet(data);ws['!cols']=fields.map(f=>({wch:['number','fileName','reason','notes'].includes(f)?32:20}));
 const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,ws,'名单');
 const bytes=XLSX.write(wb,{type:'buffer',bookType:'xlsx',compression:true});
 return {fileName:`雨树-${kind}-${new Date().toISOString().slice(0,10)}.xlsx`,base64:bytes.toString('base64'),rowCount:rows.length,fields,generatedAt:new Date().toISOString()};
}
module.exports={workbook,columns};
